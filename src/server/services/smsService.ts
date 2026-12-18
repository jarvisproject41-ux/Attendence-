import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  classes,
  divisions,
  smsNotifications,
  smsSettings,
  students,
} from '../../db/schema.ts';
import { sha256 } from '../auth.ts';
import { createNotification, logActivity, todayIsoDate } from '../helpers.ts';
import { sanitizeMultilineText, sanitizeText, ValidationError } from '../security/validation.ts';
import { getPublicBrandingSync } from '../routes/brandingRoutes.ts';

export type SmsGatewayProvider =
  | 'android_sim'
  | 'msg91'
  | 'fast2sms'
  | 'twilio'
  | 'custom_dlt_webhook';
export type SmsNotificationProvider = SmsGatewayProvider;
export type AndroidGatewayConnectionMode = 'agent_polling' | 'http_push';
export type SmsRecipientType = 'parent' | 'admin';
export type SmsEventType = 'check_in' | 'check_out' | 'test';
export type SmsDeliveryStatus = 'pending' | 'sending' | 'sent' | 'delivered' | 'failed';

export const DEFAULT_CHECK_IN_TEMPLATE =
  'Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration';
export const DEFAULT_CHECK_OUT_TEMPLATE =
  'Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration';

const RAW_SMS_EVENT_IDENTIFIERS = new Set([
  'check_in',
  'check_out',
  'checkin',
  'checkout',
  'check-in',
  'check-out',
  'test',
]);

export function isRawSmsEventIdentifier(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return RAW_SMS_EVENT_IDENTIFIERS.has(value.trim().toLowerCase());
}

export function resolveSafeSmsTemplate(
  rawTemplate: string | null | undefined,
  eventType: 'check_in' | 'check_out',
  context?: { organizationId?: number; source?: string; silent?: boolean }
): { template: string; usedFallback: boolean; reason?: 'empty' | 'raw_event_identifier' } {
  const defaultTemplate =
    eventType === 'check_in' ? DEFAULT_CHECK_IN_TEMPLATE : DEFAULT_CHECK_OUT_TEMPLATE;
  const trimmed = typeof rawTemplate === 'string' ? rawTemplate.trim() : '';

  if (!trimmed) {
    if (!context?.silent) {
      console.warn('[SMS] Saved SMS template is empty; using default template.', {
        organizationId: context?.organizationId,
        eventType,
        source: context?.source || 'unknown',
      });
    }
    return { template: defaultTemplate, usedFallback: true, reason: 'empty' };
  }

  if (isRawSmsEventIdentifier(trimmed)) {
    if (!context?.silent) {
      console.warn(
        '[SMS] Saved SMS template contained a raw event identifier; using default template.',
        {
          organizationId: context?.organizationId,
          eventType,
          source: context?.source || 'unknown',
        }
      );
    }
    return { template: defaultTemplate, usedFallback: true, reason: 'raw_event_identifier' };
  }

  return { template: trimmed, usedFallback: false };
}

const ANDROID_ONLINE_WINDOW_MS = 90_000;
const ANDROID_CLAIM_TIMEOUT_MS = 5 * 60_000;

export interface SmsProviderEnvStatus {
  android_sim: boolean;
  msg91: boolean;
  fast2sms: boolean;
  twilio: boolean;
  custom_dlt_webhook: boolean;
}

export interface AndroidGatewayLiveStatus {
  mode: AndroidGatewayConnectionMode;
  state: 'online' | 'waiting' | 'offline' | 'unpaired' | 'ready';
  label: string;
  detail: string;
  online: boolean;
  tokenConfigured: boolean;
  endpointConfigured: boolean;
  deviceName: string;
  lastSeenAt: string | null;
  battery: number | null;
  lastError: string;
}

export type SmsSettingsRow = typeof smsSettings.$inferSelect;

export interface PublicSmsSettings {
  id: number;
  organizationId: number;
  enabled: boolean;
  gatewayProvider: SmsGatewayProvider;
  senderId: string;
  countryCode: string;
  adminMobileNumber: string;
  parentNotificationsEnabled: boolean;
  adminNotificationsEnabled: boolean;
  androidGatewayConnectionMode: AndroidGatewayConnectionMode;
  androidGatewayEndpointUrl: string;
  androidGatewayTokenConfigured: boolean;
  androidGatewayStatus: AndroidGatewayLiveStatus;
  dltEntityId: string;
  dltCheckInTemplateId: string;
  dltCheckOutTemplateId: string;
  checkInMessageTemplate: string;
  checkOutMessageTemplate: string;
  updatedAt: Date;
}

export function getSmsProviderEnvStatus(): SmsProviderEnvStatus {
  return {
    android_sim: Boolean(
      process.env.ANDROID_SMS_GATEWAY_URL?.trim() ||
        process.env.ANDROID_SMS_GATEWAY_TOKEN?.trim()
    ),
    msg91: Boolean(process.env.MSG91_AUTH_KEY?.trim()),
    fast2sms: Boolean(process.env.FAST2SMS_API_KEY?.trim()),
    twilio: Boolean(
      process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim()
    ),
    custom_dlt_webhook: Boolean(process.env.SMS_GATEWAY_URL?.trim()),
  };
}

export function isProviderConfigured(provider: SmsGatewayProvider): boolean {
  return getSmsProviderEnvStatus()[provider];
}

export function computeAndroidGatewayStatus(settings: SmsSettingsRow): AndroidGatewayLiveStatus {
  const mode = (settings.androidGatewayConnectionMode ||
    'agent_polling') as AndroidGatewayConnectionMode;
  const tokenConfigured = Boolean(
    settings.androidGatewayTokenHash?.trim() || process.env.ANDROID_SMS_GATEWAY_TOKEN?.trim()
  );
  const endpointConfigured = Boolean(
    settings.androidGatewayEndpointUrl?.trim() || process.env.ANDROID_SMS_GATEWAY_URL?.trim()
  );
  const lastSeenDate = settings.androidGatewayLastSeenAt
    ? new Date(settings.androidGatewayLastSeenAt)
    : null;
  const lastSeenMs = lastSeenDate ? lastSeenDate.getTime() : 0;
  const isRecentlySeen = Boolean(lastSeenMs && Date.now() - lastSeenMs <= ANDROID_ONLINE_WINDOW_MS);
  const deviceName = settings.androidGatewayDeviceName || '';
  const lastError = settings.androidGatewayLastError || '';
  const battery =
    typeof settings.androidGatewayBattery === 'number' ? settings.androidGatewayBattery : null;

  if (mode === 'http_push') {
    if (!endpointConfigured) {
      return {
        mode,
        state: 'unpaired',
        label: 'Endpoint Missing',
        detail:
          'Enter an HTTPS Android SMS Gateway URL or configure ANDROID_SMS_GATEWAY_URL in server env.',
        online: false,
        tokenConfigured,
        endpointConfigured: false,
        deviceName,
        lastSeenAt: lastSeenDate ? lastSeenDate.toISOString() : null,
        battery,
        lastError,
      };
    }
    if (lastError) {
      return {
        mode,
        state: 'offline',
        label: 'Gateway Unreachable',
        detail: lastError,
        online: false,
        tokenConfigured,
        endpointConfigured: true,
        deviceName,
        lastSeenAt: lastSeenDate ? lastSeenDate.toISOString() : null,
        battery,
        lastError,
      };
    }
    return {
      mode,
      state: isRecentlySeen ? 'online' : 'ready',
      label: isRecentlySeen ? 'Connected (HTTP Push)' : 'HTTP Push Ready',
      detail: isRecentlySeen
        ? 'Android SMS Gateway HTTP endpoint responded successfully.'
        : 'Server will push SMS payloads to your configured Android gateway endpoint.',
      online: true,
      tokenConfigured,
      endpointConfigured: true,
      deviceName,
      lastSeenAt: lastSeenDate ? lastSeenDate.toISOString() : null,
      battery,
      lastError,
    };
  }

  // agent_polling mode
  if (!tokenConfigured) {
    return {
      mode,
      state: 'unpaired',
      label: 'Not Paired',
      detail: 'Generate a Gateway Key below and connect your Android SIM gateway phone.',
      online: false,
      tokenConfigured: false,
      endpointConfigured,
      deviceName,
      lastSeenAt: null,
      battery,
      lastError,
    };
  }

  if (isRecentlySeen) {
    return {
      mode,
      state: 'online',
      label: 'Online · SIM Ready',
      detail: deviceName
        ? `Connected to ${deviceName}. Outgoing SMS are dispatched through its SIM card.`
        : 'Android SIM gateway device is online and actively polling for messages.',
      online: true,
      tokenConfigured: true,
      endpointConfigured,
      deviceName,
      lastSeenAt: lastSeenDate ? lastSeenDate.toISOString() : null,
      battery,
      lastError,
    };
  }

  if (lastSeenDate) {
    return {
      mode,
      state: 'offline',
      label: 'Phone Offline',
      detail: `Last connected ${lastSeenDate.toLocaleString()}. New SMS stay queued as Pending until the Android phone reconnects.`,
      online: false,
      tokenConfigured: true,
      endpointConfigured,
      deviceName,
      lastSeenAt: lastSeenDate.toISOString(),
      battery,
      lastError,
    };
  }

  return {
    mode,
    state: 'waiting',
    label: 'Waiting for Phone',
    detail:
      'Gateway Key is active. Start the Android SMS Gateway companion on your phone to begin sending via SIM.',
    online: false,
    tokenConfigured: true,
    endpointConfigured,
    deviceName,
    lastSeenAt: null,
    battery,
    lastError,
  };
}

