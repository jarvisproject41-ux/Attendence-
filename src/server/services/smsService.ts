import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activityLogs,
  smsNotifications,
  smsSettings,
  students,
} from '../../db/schema.ts';
import { createNotification, logActivity } from '../helpers.ts';
import { sanitizeText, ValidationError } from '../security/validation.ts';

export type SmsGatewayProvider = 'msg91' | 'fast2sms' | 'twilio' | 'custom_dlt_webhook';
export type SmsNotificationProvider = SmsGatewayProvider | 'demo_airtel';
export type SmsEventType = 'check_in' | 'check_out';
export type SmsDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'failed' | 'demo_only';

export const DEFAULT_DEMO_AIRTEL_NUMBER = '+919810000000';
export const DEFAULT_CHECK_IN_TEMPLATE =
  'Dear Parent, {{studentName}} checked in at school on {{date}} at {{time}}. - {{senderId}}';
export const DEFAULT_CHECK_OUT_TEMPLATE =
  'Dear Parent, {{studentName}} checked out from school on {{date}} at {{time}}. - {{senderId}}';

export interface SmsProviderEnvStatus {
  msg91: boolean;
  fast2sms: boolean;
  twilio: boolean;
  custom_dlt_webhook: boolean;
}

export function getSmsProviderEnvStatus(): SmsProviderEnvStatus {
  return {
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

export function normalizeParentPhoneNumber(
  rawPhone: string | null | undefined,
  defaultCountryCode = '+91'
): { valid: boolean; e164: string; indian10: string; reason?: string } {
  const cleaned = String(rawPhone || '').replace(/[\s\-().]/g, '');
  if (!cleaned) {
    return {
      valid: false,
      e164: '',
      indian10: '',
      reason: 'Registered parent/guardian mobile number is missing.',
    };
  }

  // Indian 10-digit mobile number starting with 6-9
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    const cc = defaultCountryCode.startsWith('+') ? defaultCountryCode : `+${defaultCountryCode}`;
    return {
      valid: true,
      e164: `${cc}${cleaned}`,
      indian10: cleaned,
    };
  }

  // Leading 0 + 10-digit Indian mobile number
  if (/^0[6-9]\d{9}$/.test(cleaned)) {
    const ten = cleaned.slice(1);
    const cc = defaultCountryCode.startsWith('+') ? defaultCountryCode : `+${defaultCountryCode}`;
    return {
      valid: true,
      e164: `${cc}${ten}`,
      indian10: ten,
    };
  }

  // 91 + 10-digit Indian mobile without +
  if (/^91[6-9]\d{9}$/.test(cleaned)) {
    return {
      valid: true,
      e164: `+${cleaned}`,
      indian10: cleaned.slice(2),
    };
  }

  // +91 + 10-digit Indian mobile
  if (/^\+91[6-9]\d{9}$/.test(cleaned)) {
    return {
      valid: true,
      e164: cleaned,
      indian10: cleaned.slice(3),
    };
  }

  // Generic E.164 international mobile number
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
    reason: 'Registered parent/guardian mobile number is not in a valid mobile format.',
  };
}

export function validateSenderIdentity(
  rawSender: unknown,
  provider: SmsGatewayProvider
): string {
  const cleaned = sanitizeText(rawSender, 20);
  if (!cleaned) {
    throw new ValidationError('Approved SMS Sender ID or sender number is required');
  }

  // Allow E.164 phone number (e.g., +919800000000 or +14155550123)
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }

  // TRAI DLT Header (3 to 11 uppercase alphanumeric, standard in India is 6 chars)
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

export function validateDemoAirtelNumber(
  rawValue: unknown,
  defaultCountryCode = '+91'
): string {
  const cleaned = sanitizeText(rawValue, 25);
  if (!cleaned) {
    throw new ValidationError('Demo Airtel sender number is required');
  }
  const normalized = normalizeParentPhoneNumber(cleaned, defaultCountryCode);
  if (!normalized.valid) {
    throw new ValidationError(
      'Demo Airtel sender number must be a valid 10-digit Indian mobile or E.164 number (e.g. +919810000000).'
    );
  }
  return normalized.e164;
}

export function validateDltId(value: unknown, fieldName: string, required = false): string {
  const cleaned = sanitizeText(value, 40);
  if (!cleaned) {
    if (required) throw new ValidationError(`${fieldName} is required`);
    return '';
  }
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(cleaned)) {
    throw new ValidationError(`${fieldName} must be 6–40 alphanumeric characters`);
  }
  return cleaned;
}