export function serializeSmsSettings(settings: SmsSettingsRow): PublicSmsSettings {
  const androidGatewayStatus = computeAndroidGatewayStatus(settings);
  return {
    id: settings.id,
    organizationId: settings.organizationId,
    enabled: settings.enabled,
    gatewayProvider: (settings.gatewayProvider || 'android_sim') as SmsGatewayProvider,
    senderId: settings.senderId,
    countryCode: settings.countryCode || '+91',
    adminMobileNumber: settings.adminMobileNumber || '',
    parentNotificationsEnabled: settings.parentNotificationsEnabled ?? true,
    adminNotificationsEnabled: settings.adminNotificationsEnabled ?? false,
    androidGatewayConnectionMode: (settings.androidGatewayConnectionMode ||
      'agent_polling') as AndroidGatewayConnectionMode,
    androidGatewayEndpointUrl: settings.androidGatewayEndpointUrl || '',
    androidGatewayTokenConfigured: androidGatewayStatus.tokenConfigured,
    androidGatewayStatus,
    dltEntityId: settings.dltEntityId || '',
    dltCheckInTemplateId: settings.dltCheckInTemplateId || '',
    dltCheckOutTemplateId: settings.dltCheckOutTemplateId || '',
    checkInMessageTemplate: resolveSafeSmsTemplate(settings.checkInMessageTemplate, 'check_in', {
      organizationId: settings.organizationId,
      source: 'serialize',
      silent: true,
    }).template,
    checkOutMessageTemplate: resolveSafeSmsTemplate(settings.checkOutMessageTemplate, 'check_out', {
      organizationId: settings.organizationId,
      source: 'serialize',
      silent: true,
    }).template,
    updatedAt: settings.updatedAt,
  };
}

export function normalizeParentPhoneNumber(
  rawPhone: string | null | undefined,
  defaultCountryCode = '+91',
  fieldLabel = 'Registered parent/guardian mobile number'
): { valid: boolean; e164: string; indian10: string; reason?: string } {
  const cleaned = String(rawPhone || '').replace(/[\s\-().]/g, '');
  if (!cleaned) {
    return {
      valid: false,
      e164: '',
      indian10: '',
      reason: `${fieldLabel} is missing.`,
    };
  }

  if (/^[6-9]\d{9}$/.test(cleaned)) {
    const cc = defaultCountryCode.startsWith('+') ? defaultCountryCode : `+${defaultCountryCode}`;
    return {
      valid: true,
      e164: `${cc}${cleaned}`,
      indian10: cleaned,
    };
  }

  if (/^0[6-9]\d{9}$/.test(cleaned)) {
    const ten = cleaned.slice(1);
    const cc = defaultCountryCode.startsWith('+') ? defaultCountryCode : `+${defaultCountryCode}`;
    return {
      valid: true,
      e164: `${cc}${ten}`,
      indian10: ten,
    };
  }

  if (/^91[6-9]\d{9}$/.test(cleaned)) {
    return {
      valid: true,
      e164: `+${cleaned}`,
      indian10: cleaned.slice(2),
    };
  }

  if (/^\+91[6-9]\d{9}$/.test(cleaned)) {
    return {
      valid: true,
      e164: cleaned,
      indian10: cleaned.slice(3),
    };
  }

  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return {
      valid: true,
      e164: cleaned,
      indian10: cleaned.replace(/^\+/, ''),
    };
  }

  return {
    valid: false,
    e164: '',
    indian10: '',
    reason: `${fieldLabel} is not in a valid mobile format.`,
  };
}

export function maskParentPhoneNumber(rawPhone: string | null | undefined): string {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '****';
  const last4 = trimmed.slice(-4);
  if (/^\+91\d{10}$/.test(trimmed)) {
    return `+91 ******${last4}`;
  }
  if (trimmed.startsWith('+') && trimmed.length > 7) {
    const ccMatch = /^\+(\d{1,2})/.exec(trimmed);
    if (ccMatch) {
      const cc = `+${ccMatch[1]}`;
      const restLen = Math.max(2, trimmed.length - cc.length - 4);
      return `${cc} ${'*'.repeat(restLen)}${last4}`;
    }
  }
  return `${'*'.repeat(Math.max(4, trimmed.length - 4))}${last4}`;
}

export function validateSenderIdentity(
  rawSender: unknown,
  provider: SmsGatewayProvider
): string {
  const cleaned = sanitizeText(rawSender, 24);
  if (provider === 'android_sim') {
    if (!cleaned) return 'Personal SIM';
    if (/^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
    if (/^[A-Za-z0-9 _.-]{2,24}$/.test(cleaned)) return cleaned;
    throw new ValidationError(
      'Sender label for Personal SIM must be a valid phone number or 2–24 character label.'
    );
  }

  if (!cleaned) {
    throw new ValidationError('Approved SMS Sender ID or sender number is required');
  }

  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }

  const upper = cleaned.toUpperCase();
  if (/^[A-Z0-9]{3,11}$/.test(upper)) {
    if (provider === 'twilio' && upper.length < 3) {
      throw new ValidationError('Sender ID must be at least 3 characters');
    }
    return upper;
  }

  throw new ValidationError(
    'Sender identity must be an approved 3–11 character alphanumeric DLT Header (e.g. DTPILT) or an E.164 phone number (e.g. +919800000000).'
  );
}

export function validateDltId(value: unknown, fieldName: string, required = false): string {
  const cleaned = sanitizeText(value, 40);
  if (!cleaned) {
    if (required) throw new ValidationError(`${fieldName} is required`);
    return '';
  }
  if (isRawSmsEventIdentifier(cleaned)) {
    throw new ValidationError(
      `${fieldName} cannot be a raw event name like "check_in" or "check_out"`
    );
  }
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(cleaned)) {
    throw new ValidationError(`${fieldName} must be 6–40 alphanumeric characters`);
  }
  return cleaned;
}

export function validateSmsTemplate(value: unknown, fieldName: string): string {
  const cleaned = sanitizeMultilineText(value, 1000).trim();
  if (!cleaned) {
    throw new ValidationError(`${fieldName} cannot be empty`);
  }
  if (isRawSmsEventIdentifier(cleaned)) {
    throw new ValidationError(
      `${fieldName} must contain an actual message, not a raw event name like "check_in" or "check_out"`
    );
  }
  return cleaned;
}

export function validateAndroidGatewayEndpointUrl(rawUrl: unknown): string {
  const cleaned = sanitizeText(rawUrl, 300);
  if (!cleaned) return '';

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new ValidationError('Android SMS Gateway endpoint URL must be a valid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ValidationError('Android SMS Gateway URL must start with https:// or http://.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host.startsWith('fe80:')
  ) {
    throw new ValidationError(
      'Loopback or cloud metadata addresses cannot be used as an Android SMS Gateway endpoint.'
    );
  }

  return parsed.toString();
}

export function formatSmsDateTime(
  timestamp: Date,
  attendanceDate: string,
  countryCode = '+91'
): { formattedDate: string; formattedTime: string } {
  const safeDate =
    timestamp instanceof Date && !Number.isNaN(timestamp.getTime()) ? timestamp : new Date();
  const timeZone = countryCode === '+91' ? 'Asia/Kolkata' : undefined;
  const formattedTime = safeDate.toLocaleTimeString('en-IN', {
    ...(timeZone ? { timeZone } : {}),
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  return {
    formattedDate: attendanceDate?.trim() || safeDate.toISOString().slice(0, 10),
    formattedTime,
  };
}

function formatClassLabelForTemplate(
  template: string,
  className: string,
  sectionName: string
): { fullClassLabel: string; shortClassLabel: string } {
  const cleanClass = (className || '').trim();
  const cleanSection = (sectionName || '').trim();
  const shortClass = cleanClass.replace(/^class\s+/i, '').trim() || cleanClass;
  const shortSection = cleanSection.replace(/^section\s+/i, '').trim() || cleanSection;
  const hasLiteralClassPrefix = /\bclass\s+\{\{?\s*class\s*\}?\}/i.test(template);
  const emptyFallback = hasLiteralClassPrefix ? 'N/A' : 'Class';

  const fullClassLabel =
    cleanClass && shortSection
      ? `${cleanClass} - ${shortSection}`
      : cleanClass || shortSection || emptyFallback;
  const shortClassLabel =
    shortClass && shortSection
      ? `${shortClass} - ${shortSection}`
      : shortClass || shortSection || emptyFallback;

  return {
    fullClassLabel: hasLiteralClassPrefix ? shortClassLabel : fullClassLabel,
    shortClassLabel,
  };
}

function replacePlaceholder(template: string, name: string, value: string): string {
  const pattern = new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}|\\{\\s*${name}\\s*\\}`, 'gi');
  return template.replace(pattern, () => value);
}

export function renderSmsMessage(params: {
  template: string;
  studentName: string;
  className?: string;
  sectionName?: string;
  rollNumber: string;
  attendanceDate: string;
  eventTimestamp: Date;
  senderId: string;
  countryCode: string;
}): string {
  const { formattedDate, formattedTime } = formatSmsDateTime(
    params.eventTimestamp,
    params.attendanceDate,
    params.countryCode
  );
  const { fullClassLabel, shortClassLabel } = formatClassLabelForTemplate(
    params.template,
    params.className || '',
    params.sectionName || ''
  );
  const safeStudentName = (params.studentName || 'Student').trim() || 'Student';
  const safeClassName = (params.className || '').trim() || shortClassLabel;
  const safeSection = (params.sectionName || '').trim();
  const safeRollNumber = (params.rollNumber || '').trim();
  const safeSenderId = (params.senderId || '').trim();

  let output = params.template;
  output = replacePlaceholder(output, 'student_name', safeStudentName);
  output = replacePlaceholder(output, 'studentName', safeStudentName);
  output = replacePlaceholder(output, 'class', fullClassLabel);
  output = replacePlaceholder(output, 'className', safeClassName);
  output = replacePlaceholder(output, 'section', safeSection);
  output = replacePlaceholder(output, 'division', safeSection);
  output = replacePlaceholder(output, 'time', formattedTime);
  output = replacePlaceholder(output, 'rollNumber', safeRollNumber);
  output = replacePlaceholder(output, 'roll_number', safeRollNumber);
  output = replacePlaceholder(output, 'date', formattedDate);
  output = replacePlaceholder(output, 'senderId', safeSenderId);
  return output.trim();
}

function buildAdminAttendanceAlertBody(params: {
  eventType: 'check_in' | 'check_out';
  studentName: string;
  className: string;
  sectionName: string;
  attendanceDate: string;
  eventTimestamp: Date;
  countryCode: string;
}): string {
  const { formattedDate, formattedTime } = formatSmsDateTime(
    params.eventTimestamp,
    params.attendanceDate,
    params.countryCode || '+91'
  );
  const classShort = [
    (params.className || '').replace(/^class\s+/i, '').trim() || params.className || '',
    (params.sectionName || '').replace(/^section\s+/i, '').trim() || params.sectionName || '',
  ]
    .filter(Boolean)
    .join(' - ');
  const safeName = (params.studentName || 'Student').trim() || 'Student';
  return `[Admin Alert] ${safeName}${classShort ? ` (Class ${classShort})` : ''} has ${
    params.eventType === 'check_in' ? 'checked in' : 'checked out'
  } at ${formattedTime} on ${formattedDate}.`;
}

function buildRenderedAttendanceSms(params: {
  settings: SmsSettingsRow;
  eventType: 'check_in' | 'check_out';
  recipientType: 'parent' | 'admin';
  studentName: string;
  className: string;
  sectionName: string;
  rollNumber: string;
  attendanceDate: string;
  eventTimestamp: Date;
  senderIdentity: string;
  source: string;
}): { messageBody: string; usedFallback: boolean } {
  const countryCode = params.settings.countryCode || '+91';
  const safeStudentName = (params.studentName || 'Student').trim() || 'Student';

  if (params.recipientType === 'admin') {
    return {
      messageBody: buildAdminAttendanceAlertBody({
        eventType: params.eventType,
        studentName: safeStudentName,
        className: params.className,
        sectionName: params.sectionName,
        attendanceDate: params.attendanceDate,
        eventTimestamp: params.eventTimestamp,
        countryCode,
      }),
      usedFallback: false,
    };
  }

  const rawSavedTemplate =
    params.eventType === 'check_in'
      ? params.settings.checkInMessageTemplate
      : params.settings.checkOutMessageTemplate;
  const resolved = resolveSafeSmsTemplate(rawSavedTemplate, params.eventType, {
    organizationId: params.settings.organizationId,
    source: params.source,
  });

  const renderWith = (template: string) =>
    renderSmsMessage({
      template,
      studentName: safeStudentName,
      className: params.className || '',
      sectionName: params.sectionName || '',
      rollNumber: params.rollNumber || '',
      attendanceDate: params.attendanceDate,
      eventTimestamp: params.eventTimestamp,
      senderId: params.senderIdentity,
      countryCode,
    });

  let usedFallback = resolved.usedFallback;
  let rendered = '';
  try {
    rendered = renderWith(resolved.template);
  } catch (err) {
    console.error('[SMS] Failed to render saved SMS template; using default template.', {
      organizationId: params.settings.organizationId,
      eventType: params.eventType,
      source: params.source,
      error: err instanceof Error ? err.message : String(err),
    });
    rendered = '';
  }

  if (!rendered || isRawSmsEventIdentifier(rendered)) {
    const defaultTemplate =
      params.eventType === 'check_in' ? DEFAULT_CHECK_IN_TEMPLATE : DEFAULT_CHECK_OUT_TEMPLATE;
    console.warn(
      '[SMS] Rendered SMS body was empty or matched a raw event identifier; re-rendering with default template.',
      {
        organizationId: params.settings.organizationId,
        eventType: params.eventType,
        source: params.source,
      }
    );
    usedFallback = true;
    try {
      rendered = renderWith(defaultTemplate);
    } catch {
      rendered = '';
    }
  }

  if (!rendered || isRawSmsEventIdentifier(rendered)) {
    const { formattedDate, formattedTime } = formatSmsDateTime(
      params.eventTimestamp,
      params.attendanceDate,
      countryCode
    );
    usedFallback = true;
    rendered = `Attendance update: ${safeStudentName} has ${
      params.eventType === 'check_in' ? 'checked in' : 'checked out'
    } at ${formattedTime} on ${formattedDate}.`;
  }

  return { messageBody: rendered, usedFallback };
}

export async function getOrCreateSmsSettings(organizationId: number): Promise<SmsSettingsRow> {
  const [existing] = await db
    .select()
    .from(smsSettings)
    .where(eq(smsSettings.organizationId, organizationId))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(smsSettings)
    .values({
      organizationId,
      enabled: false,
      gatewayProvider: 'android_sim',
      senderId: 'Personal SIM',
      countryCode: '+91',
      adminMobileNumber: '',
      parentNotificationsEnabled: true,
      adminNotificationsEnabled: false,
      androidGatewayConnectionMode: 'agent_polling',
      androidGatewayEndpointUrl: '',
      androidGatewayTokenHash: '',
      androidGatewayDeviceName: '',
      androidGatewayLastError: '',
      dltEntityId: '',
      dltCheckInTemplateId: '',
      dltCheckOutTemplateId: '',
      checkInMessageTemplate: DEFAULT_CHECK_IN_TEMPLATE,
      checkOutMessageTemplate: DEFAULT_CHECK_OUT_TEMPLATE,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [refetched] = await db
    .select()
    .from(smsSettings)
    .where(eq(smsSettings.organizationId, organizationId))
    .limit(1);
  return refetched;
}

export async function expireStaleAndroidSms(organizationId?: number) {
  const cutoff = new Date(Date.now() - ANDROID_CLAIM_TIMEOUT_MS);
  const now = new Date();
  await db
    .update(smsNotifications)
    .set({
      status: 'failed',
      errorMessage:
        'Timed out waiting for Android SIM phone confirmation. Check phone internet/SIM signal and tap Retry.',
      updatedAt: now,
    })
    .where(
      and(
        ...(organizationId ? [eq(smsNotifications.organizationId, organizationId)] : []),
        eq(smsNotifications.gatewayProvider, 'android_sim'),
        eq(smsNotifications.status, 'sending'),
        lt(smsNotifications.claimedAt, cutoff)
      )
    );
}

interface GatewayDispatchResult {
  ok: boolean;
  status: SmsDeliveryStatus;
  providerMessageId: string;
  providerResponse: string;
  errorMessage: string;
}

async function dispatchSmsViaGateway(params: {
  provider: SmsGatewayProvider;
  settings: SmsSettingsRow;
  senderIdentity: string;
  recipientE164: string;
  recipientIndian10: string;
  messageBody: string;
  eventType: SmsEventType;
  studentName: string;
  className?: string;
  attendanceDate: string;
  formattedTime: string;
  dltEntityId: string;
  dltTemplateId: string;
  idempotencyKey: string;
}): Promise<GatewayDispatchResult> {
  const {
    provider,
    settings,
    senderIdentity,
    recipientE164,
    recipientIndian10,
    eventType,
    studentName,
    className = '',
    attendanceDate,
    formattedTime,
    dltEntityId,
    dltTemplateId,
    idempotencyKey,
  } = params;
  const messageBody = (params.messageBody || '').trim();
  const maskedRecipient = maskParentPhoneNumber(recipientE164);

  if (!messageBody || isRawSmsEventIdentifier(messageBody)) {
    console.error('[SMS] Blocked dispatch of empty or raw event identifier message body.', {
      organizationId: settings.organizationId,
      provider,
      eventType,
      recipient: maskedRecipient,
    });
    return {
      ok: false,
      status: 'failed',
      providerMessageId: '',
      providerResponse: '',
      errorMessage:
        'Blocked invalid SMS body: rendered message is empty or contains only an event identifier.',
    };
  }

  if ((provider === 'msg91' || provider === 'fast2sms') && isRawSmsEventIdentifier(dltTemplateId)) {
    console.error('[SMS] Blocked dispatch with raw event identifier as DLT template ID.', {
      organizationId: settings.organizationId,
      provider,
      eventType,
      recipient: maskedRecipient,
    });
    return {
      ok: false,
      status: 'failed',
      providerMessageId: '',
      providerResponse: '',
      errorMessage:
        'Invalid DLT Template ID: configure the approved provider Template ID instead of "check_in" or "check_out".',
    };
  }

  if (provider === 'android_sim') {
    const mode = (settings.androidGatewayConnectionMode ||
      'agent_polling') as AndroidGatewayConnectionMode;
    const tokenConfigured = Boolean(
      settings.androidGatewayTokenHash?.trim() || process.env.ANDROID_SMS_GATEWAY_TOKEN?.trim()
    );

    if (mode === 'agent_polling') {
      if (!tokenConfigured) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: '',
          errorMessage:
            'Personal SIM Gateway is not paired yet. Generate a Gateway Key in Admin Settings and pair your Android phone.',
        };
      }

      const gatewayLive = computeAndroidGatewayStatus(settings);
      // Never fake 'sent' in polling mode — stay 'pending' until Android phone polls & confirms SIM send.
      return {
        ok: true,
        status: 'pending',
        providerMessageId: '',
        providerResponse: gatewayLive.online
          ? 'Queued for connected Android SIM device'
          : 'Queued as pending (waiting for Android SIM device heartbeat)',
        errorMessage: '',
      };
    }

    // http_push mode to configured Android SMS Gateway endpoint
    const endpointUrl =
      settings.androidGatewayEndpointUrl?.trim() || process.env.ANDROID_SMS_GATEWAY_URL?.trim();
    if (!endpointUrl) {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage:
          'Android SMS Gateway URL is not configured in Admin Settings or ANDROID_SMS_GATEWAY_URL.',
      };
    }

    let parsedUrl: URL;
    try {
      const safeStr = validateAndroidGatewayEndpointUrl(endpointUrl);
      parsedUrl = new URL(safeStr);
    } catch (urlErr) {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage:
          urlErr instanceof Error ? urlErr.message : 'Invalid Android SMS Gateway URL.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const pushToken = process.env.ANDROID_SMS_GATEWAY_TOKEN?.trim();
      const resp = await fetch(parsedUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
          ...(pushToken ? { Authorization: `Bearer ${pushToken}` } : {}),
        },
        body: JSON.stringify({
          to: recipientE164,
          phone: recipientE164,
          message: messageBody,
          text: messageBody,
          body: messageBody,
          messageBody,
          content: messageBody,
          from: senderIdentity,
          studentName,
          className,
          attendanceDate,
          eventTime: formattedTime,
          idempotencyKey,
          eventType,
        }),
        signal: controller.signal,
      });

      const bodyText = await resp.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        // non-JSON response
      }

      if (!resp.ok) {
        const errMsg = String(
          parsed.error || parsed.message || `Android SMS Gateway returned HTTP ${resp.status}`
        ).slice(0, 300);
        await db
          .update(smsSettings)
          .set({ androidGatewayLastError: errMsg, updatedAt: new Date() })
          .where(eq(smsSettings.id, settings.id));
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: bodyText.slice(0, 300),
          errorMessage: errMsg,
        };
      }

      const rawStatus = String(parsed.status || 'sent').toLowerCase();
      const mappedStatus: SmsDeliveryStatus =
        rawStatus === 'delivered'
          ? 'delivered'
          : rawStatus === 'pending' || rawStatus === 'queued'
            ? 'pending'
            : rawStatus === 'failed'
              ? 'failed'
              : 'sent';

      await db
        .update(smsSettings)
        .set({
          androidGatewayLastSeenAt: new Date(),
          androidGatewayLastError:
            mappedStatus === 'failed'
              ? String(parsed.error || 'Android SIM gateway reported failure').slice(0, 300)
              : '',
          updatedAt: new Date(),
        })
        .where(eq(smsSettings.id, settings.id));

      return {
        ok: mappedStatus !== 'failed',
        status: mappedStatus,
        providerMessageId: String(parsed.messageId || parsed.id || ''),
        providerResponse: bodyText.slice(0, 300),
        errorMessage:
          mappedStatus === 'failed'
            ? String(parsed.error || parsed.message || 'Android SIM send failed')
            : '',
      };
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Android SMS Gateway did not respond within 10 seconds (phone may be offline).'
            : `Cannot reach Android SMS Gateway: ${err.message}`
          : 'Android SMS Gateway is unreachable.';
      await db
        .update(smsSettings)
        .set({ androidGatewayLastError: msg.slice(0, 300), updatedAt: new Date() })
        .where(eq(smsSettings.id, settings.id));
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage: msg.slice(0, 300),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    if (provider === 'msg91') {
      const authKey = process.env.MSG91_AUTH_KEY?.trim();
      if (!authKey) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: '',
          errorMessage:
            'MSG91 credentials are not configured in backend environment variables (MSG91_AUTH_KEY).',
        };
      }
      if (!dltTemplateId) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: '',
          errorMessage: `TRAI DLT Template ID for ${
            eventType === 'check_in' ? 'Check-in' : 'Check-out'
          } is required for MSG91.`,
        };
      }

      const mobiles = recipientE164.replace(/^\+/, '');
      const resp = await fetch('https://control.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          authkey: authKey,
        },
        body: JSON.stringify({
          template_id: dltTemplateId,
          sender: senderIdentity,
          short_url: '0',
          ...(dltEntityId ? { DLT_PE_ID: dltEntityId } : {}),
          recipients: [
            {
              mobiles,
              student_name: studentName,
              studentName,
              class: className,
              className,
              time: formattedTime,
              date: attendanceDate,
              senderId: senderIdentity,
              message: messageBody,
            },
          ],
        }),
        signal: controller.signal,
      });

      const bodyText = await resp.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        // non-JSON response
      }

      if (!resp.ok || parsed.type === 'error') {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: bodyText.slice(0, 300),
          errorMessage: String(parsed.message || `MSG91 gateway error (HTTP ${resp.status})`),
        };
      }

      return {
        ok: true,
        status: 'sent',
        providerMessageId: String(parsed.request_id || parsed.message || ''),
        providerResponse: bodyText.slice(0, 300),
        errorMessage: '',
      };
    }

    if (provider === 'fast2sms') {
      const apiKey = process.env.FAST2SMS_API_KEY?.trim();
      if (!apiKey) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: '',
          errorMessage:
            'Fast2SMS credentials are not configured in backend environment variables (FAST2SMS_API_KEY).',
        };
      }
      if (!dltTemplateId) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: '',
          errorMessage: `TRAI DLT Template ID for ${
            eventType === 'check_in' ? 'Check-in' : 'Check-out'
          } is required for Fast2SMS DLT route.`,
        };
      }

      const resp = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: {
          authorization: apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          route: 'dlt',
          sender_id: senderIdentity,
          message: dltTemplateId,
          variables_values: `${studentName}|${formattedTime}`,
          flash: 0,
          numbers: recipientIndian10,
          ...(dltEntityId ? { entity_id: dltEntityId } : {}),
        }),
        signal: controller.signal,
      });

      const bodyText = await resp.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        // ignore
      }

      if (!resp.ok || parsed.return === false) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: bodyText.slice(0, 300),
          errorMessage: String(parsed.message || `Fast2SMS gateway error (HTTP ${resp.status})`),
        };
      }

      return {
        ok: true,
        status: 'sent',
        providerMessageId: String(parsed.request_id || ''),
        providerResponse: bodyText.slice(0, 300),
        errorMessage: '',
      };
    }

    if (provider === 'twilio') {
      const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
      const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
      if (!accountSid || !authToken) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: '',
          errorMessage:
            'Twilio credentials are not configured in backend environment variables (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN).',
        };
      }

      const fromIdentity = process.env.TWILIO_FROM_NUMBER?.trim() || senderIdentity;
      const form = new URLSearchParams({
        To: recipientE164,
        From: fromIdentity,
        Body: messageBody,
      });
      const authHeader = Buffer.from(`${accountSid}:${authToken}`).toString('base64');

      const resp = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authHeader}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
          signal: controller.signal,
        }
      );

      const bodyText = await resp.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        // ignore
      }

      if (!resp.ok) {
        return {
          ok: false,
          status: 'failed',
          providerMessageId: '',
          providerResponse: bodyText.slice(0, 300),
          errorMessage: String(parsed.message || `Twilio API error (HTTP ${resp.status})`),
        };
      }

      const twStatus = String(parsed.status || '').toLowerCase();
      const mappedStatus: SmsDeliveryStatus =
        twStatus === 'delivered'
          ? 'delivered'
          : twStatus === 'failed' || twStatus === 'undelivered'
            ? 'failed'
            : 'sent';

      return {
        ok: mappedStatus !== 'failed',
        status: mappedStatus,
        providerMessageId: String(parsed.sid || ''),
        providerResponse: bodyText.slice(0, 300),
        errorMessage: mappedStatus === 'failed' ? String(parsed.error_message || 'Delivery failed') : '',
      };
    }

    // custom_dlt_webhook
    const gatewayUrl = process.env.SMS_GATEWAY_URL?.trim();
    if (!gatewayUrl) {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage:
          'Custom SMS gateway URL is not configured in backend environment variables (SMS_GATEWAY_URL).',
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(gatewayUrl);
    } catch {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage: 'Configured SMS_GATEWAY_URL is not a valid URL.',
      };
    }

    if (
      (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') ||
      parsedUrl.hostname === '169.254.169.254'
    ) {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage: 'SMS_GATEWAY_URL must use a valid external http or https endpoint.',
      };
    }

    const gatewayApiKey = process.env.SMS_GATEWAY_API_KEY?.trim();
    const resp = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey,
        ...(gatewayApiKey ? { Authorization: `Bearer ${gatewayApiKey}` } : {}),
      },
      body: JSON.stringify({
        to: recipientE164,
        phone: recipientE164,
        message: messageBody,
        text: messageBody,
        body: messageBody,
        messageBody,
        content: messageBody,
        from: senderIdentity,
        studentName,
        className,
        attendanceDate,
        eventTime: formattedTime,
        dltEntityId,
        dltTemplateId,
        idempotencyKey,
        eventType,
      }),
      signal: controller.signal,
    });

    const bodyText = await resp.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      // ignore
    }

    if (!resp.ok) {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: bodyText.slice(0, 300),
        errorMessage: String(parsed.error || parsed.message || `SMS gateway returned HTTP ${resp.status}`),
      };
    }

    const rawRemoteStatus = String(parsed.status || 'sent').toLowerCase();
    const mappedStatus: SmsDeliveryStatus =
      rawRemoteStatus === 'delivered'
        ? 'delivered'
        : rawRemoteStatus === 'pending'
          ? 'pending'
          : rawRemoteStatus === 'failed'
            ? 'failed'
            : 'sent';

    return {
      ok: mappedStatus !== 'failed',
      status: mappedStatus,
      providerMessageId: String(parsed.messageId || parsed.id || ''),
      providerResponse: bodyText.slice(0, 300),
      errorMessage: mappedStatus === 'failed' ? String(parsed.error || 'Gateway marked delivery failed') : '',
    };
  } catch (err: unknown) {
    const msg =
      err instanceof Error
        ? err.name === 'AbortError'
          ? 'SMS gateway request timed out after 10 seconds.'
          : err.message
        : 'Unexpected SMS gateway communication failure.';
    return {
      ok: false,
      status: 'failed',
      providerMessageId: '',
      providerResponse: '',
      errorMessage: msg.slice(0, 300),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface TriggerAttendanceSmsInput {
  organizationId: number;
  attendanceRecordId: number;
  studentId: number;
  attendanceDate: string;
  eventType: 'check_in' | 'check_out';
  eventTimestamp: Date;
  actorUserId: number | null;
  actorUserName: string;
}

export interface SmsDispatchOutcome {
  triggered: boolean;
  duplicatePrevented?: boolean;
  disabled?: boolean;
  unverifiedSampleContact?: boolean;
  status?: SmsDeliveryStatus;
  recipientPhone?: string;
  senderIdentity?: string;
  messageBody?: string;
  errorMessage?: string;
  gatewayProvider?: string;
  gatewayOnline?: boolean;
  adminNotified?: boolean;
  adminStatus?: SmsDeliveryStatus;
  adminPhone?: string;
}

export function buildSmsOutcome(
  dispatch: {
    triggered: boolean;
    duplicatePrevented?: boolean;
    disabled?: boolean;
    unverifiedSampleContact?: boolean;
    gatewayOnline?: boolean;
    notification?: typeof smsNotifications.$inferSelect;
    adminNotification?: typeof smsNotifications.$inferSelect;
  } | null
): SmsDispatchOutcome | null {
  if (!dispatch) return null;
  const n = dispatch.notification || dispatch.adminNotification;
  return {
    triggered: dispatch.triggered,
    duplicatePrevented: dispatch.duplicatePrevented,
    disabled: dispatch.disabled,
    unverifiedSampleContact: dispatch.unverifiedSampleContact,
    status: n ? (n.status as SmsDeliveryStatus) : undefined,
    recipientPhone: dispatch.notification?.recipientPhone
      ? maskParentPhoneNumber(dispatch.notification.recipientPhone)
      : dispatch.adminNotification?.recipientPhone
        ? maskParentPhoneNumber(dispatch.adminNotification.recipientPhone)
        : undefined,
    senderIdentity: n?.senderIdentity || undefined,
    messageBody: n?.messageBody || undefined,
    errorMessage: n?.errorMessage || undefined,
    gatewayProvider: n?.gatewayProvider || undefined,
    gatewayOnline: dispatch.gatewayOnline,
    adminNotified: Boolean(dispatch.adminNotification),
    adminStatus: dispatch.adminNotification
      ? (dispatch.adminNotification.status as SmsDeliveryStatus)
      : undefined,
    adminPhone: dispatch.adminNotification?.recipientPhone
      ? maskParentPhoneNumber(dispatch.adminNotification.recipientPhone)
      : undefined,
  };
}

function resolveSenderIdentity(settings: SmsSettingsRow, provider: SmsGatewayProvider): string {
  if (provider === 'twilio' && process.env.TWILIO_FROM_NUMBER?.trim()) {
    return process.env.TWILIO_FROM_NUMBER.trim();
  }
  if (provider === 'android_sim') {
    const adminCheck = normalizeParentPhoneNumber(
      settings.adminMobileNumber,
      settings.countryCode || '+91',
      'Admin mobile number'
    );
    if (adminCheck.valid && (!settings.senderId || settings.senderId === 'DTPILT')) {
      return adminCheck.e164;
    }
    return settings.senderId || 'Personal SIM';
  }
  return settings.senderId || 'DTPILT';
}

async function createAndDispatchSingleSms(params: {
  organizationId: number;
  settings: SmsSettingsRow;
  studentId: number | null;
  studentName: string;
  className: string;
  sectionName: string;
  rollNumber: string;
  attendanceRecordId: number | null;
  attendanceDate: string;
  eventType: SmsEventType;
  recipientType: SmsRecipientType;
  rawPhone: string;
  messageBody: string;
  dltTemplateId: string;
  idempotencyKey: string;
  eventTimestamp: Date;
  actorUserId: number | null;
  actorUserName: string;
}): Promise<{
  created: boolean;
  duplicatePrevented?: boolean;
  notification?: typeof smsNotifications.$inferSelect;
}> {
  const provider = (params.settings.gatewayProvider || 'android_sim') as SmsGatewayProvider;
  const senderIdentity = resolveSenderIdentity(params.settings, provider);
  const phoneLabel =
    params.recipientType === 'admin'
      ? 'Admin mobile number'
      : 'Registered parent/guardian mobile number';
  const phoneCheck = normalizeParentPhoneNumber(
    params.rawPhone,
    params.settings.countryCode || '+91',
    phoneLabel
  );

  const safeMessageBody = (params.messageBody || '').trim();
  const displayClassName = formatClassLabelForTemplate(
    '{class}',
    params.className || '',
    params.sectionName || ''
  ).fullClassLabel;
  const gatewayClassName =
    (params.className || '').trim() || (params.sectionName || '').trim() ? displayClassName : '';

  const insertedRows = await db
    .insert(smsNotifications)
    .values({
      organizationId: params.organizationId,
      studentId: params.studentId,
      attendanceRecordId: params.attendanceRecordId,
      attendanceDate: params.attendanceDate,
      eventType: params.eventType,
      recipientType: params.recipientType,
      idempotencyKey: params.idempotencyKey,
      recipientPhone: phoneCheck.valid ? phoneCheck.e164 : sanitizeText(params.rawPhone, 40),
      senderIdentity,
      messageBody: safeMessageBody,
      gatewayProvider: provider,
      dltTemplateId: params.dltTemplateId,
      status: 'pending',
      attemptCount: 1,
      eventTimestamp: params.eventTimestamp,
    })
    .onConflictDoNothing()
    .returning();

  if (insertedRows.length === 0) {
    return { created: false, duplicatePrevented: true };
  }

  const pendingRow = insertedRows[0];

  if (!safeMessageBody || isRawSmsEventIdentifier(safeMessageBody)) {
    const errMsg =
      'Blocked invalid SMS body: rendered template is empty or contains only an event identifier.';
    console.error('[SMS] Blocked saving/dispatching raw event identifier or empty SMS body.', {
      organizationId: params.organizationId,
      notificationId: pendingRow.id,
      eventType: params.eventType,
      recipientType: params.recipientType,
      recipient: maskParentPhoneNumber(phoneCheck.valid ? phoneCheck.e164 : params.rawPhone),
    });
    const [failedRow] = await db
      .update(smsNotifications)
      .set({
        status: 'failed',
        errorMessage: errMsg,
        updatedAt: new Date(),
      })
      .where(eq(smsNotifications.id, pendingRow.id))
      .returning();
    return { created: true, notification: failedRow };
  }

  if (!phoneCheck.valid) {
    const [failedRow] = await db
      .update(smsNotifications)
      .set({
        status: 'failed',
        errorMessage: `${phoneCheck.reason} Update the ${
          params.recipientType === 'admin' ? 'Admin SMS settings' : 'student record'
        } with a valid mobile number.`,
        updatedAt: new Date(),
      })
      .where(eq(smsNotifications.id, pendingRow.id))
      .returning();

    await logActivity({
      organizationId: params.organizationId,
      userId: params.actorUserId,
      userName: params.actorUserName,
      action: `${params.eventType === 'check_out' ? 'Check-out' : 'Check-in'} SMS failed`,
      entityType: 'sms_notification',
      entityId: failedRow.id,
      referenceText: `${params.studentName} · Missing/invalid ${params.recipientType} mobile`,
      verificationMethod: provider.toUpperCase(),
      result: 'Failed',
    });

    console.warn('[SMS] Skipped dispatch due to missing/invalid phone number.', {
      organizationId: params.organizationId,
      notificationId: failedRow.id,
      eventType: params.eventType,
      recipientType: params.recipientType,
    });

    return { created: true, notification: failedRow };
  }

  const { formattedTime } = formatSmsDateTime(
    params.eventTimestamp,
    params.attendanceDate,
    params.settings.countryCode || '+91'
  );

  const result = await dispatchSmsViaGateway({
    provider,
    settings: params.settings,
    senderIdentity,
    recipientE164: phoneCheck.e164,
    recipientIndian10: phoneCheck.indian10,
    messageBody: safeMessageBody,
    eventType: params.eventType,
    studentName: params.studentName,
    className: gatewayClassName,
    attendanceDate: params.attendanceDate,
    formattedTime,
    dltEntityId: params.settings.dltEntityId || '',
    dltTemplateId: params.dltTemplateId,
    idempotencyKey: params.idempotencyKey,
  });

  const dispatchLog = {
    organizationId: params.organizationId,
    notificationId: pendingRow.id,
    provider,
    eventType: params.eventType,
    recipientType: params.recipientType,
    recipient: maskParentPhoneNumber(phoneCheck.e164),
    status: result.status,
    messageLength: safeMessageBody.length,
    ...(result.providerMessageId ? { providerMessageId: result.providerMessageId } : {}),
    ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
  };
  if (result.ok) {
    console.info('[SMS] Dispatch completed.', dispatchLog);
  } else {
    console.warn('[SMS] Dispatch failed.', dispatchLog);
  }

  const now = new Date();
  const [finalRow] = await db
    .update(smsNotifications)
    .set({
      status: result.status,
      providerMessageId: result.providerMessageId,
      providerResponse: result.providerResponse,
      errorMessage: result.errorMessage,
      sentAt: result.status === 'sent' || result.status === 'delivered' ? now : null,
      deliveredAt: result.status === 'delivered' ? now : null,
      updatedAt: now,
    })
    .where(eq(smsNotifications.id, pendingRow.id))
    .returning();

  const eventLabel =
    params.eventType === 'test'
      ? 'Test SMS'
      : params.eventType === 'check_in'
        ? 'Check-in SMS'
        : 'Check-out SMS';

  await logActivity({
    organizationId: params.organizationId,
    userId: params.actorUserId,
    userName: params.actorUserName,
    action: `${eventLabel} ${
      result.status === 'pending' ? 'queued' : result.ok ? 'sent' : 'failed'
    }`,
    entityType: 'sms_notification',
    entityId: finalRow.id,
    referenceText: `${params.studentName} → ${params.recipientType.toUpperCase()} (${maskParentPhoneNumber(phoneCheck.e164)})`,
    verificationMethod: provider.toUpperCase(),
    result:
      result.status === 'pending'
        ? 'Queued for Android SIM'
        : result.ok
          ? 'Success'
          : 'Failed',
  });

  if (!result.ok) {
    await createNotification({
      organizationId: params.organizationId,
      userId: null,
      type: 'sms_failed',
      title: `${params.recipientType === 'admin' ? 'Admin' : 'Parent'} ${eventLabel} Failed`,
      message: `Could not send SMS for ${params.studentName} (${maskParentPhoneNumber(phoneCheck.e164)}): ${result.errorMessage}`,
    });
  }

  return { created: true, notification: finalRow };
}

export async function triggerAttendanceParentSms(input: TriggerAttendanceSmsInput): Promise<{
  triggered: boolean;
  duplicatePrevented?: boolean;
  disabled?: boolean;
  unverifiedSampleContact?: boolean;
  gatewayOnline?: boolean;
  notification?: typeof smsNotifications.$inferSelect;
  adminNotification?: typeof smsNotifications.$inferSelect;
}> {
  await expireStaleAndroidSms(input.organizationId);
  const settings = await getOrCreateSmsSettings(input.organizationId);
  if (
    !settings.enabled ||
    (!settings.parentNotificationsEnabled && !settings.adminNotificationsEnabled)
  ) {
    return { triggered: false, disabled: true };
  }

  const [stu] = await db
    .select({
      id: students.id,
      fullName: students.fullName,
      rollNumber: students.rollNumber,
      guardianName: students.guardianName,
      guardianContact: students.guardianContact,
      isSampleRecord: students.isSampleRecord,
      contactVerified: students.contactVerified,
      className: classes.name,
      sectionName: divisions.name,
    })
    .from(students)
    .leftJoin(classes, eq(students.classId, classes.id))
    .leftJoin(divisions, eq(students.divisionId, divisions.id))
    .where(
      and(eq(students.id, input.studentId), eq(students.organizationId, input.organizationId))
    )
    .limit(1);

  if (!stu) {
    return { triggered: false };
  }

  const provider = (settings.gatewayProvider || 'android_sim') as SmsGatewayProvider;
  const senderIdentity = resolveSenderIdentity(settings, provider);
  const dltTemplateId =
    input.eventType === 'check_in'
      ? settings.dltCheckInTemplateId || ''
      : settings.dltCheckOutTemplateId || '';

  const { messageBody: parentMessageBody, usedFallback } = buildRenderedAttendanceSms({
    settings,
    eventType: input.eventType,
    recipientType: 'parent',
    studentName: stu.fullName,
    className: stu.className || '',
    sectionName: stu.sectionName || '',
    rollNumber: stu.rollNumber,
    attendanceDate: input.attendanceDate,
    eventTimestamp: input.eventTimestamp,
    senderIdentity,
    source: 'attendance_trigger',
  });

  console.info('[SMS] Prepared attendance SMS notification.', {
    organizationId: input.organizationId,
    studentId: stu.id,
    eventType: input.eventType,
    provider,
    usedFallbackTemplate: usedFallback,
    messageLength: parentMessageBody.length,
    parentEnabled: Boolean(settings.parentNotificationsEnabled),
    adminEnabled: Boolean(settings.adminNotificationsEnabled),
  });

  let parentNotification: typeof smsNotifications.$inferSelect | undefined;
  let adminNotification: typeof smsNotifications.$inferSelect | undefined;
  let unverifiedSampleContact = false;
  let duplicatePrevented = false;

  // 1. Parent SMS Notification (independent preference + sample record safeguard)
  if (settings.parentNotificationsEnabled) {
    if (!stu.contactVerified || stu.isSampleRecord) {
      unverifiedSampleContact = true;
    } else {
      const parentRes = await createAndDispatchSingleSms({
        organizationId: input.organizationId,
        settings,
        studentId: stu.id,
        studentName: stu.fullName,
        className: stu.className || '',
        sectionName: stu.sectionName || '',
        rollNumber: stu.rollNumber,
        attendanceRecordId: input.attendanceRecordId,
        attendanceDate: input.attendanceDate,
        eventType: input.eventType,
        recipientType: 'parent',
        rawPhone: stu.guardianContact || '',
        messageBody: parentMessageBody,
        dltTemplateId,
        idempotencyKey: `${input.organizationId}:${stu.id}:${input.attendanceDate}:${input.eventType}:parent`,
        eventTimestamp: input.eventTimestamp,
        actorUserId: input.actorUserId,
        actorUserName: input.actorUserName,
      });
      if (parentRes.duplicatePrevented) duplicatePrevented = true;
      parentNotification = parentRes.notification;
    }
  }

  // 2. Admin Mobile Notification (independent preference)
  if (settings.adminNotificationsEnabled && settings.adminMobileNumber.trim()) {
    const { messageBody: adminMessageBody } = buildRenderedAttendanceSms({
      settings,
      eventType: input.eventType,
      recipientType: 'admin',
      studentName: stu.fullName,
      className: stu.className || '',
      sectionName: stu.sectionName || '',
      rollNumber: stu.rollNumber,
      attendanceDate: input.attendanceDate,
      eventTimestamp: input.eventTimestamp,
      senderIdentity,
      source: 'attendance_trigger_admin',
    });

    const adminRes = await createAndDispatchSingleSms({
      organizationId: input.organizationId,
      settings,
      studentId: stu.id,
      studentName: stu.fullName,
      className: stu.className || '',
      sectionName: stu.sectionName || '',
      rollNumber: stu.rollNumber,
      attendanceRecordId: input.attendanceRecordId,
      attendanceDate: input.attendanceDate,
      eventType: input.eventType,
      recipientType: 'admin',
      rawPhone: settings.adminMobileNumber,
      messageBody: adminMessageBody,
      dltTemplateId,
      idempotencyKey: `${input.organizationId}:${stu.id}:${input.attendanceDate}:${input.eventType}:admin`,
      eventTimestamp: input.eventTimestamp,
      actorUserId: input.actorUserId,
      actorUserName: input.actorUserName,
    });
    if (adminRes.duplicatePrevented && !parentNotification) duplicatePrevented = true;
    adminNotification = adminRes.notification;
  }

  const gatewayOnline =
    provider === 'android_sim' ? computeAndroidGatewayStatus(settings).online : true;

  return {
    triggered: Boolean(parentNotification || adminNotification),
    duplicatePrevented: !parentNotification && !adminNotification && duplicatePrevented,
    unverifiedSampleContact: unverifiedSampleContact || undefined,
    gatewayOnline,
    notification: parentNotification,
    adminNotification,
  };
}

export async function sendAdminTestSms(params: {
  organizationId: number;
  actorUserId: number;
  actorUserName: string;
}) {
  await expireStaleAndroidSms(params.organizationId);
  const settings = await getOrCreateSmsSettings(params.organizationId);
  const adminCheck = normalizeParentPhoneNumber(
    settings.adminMobileNumber,
    settings.countryCode || '+91',
    'Admin mobile number'
  );
  if (!adminCheck.valid) {
    throw new ValidationError(
      `${adminCheck.reason} Enter and save a valid Admin Mobile Number first.`,
      400
    );
  }

  const now = new Date();
  const dateStr = todayIsoDate();
  const { formattedTime } = formatSmsDateTime(now, dateStr, settings.countryCode || '+91');
  const brandName = getPublicBrandingSync(params.organizationId).websiteName;
  const messageBody = `${brandName} SMS Test: Personal SIM Gateway check at ${formattedTime} on ${dateStr}.`;

  const res = await createAndDispatchSingleSms({
    organizationId: params.organizationId,
    settings,
    studentId: null,
    studentName: 'Admin Gateway Test',
    className: '',
    sectionName: '',
    rollNumber: 'TEST',
    attendanceRecordId: null,
    attendanceDate: dateStr,
    eventType: 'test',
    recipientType: 'admin',
    rawPhone: adminCheck.e164,
    messageBody,
    dltTemplateId: '',
    idempotencyKey: `test:${params.organizationId}:${now.getTime()}:${crypto.randomUUID()}`,
    eventTimestamp: now,
    actorUserId: params.actorUserId,
    actorUserName: params.actorUserName,
  });

  if (!res.notification) {
    throw new ValidationError('Failed to create test SMS notification', 500);
  }

  return res.notification;
}

export async function retryFailedSmsNotification(params: {
  organizationId: number;
  notificationId: number;
  actorUserId: number;
  actorUserName: string;
}) {
  await expireStaleAndroidSms(params.organizationId);

  const [existing] = await db
    .select()
    .from(smsNotifications)
    .where(
      and(
        eq(smsNotifications.id, params.notificationId),
        eq(smsNotifications.organizationId, params.organizationId)
      )
    )
    .limit(1);

  if (!existing) {
    throw new ValidationError('SMS notification record not found', 404);
  }
  if (existing.status !== 'failed') {
    throw new ValidationError(
      `Only failed SMS notifications can be retried (current status: ${existing.status})`,
      409
    );
  }

  const claimed = await db
    .update(smsNotifications)
    .set({
      status: 'pending',
      attemptCount: existing.attemptCount + 1,
      errorMessage: '',
      claimedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(smsNotifications.id, existing.id),
        eq(smsNotifications.organizationId, params.organizationId),
        eq(smsNotifications.status, 'failed')
      )
    )
    .returning();

  if (claimed.length === 0) {
    throw new ValidationError('This SMS notification is already being retried', 409);
  }

  const settings = await getOrCreateSmsSettings(params.organizationId);
  const provider = (settings.gatewayProvider || 'android_sim') as SmsGatewayProvider;
  const senderIdentity = resolveSenderIdentity(settings, provider);
  const recipientType = (existing.recipientType || 'parent') as SmsRecipientType;
  const eventType = existing.eventType as SmsEventType;

  let targetRawPhone = settings.adminMobileNumber;
  let studentName = 'Admin Gateway Test';
  let className = '';
  let sectionName = '';
  let rollNumber = 'TEST';

  if (existing.studentId) {
    const [stu] = await db
      .select({
        id: students.id,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        guardianContact: students.guardianContact,
        isSampleRecord: students.isSampleRecord,
        contactVerified: students.contactVerified,
        className: classes.name,
        sectionName: divisions.name,
      })
      .from(students)
      .leftJoin(classes, eq(students.classId, classes.id))
      .leftJoin(divisions, eq(students.divisionId, divisions.id))
      .where(
        and(eq(students.id, existing.studentId), eq(students.organizationId, params.organizationId))
      )
      .limit(1);

    if (!stu) {
      const [failedRow] = await db
        .update(smsNotifications)
        .set({
          status: 'failed',
          errorMessage: 'Linked student record no longer exists.',
          updatedAt: new Date(),
        })
        .where(eq(smsNotifications.id, existing.id))
        .returning();
      return failedRow;
    }

    if (recipientType === 'parent' && (!stu.contactVerified || stu.isSampleRecord)) {
      const [failedRow] = await db
        .update(smsNotifications)
        .set({
          status: 'failed',
          errorMessage:
            'Automatic SMS is paused until this student’s parent contact number is replaced and verified by an administrator.',
          updatedAt: new Date(),
        })
        .where(eq(smsNotifications.id, existing.id))
        .returning();
      return failedRow;
    }

    studentName = stu.fullName;
    className = stu.className || '';
    sectionName = stu.sectionName || '';
    rollNumber = stu.rollNumber;
    if (recipientType === 'parent') {
      targetRawPhone = stu.guardianContact || '';
    }
  }

  let messageBody = (existing.messageBody || '').trim();
  let dltTemplateId = '';
  if (eventType === 'check_in' || eventType === 'check_out') {
    dltTemplateId =
      eventType === 'check_in'
        ? settings.dltCheckInTemplateId || ''
        : settings.dltCheckOutTemplateId || '';

    if (recipientType === 'parent' || !messageBody || isRawSmsEventIdentifier(messageBody)) {
      messageBody = buildRenderedAttendanceSms({
        settings,
        eventType,
        recipientType,
        studentName,
        className,
        sectionName,
        rollNumber,
        attendanceDate: existing.attendanceDate,
        eventTimestamp: existing.eventTimestamp,
        senderIdentity,
        source: 'retry',
      }).messageBody;
    }
  } else if (!messageBody || isRawSmsEventIdentifier(messageBody)) {
    const { formattedDate, formattedTime } = formatSmsDateTime(
      existing.eventTimestamp,
      existing.attendanceDate,
      settings.countryCode || '+91'
    );
    const brandName = getPublicBrandingSync(params.organizationId).websiteName;
    messageBody = `${brandName} SMS Test: Personal SIM Gateway check at ${formattedTime} on ${formattedDate}.`;
  }

  const phoneCheck = normalizeParentPhoneNumber(
    targetRawPhone,
    settings.countryCode || '+91',
    recipientType === 'admin' ? 'Admin mobile number' : 'Registered parent/guardian mobile number'
  );

  if (!phoneCheck.valid) {
    const [failedRow] = await db
      .update(smsNotifications)
      .set({
        recipientPhone: sanitizeText(targetRawPhone, 40),
        senderIdentity,
        messageBody,
        gatewayProvider: provider,
        dltTemplateId,
        status: 'failed',
        errorMessage: `${phoneCheck.reason} Update the ${
          recipientType === 'admin' ? 'Admin SMS settings' : 'student record'
        } with a valid mobile number.`,
        updatedAt: new Date(),
      })
      .where(eq(smsNotifications.id, existing.id))
      .returning();
    return failedRow;
  }

  const { formattedTime } = formatSmsDateTime(
    existing.eventTimestamp,
    existing.attendanceDate,
    settings.countryCode || '+91'
  );
  const retryGatewayClassName =
    className.trim() || sectionName.trim()
      ? formatClassLabelForTemplate('{class}', className, sectionName).fullClassLabel
      : '';

  const result = await dispatchSmsViaGateway({
    provider,
    settings,
    senderIdentity,
    recipientE164: phoneCheck.e164,
    recipientIndian10: phoneCheck.indian10,
    messageBody,
    eventType,
    studentName,
    className: retryGatewayClassName,
    attendanceDate: existing.attendanceDate,
    formattedTime,
    dltEntityId: settings.dltEntityId || '',
    dltTemplateId,
    idempotencyKey: existing.idempotencyKey,
  });

  console.info('[SMS] Retried failed SMS notification.', {
    organizationId: params.organizationId,
    notificationId: existing.id,
    provider,
    eventType,
    recipientType,
    recipient: maskParentPhoneNumber(phoneCheck.e164),
    status: result.status,
    messageLength: messageBody.length,
    ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
  });

  const now = new Date();
  const [updatedRow] = await db
    .update(smsNotifications)
    .set({
      recipientPhone: phoneCheck.e164,
      senderIdentity,
      messageBody,
      gatewayProvider: provider,
      dltTemplateId,
      status: result.status,
      providerMessageId: result.providerMessageId,
      providerResponse: result.providerResponse,
      errorMessage: result.errorMessage,
      sentAt: result.status === 'sent' || result.status === 'delivered' ? now : existing.sentAt,
      deliveredAt: result.status === 'delivered' ? now : existing.deliveredAt,
      updatedAt: now,
    })
    .where(eq(smsNotifications.id, existing.id))
    .returning();

  await logActivity({
    organizationId: params.organizationId,
    userId: params.actorUserId,
    userName: params.actorUserName,
    action: `Retried ${
      eventType === 'test' ? 'Test' : eventType === 'check_in' ? 'Check-in' : 'Check-out'
    } SMS`,
    entityType: 'sms_notification',
    entityId: updatedRow.id,
    referenceText: `${studentName} → ${maskParentPhoneNumber(phoneCheck.e164)} (Attempt #${updatedRow.attemptCount})`,
    verificationMethod: provider.toUpperCase(),
    result:
      result.status === 'pending'
        ? 'Queued for Android SIM'
        : result.ok
          ? 'Success'
          : 'Failed',
  });

  return updatedRow;
}