export function validateSmsTemplate(value: unknown, fieldName: string): string {
  const cleaned = sanitizeText(value, 480);
  if (!cleaned) {
    throw new ValidationError(`${fieldName} cannot be empty`);
  }
  if (
    !cleaned.includes('{{studentName}}') ||
    !cleaned.includes('{{date}}') ||
    !cleaned.includes('{{time}}')
  ) {
    throw new ValidationError(
      `${fieldName} must include {{studentName}}, {{date}}, and {{time}} placeholders`
    );
  }
  return cleaned;
}

export function formatSmsDateTime(
  timestamp: Date,
  attendanceDate: string,
  countryCode = '+91'
): { formattedDate: string; formattedTime: string } {
  const timeZone = countryCode === '+91' ? 'Asia/Kolkata' : undefined;
  const formattedTime = timestamp.toLocaleTimeString('en-IN', {
    ...(timeZone ? { timeZone } : {}),
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  return {
    formattedDate: attendanceDate,
    formattedTime,
  };
}

export function renderSmsMessage(params: {
  template: string;
  studentName: string;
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
  return params.template
    .replaceAll('{{studentName}}', params.studentName)
    .replaceAll('{{rollNumber}}', params.rollNumber)
    .replaceAll('{{date}}', formattedDate)
    .replaceAll('{{time}}', formattedTime)
    .replaceAll('{{senderId}}', params.senderId)
    .trim();
}

export async function getOrCreateSmsSettings(organizationId: number) {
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
      demoMode: false,
      demoSenderNumber: DEFAULT_DEMO_AIRTEL_NUMBER,
      gatewayProvider: 'msg91',
      senderId: 'DTPILT',
      countryCode: '+91',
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

interface GatewayDispatchResult {
  ok: boolean;
  status: SmsDeliveryStatus;
  providerMessageId: string;
  providerResponse: string;
  errorMessage: string;
}

async function dispatchSmsViaGateway(params: {
  provider: SmsGatewayProvider;
  senderIdentity: string;
  recipientE164: string;
  recipientIndian10: string;
  messageBody: string;
  eventType: SmsEventType;
  studentName: string;
  attendanceDate: string;
  formattedTime: string;
  dltEntityId: string;
  dltTemplateId: string;
  idempotencyKey: string;
}): Promise<GatewayDispatchResult> {
  const {
    provider,
    senderIdentity,
    recipientE164,
    recipientIndian10,
    messageBody,
    eventType,
    studentName,
    attendanceDate,
    formattedTime,
    dltEntityId,
    dltTemplateId,
    idempotencyKey,
  } = params;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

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
              studentName,
              date: attendanceDate,
              time: formattedTime,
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
          variables_values: `${studentName}|${attendanceDate}|${formattedTime}`,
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

    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return {
        ok: false,
        status: 'failed',
        providerMessageId: '',
        providerResponse: '',
        errorMessage: 'SMS_GATEWAY_URL must use http or https protocol.',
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
        eventType,
        from: senderIdentity,
        to: recipientE164,
        message: messageBody,
        studentName,
        attendanceDate,
        eventTime: formattedTime,
        dltEntityId,
        dltTemplateId,
        idempotencyKey,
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
  eventType: SmsEventType;
  eventTimestamp: Date;
  actorUserId: number | null;
  actorUserName: string;
}

export async function triggerAttendanceParentSms(input: TriggerAttendanceSmsInput): Promise<{
  triggered: boolean;
  duplicatePrevented?: boolean;
  disabled?: boolean;
  notification?: typeof smsNotifications.$inferSelect;
}> {
  const settings = await getOrCreateSmsSettings(input.organizationId);
  if (!settings.enabled) {
    return { triggered: false, disabled: true };
  }

  // Strictly fetch the student's registered parent/guardian mobile number (NEVER students.phone)
  const [stu] = await db
    .select({
      id: students.id,
      fullName: students.fullName,
      rollNumber: students.rollNumber,
      guardianName: students.guardianName,
      guardianContact: students.guardianContact,
    })
    .from(students)
    .where(
      and(eq(students.id, input.studentId), eq(students.organizationId, input.organizationId))
    )
    .limit(1);

  if (!stu) {
    return { triggered: false };
  }

  const isDemoMode = Boolean(settings.demoMode);
  const provider = (settings.gatewayProvider || 'msg91') as SmsGatewayProvider;
  const senderIdentity = isDemoMode
    ? settings.demoSenderNumber || DEFAULT_DEMO_AIRTEL_NUMBER
    : provider === 'twilio' && process.env.TWILIO_FROM_NUMBER?.trim()
      ? process.env.TWILIO_FROM_NUMBER.trim()
      : settings.senderId;

  const notificationProvider: SmsNotificationProvider = isDemoMode ? 'demo_airtel' : provider;

  const template =
    input.eventType === 'check_in'
      ? settings.checkInMessageTemplate || DEFAULT_CHECK_IN_TEMPLATE
      : settings.checkOutMessageTemplate || DEFAULT_CHECK_OUT_TEMPLATE;

  const dltTemplateId = isDemoMode
    ? ''
    : input.eventType === 'check_in'
      ? settings.dltCheckInTemplateId || ''
      : settings.dltCheckOutTemplateId || '';

  const messageBody = renderSmsMessage({
    template,
    studentName: stu.fullName,
    rollNumber: stu.rollNumber,
    attendanceDate: input.attendanceDate,
    eventTimestamp: input.eventTimestamp,
    senderId: senderIdentity,
    countryCode: settings.countryCode || '+91',
  });

  const phoneCheck = normalizeParentPhoneNumber(
    stu.guardianContact,
    settings.countryCode || '+91'
  );

  const idempotencyKey = `${input.organizationId}:${stu.id}:${input.attendanceDate}:${input.eventType}`;

  // Atomic idempotency claim: guarantees strictly 1 SMS per check-in & 1 SMS per check-out per student per date
  const insertedRows = await db
    .insert(smsNotifications)
    .values({
      organizationId: input.organizationId,
      studentId: stu.id,
      attendanceRecordId: input.attendanceRecordId,
      attendanceDate: input.attendanceDate,
      eventType: input.eventType,
      idempotencyKey,
      recipientPhone: phoneCheck.valid ? phoneCheck.e164 : sanitizeText(stu.guardianContact, 40),
      senderIdentity,
      messageBody,
      gatewayProvider: notificationProvider,
      dltTemplateId,
      status: 'pending',
      attemptCount: 1,
      eventTimestamp: input.eventTimestamp,
    })
    .onConflictDoNothing()
    .returning();

  if (insertedRows.length === 0) {
    return { triggered: false, duplicatePrevented: true };
  }

  const pendingRow = insertedRows[0];

  if (!phoneCheck.valid) {
    const [failedRow] = await db
      .update(smsNotifications)
      .set({
        status: 'failed',
        errorMessage: `${phoneCheck.reason} Parent notifications never fall back to the student's login phone.`,
        updatedAt: new Date(),
      })
      .where(eq(smsNotifications.id, pendingRow.id))
      .returning();

    await logActivity({
      organizationId: input.organizationId,
      userId: input.actorUserId,
      userName: input.actorUserName,
      action: input.eventType === 'check_in' ? 'Check-in SMS failed' : 'Check-out SMS failed',
      entityType: 'sms_notification',
      entityId: failedRow.id,
      referenceText: `${stu.fullName} · Missing/invalid parent mobile`,
      verificationMethod: isDemoMode ? 'DEMO AIRTEL' : provider.toUpperCase(),
      result: 'Failed',
    });

    return { triggered: true, notification: failedRow };
  }

  if (isDemoMode) {
    const now = new Date();
    const demoRefId = `DEMO-${pendingRow.id}-${now.getTime().toString(36).toUpperCase()}`;
    const [demoRow] = await db
      .update(smsNotifications)
      .set({
        status: 'demo_only',
        providerMessageId: demoRefId,
        providerResponse: 'DEMO ONLY — Simulated locally via Demo Airtel number (not sent to carrier)',
        errorMessage: '',
        sentAt: null,
        deliveredAt: null,
        updatedAt: now,
      })
      .where(eq(smsNotifications.id, pendingRow.id))
      .returning();

    await logActivity({
      organizationId: input.organizationId,
      userId: input.actorUserId,
      userName: input.actorUserName,
      action:
        input.eventType === 'check_in'
          ? 'Check-in SMS simulated (DEMO ONLY)'
          : 'Check-out SMS simulated (DEMO ONLY)',
      entityType: 'sms_notification',
      entityId: demoRow.id,
      referenceText: `${stu.fullName} → ${phoneCheck.e164} (Demo Airtel ${senderIdentity})`,
      verificationMethod: 'DEMO AIRTEL',
      result: 'DEMO ONLY',
    });

    return { triggered: true, notification: demoRow };
  }

  const { formattedTime } = formatSmsDateTime(
    input.eventTimestamp,
    input.attendanceDate,
    settings.countryCode || '+91'
  );

  const result = await dispatchSmsViaGateway({
    provider,
    senderIdentity,
    recipientE164: phoneCheck.e164,
    recipientIndian10: phoneCheck.indian10,
    messageBody,
    eventType: input.eventType,
    studentName: stu.fullName,
    attendanceDate: input.attendanceDate,
    formattedTime,
    dltEntityId: settings.dltEntityId || '',
    dltTemplateId,
    idempotencyKey,
  });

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

  await logActivity({
    organizationId: input.organizationId,
    userId: input.actorUserId,
    userName: input.actorUserName,
    action:
      input.eventType === 'check_in'
        ? result.ok
          ? 'Check-in SMS sent'
          : 'Check-in SMS failed'
        : result.ok
          ? 'Check-out SMS sent'
          : 'Check-out SMS failed',
    entityType: 'sms_notification',
    entityId: finalRow.id,
    referenceText: `${stu.fullName} → ${phoneCheck.e164} (From ${senderIdentity})`,
    verificationMethod: provider.toUpperCase(),
    result: result.ok ? 'Success' : 'Failed',
  });

  if (!result.ok) {
    await createNotification({
      organizationId: input.organizationId,
      userId: null,
      type: 'sms_failed',
      title: `Parent ${input.eventType === 'check_in' ? 'Check-in' : 'Check-out'} SMS Failed`,
      message: `Could not send SMS for ${stu.fullName} (${phoneCheck.e164}): ${result.errorMessage}`,
    });
  }

  return { triggered: true, notification: finalRow };
}

export async function retryFailedSmsNotification(params: {
  organizationId: number;
  notificationId: number;
  actorUserId: number;
  actorUserName: string;
}) {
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

  // Atomic transition from 'failed' -> 'pending' to prevent concurrent duplicate retries
  const claimed = await db
    .update(smsNotifications)
    .set({
      status: 'pending',
      attemptCount: existing.attemptCount + 1,
      errorMessage: '',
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
  const [stu] = await db
    .select({
      id: students.id,
      fullName: students.fullName,
      rollNumber: students.rollNumber,
      guardianContact: students.guardianContact,
    })
    .from(students)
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

  const isDemoMode = Boolean(settings.demoMode);
  const fallbackProvider =
    existing.gatewayProvider && existing.gatewayProvider !== 'demo_airtel'
      ? existing.gatewayProvider
      : 'msg91';
  const provider = (settings.gatewayProvider || fallbackProvider) as SmsGatewayProvider;
  const senderIdentity = isDemoMode
    ? settings.demoSenderNumber || DEFAULT_DEMO_AIRTEL_NUMBER
    : provider === 'twilio' && process.env.TWILIO_FROM_NUMBER?.trim()
      ? process.env.TWILIO_FROM_NUMBER.trim()
      : settings.senderId;
  const notificationProvider: SmsNotificationProvider = isDemoMode ? 'demo_airtel' : provider;

  const eventType = existing.eventType as SmsEventType;
  const template =
    eventType === 'check_in'
      ? settings.checkInMessageTemplate || DEFAULT_CHECK_IN_TEMPLATE
      : settings.checkOutMessageTemplate || DEFAULT_CHECK_OUT_TEMPLATE;
  const dltTemplateId = isDemoMode
    ? ''
    : eventType === 'check_in'
      ? settings.dltCheckInTemplateId || ''
      : settings.dltCheckOutTemplateId || '';

  const messageBody = renderSmsMessage({
    template,
    studentName: stu.fullName,
    rollNumber: stu.rollNumber,
    attendanceDate: existing.attendanceDate,
    eventTimestamp: existing.eventTimestamp,
    senderId: senderIdentity,
    countryCode: settings.countryCode || '+91',
  });

  const phoneCheck = normalizeParentPhoneNumber(
    stu.guardianContact,
    settings.countryCode || '+91'
  );

  if (!phoneCheck.valid) {
    const [failedRow] = await db
      .update(smsNotifications)
      .set({
        recipientPhone: sanitizeText(stu.guardianContact, 40),
        senderIdentity,
        messageBody,
        gatewayProvider: notificationProvider,
        dltTemplateId,
        status: 'failed',
        errorMessage: `${phoneCheck.reason} Parent notifications never fall back to the student's login phone.`,
        updatedAt: new Date(),
      })
      .where(eq(smsNotifications.id, existing.id))
      .returning();
    return failedRow;
  }

  if (isDemoMode) {
    const now = new Date();
    const demoRefId = `DEMO-${existing.id}-${now.getTime().toString(36).toUpperCase()}`;
    const [demoRow] = await db
      .update(smsNotifications)
      .set({
        recipientPhone: phoneCheck.e164,
        senderIdentity,
        messageBody,
        gatewayProvider: 'demo_airtel',
        dltTemplateId: '',
        status: 'demo_only',
        providerMessageId: demoRefId,
        providerResponse: 'DEMO ONLY — Simulated locally via Demo Airtel number (not sent to carrier)',
        errorMessage: '',
        sentAt: null,
        deliveredAt: null,
        updatedAt: now,
      })
      .where(eq(smsNotifications.id, existing.id))
      .returning();

    await logActivity({
      organizationId: params.organizationId,
      userId: params.actorUserId,
      userName: params.actorUserName,
      action: `Simulated ${eventType === 'check_in' ? 'Check-in' : 'Check-out'} SMS (DEMO ONLY)`,
      entityType: 'sms_notification',
      entityId: demoRow.id,
      referenceText: `${stu.fullName} → ${phoneCheck.e164} (Demo Airtel ${senderIdentity})`,
      verificationMethod: 'DEMO AIRTEL',
      result: 'DEMO ONLY',
    });

    return demoRow;
  }

  const { formattedTime } = formatSmsDateTime(
    existing.eventTimestamp,
    existing.attendanceDate,
    settings.countryCode || '+91'
  );

  const result = await dispatchSmsViaGateway({
    provider,
    senderIdentity,
    recipientE164: phoneCheck.e164,
    recipientIndian10: phoneCheck.indian10,
    messageBody,
    eventType,
    studentName: stu.fullName,
    attendanceDate: existing.attendanceDate,
    formattedTime,
    dltEntityId: settings.dltEntityId || '',
    dltTemplateId,
    idempotencyKey: existing.idempotencyKey,
  });

  const now = new Date();
  const [updatedRow] = await db
    .update(smsNotifications)
    .set({
      recipientPhone: phoneCheck.e164,
      senderIdentity,
      messageBody,
      gatewayProvider: notificationProvider,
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
    action: `Retried ${eventType === 'check_in' ? 'Check-in' : 'Check-out'} SMS`,
    entityType: 'sms_notification',
    entityId: updatedRow.id,
    referenceText: `${stu.fullName} → ${phoneCheck.e164} (Attempt #${updatedRow.attemptCount})`,
    verificationMethod: provider.toUpperCase(),
    result: result.ok ? 'Success' : 'Failed',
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
  const rows = await db
    .select({
      id: smsNotifications.id,
      studentId: smsNotifications.studentId,
      studentName: students.fullName,
      rollNumber: students.rollNumber,
      attendanceRecordId: smsNotifications.attendanceRecordId,
      attendanceDate: smsNotifications.attendanceDate,
      eventType: smsNotifications.eventType,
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
    .innerJoin(students, eq(smsNotifications.studentId, students.id))
    .where(eq(smsNotifications.organizationId, params.organizationId))
    .orderBy(desc(smsNotifications.createdAt))
    .limit(250);

  const summary = {
    total: rows.length,
    checkInCount: rows.filter((r) => r.eventType === 'check_in').length,
    checkOutCount: rows.filter((r) => r.eventType === 'check_out').length,
    sent: rows.filter((r) => r.status === 'sent').length,
    delivered: rows.filter((r) => r.status === 'delivered').length,
    demoOnly: rows.filter((r) => r.status === 'demo_only').length,
    failed: rows.filter((r) => r.status === 'failed').length,
    pending: rows.filter((r) => r.status === 'pending').length,
  };

  let filtered = rows;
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

  return { summary, notifications: filtered };
}