export async function listSmsNotificationsWithStudents(params: {
  organizationId: number;
  eventType?: 'all' | SmsEventType;
  status?: 'all' | SmsDeliveryStatus;
  date?: string;
  search?: string;
}) {
  await expireStaleAndroidSms(params.organizationId);

  const rows = await db
    .select({
      id: smsNotifications.id,
      studentId: smsNotifications.studentId,
      studentName: students.fullName,
      rollNumber: students.rollNumber,
      attendanceRecordId: smsNotifications.attendanceRecordId,
      attendanceDate: smsNotifications.attendanceDate,
      eventType: smsNotifications.eventType,
      recipientType: smsNotifications.recipientType,
      recipientPhone: smsNotifications.recipientPhone,
      senderIdentity: smsNotifications.senderIdentity,
      messageBody: smsNotifications.messageBody,
      gatewayProvider: smsNotifications.gatewayProvider,
      dltTemplateId: smsNotifications.dltTemplateId,
      status: smsNotifications.status,
      providerMessageId: smsNotifications.providerMessageId,
      errorMessage: smsNotifications.errorMessage,
      attemptCount: smsNotifications.attemptCount,
      eventTimestamp: smsNotifications.eventTimestamp,
      sentAt: smsNotifications.sentAt,
      deliveredAt: smsNotifications.deliveredAt,
      createdAt: smsNotifications.createdAt,
    })
    .from(smsNotifications)
    .leftJoin(students, eq(smsNotifications.studentId, students.id))
    .where(eq(smsNotifications.organizationId, params.organizationId))
    .orderBy(desc(smsNotifications.createdAt))
    .limit(250);

  const normalizedRows = rows.map((r) => ({
    ...r,
    studentId: r.studentId || 0,
    attendanceRecordId: r.attendanceRecordId || 0,
    studentName: r.studentName || (r.eventType === 'test' ? 'Admin Gateway Test' : 'Student'),
    rollNumber: r.rollNumber || (r.eventType === 'test' ? 'TEST' : '—'),
    recipientType: (r.recipientType || 'parent') as SmsRecipientType,
  }));

  const summary = {
    total: normalizedRows.length,
    checkInCount: normalizedRows.filter((r) => r.eventType === 'check_in').length,
    checkOutCount: normalizedRows.filter((r) => r.eventType === 'check_out').length,
    sent: normalizedRows.filter((r) => r.status === 'sent').length,
    delivered: normalizedRows.filter((r) => r.status === 'delivered').length,
    failed: normalizedRows.filter((r) => r.status === 'failed').length,
    pending: normalizedRows.filter((r) => r.status === 'pending').length,
    sending: normalizedRows.filter((r) => r.status === 'sending').length,
  };

  let filtered = normalizedRows;
  if (params.eventType && params.eventType !== 'all') {
    filtered = filtered.filter((r) => r.eventType === params.eventType);
  }
  if (params.status && params.status !== 'all') {
    filtered = filtered.filter((r) => r.status === params.status);
  }
  if (params.date) {
    filtered = filtered.filter((r) => r.attendanceDate === params.date);
  }
  if (params.search) {
    const q = params.search.toLowerCase();
    filtered = filtered.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        r.rollNumber.toLowerCase().includes(q) ||
        r.recipientPhone.toLowerCase().includes(q)
    );
  }

  return {
    summary,
    notifications: filtered.map((r) => ({
      ...r,
      recipientPhone: r.recipientPhone ? maskParentPhoneNumber(r.recipientPhone) : '',
    })),
  };
}

// =========================================================================
// Android Personal SIM Gateway Agent (Heartbeat / Atomic Poll / Status Report)
// =========================================================================

export async function generateAndroidGatewayToken(params: {
  organizationId: number;
  actorUserId: number;
  actorUserName: string;
}) {
  const settings = await getOrCreateSmsSettings(params.organizationId);
  const rawToken = `dp_sim_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenHash = sha256(rawToken);

  const [updated] = await db
    .update(smsSettings)
    .set({
      androidGatewayTokenHash: tokenHash,
      androidGatewayLastError: '',
      updatedByUserId: params.actorUserId,
      updatedAt: new Date(),
    })
    .where(eq(smsSettings.id, settings.id))
    .returning();

  await logActivity({
    organizationId: params.organizationId,
    userId: params.actorUserId,
    userName: params.actorUserName,
    action: 'Android SIM gateway key generated',
    entityType: 'sms_settings',
    entityId: updated.id,
    referenceText: 'Rotated organization Android SMS gateway device key',
    result: 'Success',
  });

  return {
    gatewayKey: rawToken,
    settings: serializeSmsSettings(updated),
  };
}

export async function authenticateAndroidGatewayDevice(
  rawToken: string,
  requestedOrgId?: number
): Promise<SmsSettingsRow | null> {
  const token = rawToken.trim();
  if (!token) return null;

  const incomingHash = sha256(token);
  const allSettings = await db.select().from(smsSettings);
  for (const row of allSettings) {
    if (!row.androidGatewayTokenHash) continue;
    const storedBuf = Buffer.from(row.androidGatewayTokenHash);
    const incomingBuf = Buffer.from(incomingHash);
    if (storedBuf.length === incomingBuf.length && crypto.timingSafeEqual(storedBuf, incomingBuf)) {
      return row;
    }
  }

  const envToken = process.env.ANDROID_SMS_GATEWAY_TOKEN?.trim();
  if (envToken) {
    const a = Buffer.from(token);
    const b = Buffer.from(envToken);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      const targetOrgId = requestedOrgId && requestedOrgId > 0 ? requestedOrgId : 1;
      return getOrCreateSmsSettings(targetOrgId);
    }
  }

  return null;
}

export async function recordAndroidGatewayHeartbeat(params: {
  settings: SmsSettingsRow;
  deviceName?: string;
  battery?: number | null;
  lastError?: string;
}) {
  const now = new Date();
  const [updated] = await db
    .update(smsSettings)
    .set({
      androidGatewayLastSeenAt: now,
      ...(params.deviceName ? { androidGatewayDeviceName: sanitizeText(params.deviceName, 80) } : {}),
      ...(typeof params.battery === 'number' && params.battery >= 0 && params.battery <= 100
        ? { androidGatewayBattery: Math.round(params.battery) }
        : {}),
      androidGatewayLastError: params.lastError ? sanitizeText(params.lastError, 300) : '',
      updatedAt: now,
    })
    .where(eq(smsSettings.id, params.settings.id))
    .returning();

  return serializeSmsSettings(updated);
}

export async function pollPendingAndroidSms(params: {
  settings: SmsSettingsRow;
  deviceName?: string;
  battery?: number | null;
  limit?: number;
}) {
  await expireStaleAndroidSms(params.settings.organizationId);
  await recordAndroidGatewayHeartbeat({
    settings: params.settings,
    deviceName: params.deviceName,
    battery: params.battery,
  });

  const maxBatch = Math.min(Math.max(params.limit || 10, 1), 25);
  const candidates = await db
    .select({ id: smsNotifications.id })
    .from(smsNotifications)
    .where(
      and(
        eq(smsNotifications.organizationId, params.settings.organizationId),
        eq(smsNotifications.gatewayProvider, 'android_sim'),
        eq(smsNotifications.status, 'pending')
      )
    )
    .orderBy(asc(smsNotifications.createdAt))
    .limit(maxBatch);

  if (candidates.length === 0) {
    return [];
  }

  const now = new Date();
  let repairedCount = 0;
  const senderIdentity = resolveSenderIdentity(params.settings, 'android_sim');
  const claimedRows: Array<{
    id: number;
    to: string;
    phone: string;
    message: string;
    text: string;
    body: string;
    messageBody: string;
    content: string;
    eventType: string;
    recipientType: string;
    attendanceDate: string;
    idempotencyKey: string;
  }> = [];

  for (const c of candidates) {
    const claimed = await db
      .update(smsNotifications)
      .set({
        status: 'sending',
        claimedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(smsNotifications.id, c.id),
          eq(smsNotifications.organizationId, params.settings.organizationId),
          eq(smsNotifications.status, 'pending')
        )
      )
      .returning();

    if (claimed.length > 0) {
      const row = claimed[0];
      let safeMessage = (row.messageBody || '').trim();

      if (!safeMessage || isRawSmsEventIdentifier(safeMessage)) {
        const rowEventType = row.eventType as SmsEventType;
        if (rowEventType === 'check_in' || rowEventType === 'check_out') {
          let studentName = 'Student';
          let className = '';
          let sectionName = '';
          let rollNumber = '';

          if (row.studentId) {
            const [stu] = await db
              .select({
                fullName: students.fullName,
                rollNumber: students.rollNumber,
                className: classes.name,
                sectionName: divisions.name,
              })
              .from(students)
              .leftJoin(classes, eq(students.classId, classes.id))
              .leftJoin(divisions, eq(students.divisionId, divisions.id))
              .where(
                and(
                  eq(students.id, row.studentId),
                  eq(students.organizationId, params.settings.organizationId)
                )
              )
              .limit(1);
            if (stu) {
              studentName = stu.fullName;
              className = stu.className || '';
              sectionName = stu.sectionName || '';
              rollNumber = stu.rollNumber || '';
            }
          }

          safeMessage = buildRenderedAttendanceSms({
            settings: params.settings,
            eventType: rowEventType,
            recipientType: (row.recipientType === 'admin' ? 'admin' : 'parent'),
            studentName,
            className,
            sectionName,
            rollNumber,
            attendanceDate: row.attendanceDate,
            eventTimestamp: row.eventTimestamp,
            senderIdentity: row.senderIdentity || senderIdentity,
            source: 'android_poll_repair',
          }).messageBody;
        } else {
          const { formattedDate, formattedTime } = formatSmsDateTime(
            row.eventTimestamp,
            row.attendanceDate,
            params.settings.countryCode || '+91'
          );
          const brandName = getPublicBrandingSync(params.settings.organizationId).websiteName;
          safeMessage = `${brandName} SMS Test: Personal SIM Gateway check at ${formattedTime} on ${formattedDate}.`;
        }

        await db
          .update(smsNotifications)
          .set({
            messageBody: safeMessage,
            updatedAt: now,
          })
          .where(eq(smsNotifications.id, row.id));

        repairedCount += 1;
        console.warn(
          '[SMS] Repaired queued raw/empty SMS body before Android gateway poll delivery.',
          {
            organizationId: params.settings.organizationId,
            notificationId: row.id,
            eventType: row.eventType,
            recipient: maskParentPhoneNumber(row.recipientPhone),
            repairedLength: safeMessage.length,
          }
        );
      }

      claimedRows.push({
        id: row.id,
        to: row.recipientPhone,
        phone: row.recipientPhone,
        message: safeMessage,
        text: safeMessage,
        body: safeMessage,
        messageBody: safeMessage,
        content: safeMessage,
        eventType: row.eventType,
        recipientType: row.recipientType,
        attendanceDate: row.attendanceDate,
        idempotencyKey: row.idempotencyKey,
      });
    }
  }

  console.info('[SMS] Android gateway claimed queued SMS messages.', {
    organizationId: params.settings.organizationId,
    count: claimedRows.length,
    repairedCount,
  });

  return claimedRows;
}

export async function reportAndroidSmsOutcome(params: {
  settings: SmsSettingsRow;
  notificationId: number;
  status: 'sent' | 'delivered' | 'failed';
  providerMessageId?: string;
  errorMessage?: string;
  deviceName?: string;
}) {
  const cleanErr = sanitizeText(params.errorMessage, 300);
  await recordAndroidGatewayHeartbeat({
    settings: params.settings,
    deviceName: params.deviceName,
    lastError: params.status === 'failed' ? cleanErr : '',
  });

  const [existing] = await db
    .select()
    .from(smsNotifications)
    .where(
      and(
        eq(smsNotifications.id, params.notificationId),
        eq(smsNotifications.organizationId, params.settings.organizationId),
        eq(smsNotifications.gatewayProvider, 'android_sim')
      )
    )
    .limit(1);

  if (!existing) {
    throw new ValidationError('SMS notification not found for this gateway organization', 404);
  }

  const allowedCurrentStatuses =
    params.status === 'delivered'
      ? ['pending', 'sending', 'sent']
      : ['pending', 'sending'];

  const now = new Date();
  const updated = await db
    .update(smsNotifications)
    .set({
      status: params.status,
      providerMessageId: sanitizeText(params.providerMessageId, 160) || existing.providerMessageId,
      errorMessage: params.status === 'failed' ? cleanErr || 'Android SIM send failed' : '',
      providerResponse:
        params.status === 'failed'
          ? cleanErr || 'Failed on Android SIM device'
          : `Confirmed ${params.status} by Android SIM gateway`,
      sentAt:
        params.status === 'sent' || params.status === 'delivered'
          ? existing.sentAt || now
          : existing.sentAt,
      deliveredAt: params.status === 'delivered' ? now : existing.deliveredAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(smsNotifications.id, existing.id),
        inArray(smsNotifications.status, allowedCurrentStatuses)
      )
    )
    .returning();

  if (updated.length === 0) {
    return existing;
  }

  const row = updated[0];
  await logActivity({
    organizationId: params.settings.organizationId,
    userId: null,
    userName: params.deviceName || 'Android SIM Gateway',
    action: `Android SIM SMS ${params.status}`,
    entityType: 'sms_notification',
    entityId: row.id,
    referenceText: `${maskParentPhoneNumber(row.recipientPhone)} (${row.eventType})`,
    verificationMethod: 'ANDROID_SIM',
    result: params.status === 'failed' ? 'Failed' : 'Success',
  });

  if (params.status === 'failed') {
    await createNotification({
      organizationId: params.settings.organizationId,
      userId: null,
      type: 'sms_failed',
      title: 'Android SIM SMS Delivery Failed',
      message: `Android gateway reported failure for ${maskParentPhoneNumber(row.recipientPhone)}: ${row.errorMessage}`,
    });
  }

  return row;
}
