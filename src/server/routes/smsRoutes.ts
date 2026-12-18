import crypto from 'node:crypto';
import type { Request } from 'express';
import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { smsNotifications, smsSettings } from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../auth.ts';
import { logActivity } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseEnum,
  parseIsoDate,
  parseOptionalPositiveInt,
  parsePositiveInt,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';
import {
  type AndroidGatewayConnectionMode,
  authenticateAndroidGatewayDevice,
  generateAndroidGatewayToken,
  getOrCreateSmsSettings,
  getSmsProviderEnvStatus,
  listSmsNotificationsWithStudents,
  maskParentPhoneNumber,
  normalizeParentPhoneNumber,
  pollPendingAndroidSms,
  recordAndroidGatewayHeartbeat,
  reportAndroidSmsOutcome,
  resolveSafeSmsTemplate,
  retryFailedSmsNotification,
  sendAdminTestSms,
  serializeSmsSettings,
  type SmsGatewayProvider,
  validateAndroidGatewayEndpointUrl,
  validateDltId,
  validateSenderIdentity,
  validateSmsTemplate,
} from '../services/smsService.ts';

const router = Router();

function extractGatewayToken(req: Request): string {
  const headerToken = sanitizeText(req.headers['x-gateway-token'], 200);
  if (headerToken) return headerToken;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

// =========================================================================
// External Gateway Callbacks & Android Personal SIM Device Agent Endpoints
// =========================================================================

router.post('/android-gateway/heartbeat', sensitiveMutationLimiter, async (req, res) => {
  try {
    const token = extractGatewayToken(req);
    const requestedOrgId = parseOptionalPositiveInt(
      req.headers['x-organization-id'] || req.body?.organizationId,
      'organizationId'
    );
    const settings = await authenticateAndroidGatewayDevice(token, requestedOrgId || undefined);
    if (!settings) {
      return res.status(401).json({ error: 'Invalid or missing Android SMS Gateway key' });
    }

    const deviceName = sanitizeText(req.body?.deviceName, 80);
    const rawBattery = req.body?.battery;
    const battery =
      rawBattery !== undefined && rawBattery !== null && Number.isFinite(Number(rawBattery))
        ? Number(rawBattery)
        : null;
    const lastError = sanitizeText(req.body?.errorMessage, 300);

    const updated = await recordAndroidGatewayHeartbeat({
      settings,
      deviceName,
      battery,
      lastError,
    });

    res.json({
      ok: true,
      organizationId: updated.organizationId,
      status: updated.androidGatewayStatus,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Android gateway heartbeat error:', err);
    res.status(500).json({ error: 'Failed to process gateway heartbeat' });
  }
});

router.post('/android-gateway/poll', sensitiveMutationLimiter, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const token = extractGatewayToken(req);
    const requestedOrgId = parseOptionalPositiveInt(
      req.headers['x-organization-id'] || req.body?.organizationId,
      'organizationId'
    );
    const settings = await authenticateAndroidGatewayDevice(token, requestedOrgId || undefined);
    if (!settings) {
      return res.status(401).json({ error: 'Invalid or missing Android SMS Gateway key' });
    }

    const deviceName = sanitizeText(req.body?.deviceName, 80);
    const rawBattery = req.body?.battery;
    const battery =
      rawBattery !== undefined && rawBattery !== null && Number.isFinite(Number(rawBattery))
        ? Number(rawBattery)
        : null;
    const limit =
      req.body?.limit !== undefined ? parsePositiveInt(req.body.limit, 'limit') : 10;

    const messages = await pollPendingAndroidSms({
      settings,
      deviceName,
      battery,
      limit,
    });

    res.json({
      ok: true,
      organizationId: settings.organizationId,
      messages,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Android gateway poll error:', err);
    res.status(500).json({ error: 'Failed to poll pending SMS queue' });
  }
});

router.post('/android-gateway/report', sensitiveMutationLimiter, async (req, res) => {
  try {
    const token = extractGatewayToken(req);
    const requestedOrgId = parseOptionalPositiveInt(
      req.headers['x-organization-id'] || req.body?.organizationId,
      'organizationId'
    );
    const settings = await authenticateAndroidGatewayDevice(token, requestedOrgId || undefined);
    if (!settings) {
      return res.status(401).json({ error: 'Invalid or missing Android SMS Gateway key' });
    }

    const { id, notificationId, status, providerMessageId, errorMessage, deviceName } =
      req.body || {};
    const parsedId = parsePositiveInt(id ?? notificationId, 'notificationId');
    const validStatus = parseEnum(
      String(status || '').toLowerCase(),
      ['sent', 'delivered', 'failed'] as const,
      'SMS delivery status'
    );

    const updated = await reportAndroidSmsOutcome({
      settings,
      notificationId: parsedId,
      status: validStatus,
      providerMessageId: sanitizeText(providerMessageId, 160),
      errorMessage: sanitizeText(errorMessage, 300),
      deviceName: sanitizeText(deviceName, 80),
    });

    res.json({
      ok: true,
      id: updated.id,
      status: updated.status,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Android gateway report error:', err);
    res.status(500).json({ error: 'Failed to record Android SIM delivery status' });
  }
});

// Delivery receipt webhook for commercial gateway callbacks (secured via SMS_WEBHOOK_SECRET)
router.post('/webhook/delivery', sensitiveMutationLimiter, async (req, res) => {
  try {
    const expectedSecret = process.env.SMS_WEBHOOK_SECRET?.trim();
    if (!expectedSecret) {
      return res.status(503).json({
        error: 'Delivery webhook secret is not configured in backend environment variables.',
      });
    }

    const headerSecret =
      String(req.headers['x-sms-webhook-secret'] || '').trim() ||
      (typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '');

    const bufA = Buffer.from(headerSecret);
    const bufB = Buffer.from(expectedSecret);
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    const { providerMessageId, status, errorMessage } = req.body || {};
    const cleanMsgId = sanitizeText(providerMessageId, 160);
    if (!cleanMsgId) {
      return res.status(400).json({ error: 'providerMessageId is required' });
    }

    const validStatus = parseEnum(
      String(status || '').toLowerCase(),
      ['pending', 'sending', 'sent', 'delivered', 'failed'] as const,
      'delivery status'
    );
    const cleanErr = sanitizeText(errorMessage, 300);

    const [existing] = await db
      .select()
      .from(smsNotifications)
      .where(eq(smsNotifications.providerMessageId, cleanMsgId))
      .limit(1);

    if (!existing) {
      return res.status(404).json({ error: 'SMS notification not found for providerMessageId' });
    }

    const now = new Date();
    const [updated] = await db
      .update(smsNotifications)
      .set({
        status: validStatus,
        ...(validStatus === 'delivered' ? { deliveredAt: now } : {}),
        ...(validStatus === 'failed' && cleanErr ? { errorMessage: cleanErr } : {}),
        updatedAt: now,
      })
      .where(eq(smsNotifications.id, existing.id))
      .returning();

    res.json({ ok: true, id: updated.id, status: updated.status });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('SMS delivery webhook error:', err);
    res.status(500).json({ error: 'Failed to process delivery status update' });
  }
});

// =========================================================================
// Admin-Only SMS Configuration, Key Generation, History & Retries
// =========================================================================
router.use(requireAuth, requireRole('admin'));

router.get('/settings', async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const rawSettings = await getOrCreateSmsSettings(authUser.organizationId);
    const providerCredentialsConfigured = getSmsProviderEnvStatus();

    res.json({
      settings: serializeSmsSettings(rawSettings),
      providerCredentialsConfigured,
    });
  } catch (err) {
    console.error('Get SMS settings error:', err);
    res.status(500).json({ error: 'Failed to load SMS configuration' });
  }
});

router.put('/settings', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const current = await getOrCreateSmsSettings(authUser.organizationId);
    const body = req.body || {};

    const nextEnabled =
      body.enabled !== undefined ? Boolean(body.enabled) : current.enabled;

    const nextCountryCode =
      body.countryCode !== undefined
        ? (() => {
            const cc = sanitizeText(body.countryCode, 6);
            if (!/^\+[1-9]\d{0,3}$/.test(cc)) {
              throw new ValidationError('Country code must be in +XX format (e.g., +91)');
            }
            return cc;
          })()
        : current.countryCode || '+91';

    const nextProvider = (
      body.gatewayProvider !== undefined
        ? parseEnum(
            body.gatewayProvider,
            ['android_sim', 'msg91', 'fast2sms', 'twilio', 'custom_dlt_webhook'] as const,
            'gatewayProvider'
          )
        : current.gatewayProvider || 'android_sim'
    ) as SmsGatewayProvider;

    const nextAdminMobile =
      body.adminMobileNumber !== undefined
        ? (() => {
            const trimmed = sanitizeText(body.adminMobileNumber, 25);
            if (!trimmed) return '';
            const check = normalizeParentPhoneNumber(
              trimmed,
              nextCountryCode,
              'Admin mobile number'
            );
            if (!check.valid) {
              throw new ValidationError(
                'Admin Mobile Number must be a valid 10-digit Indian mobile number or +XX E.164 format.'
              );
            }
            return check.e164;
          })()
        : current.adminMobileNumber || '';

    const nextParentEnabled =
      body.parentNotificationsEnabled !== undefined
        ? Boolean(body.parentNotificationsEnabled)
        : current.parentNotificationsEnabled ?? true;

    const nextAdminEnabled =
      body.adminNotificationsEnabled !== undefined
        ? Boolean(body.adminNotificationsEnabled)
        : current.adminNotificationsEnabled ?? false;

    const updatingAdminAlerts =
      body.adminNotificationsEnabled !== undefined || body.adminMobileNumber !== undefined;
    if (updatingAdminAlerts && nextAdminEnabled && !nextAdminMobile) {
      throw new ValidationError(
        'Enter a valid Admin Mobile Number before enabling Admin Mobile SMS Notifications.'
      );
    }

    const nextConnectionMode = (
      body.androidGatewayConnectionMode !== undefined
        ? parseEnum(
            body.androidGatewayConnectionMode,
            ['agent_polling', 'http_push'] as const,
            'androidGatewayConnectionMode'
          )
        : current.androidGatewayConnectionMode || 'agent_polling'
    ) as AndroidGatewayConnectionMode;

    const nextEndpointUrl =
      body.androidGatewayEndpointUrl !== undefined
        ? validateAndroidGatewayEndpointUrl(body.androidGatewayEndpointUrl)
        : current.androidGatewayEndpointUrl || '';

    const nextSenderId =
      body.senderId !== undefined
        ? validateSenderIdentity(body.senderId, nextProvider)
        : current.senderId;

    const nextDltEntityId =
      body.dltEntityId !== undefined
        ? validateDltId(body.dltEntityId, 'TRAI DLT Entity ID', false)
        : current.dltEntityId || '';

    const nextDltCheckInTemplateId =
      body.dltCheckInTemplateId !== undefined
        ? validateDltId(body.dltCheckInTemplateId, 'Check-in DLT Template ID', false)
        : current.dltCheckInTemplateId || '';

    const nextDltCheckOutTemplateId =
      body.dltCheckOutTemplateId !== undefined
        ? validateDltId(body.dltCheckOutTemplateId, 'Check-out DLT Template ID', false)
        : current.dltCheckOutTemplateId || '';

    const rawCheckInTemplate =
      body.checkInMessageTemplate !== undefined
        ? body.checkInMessageTemplate
        : body.check_in_message_template;
    const rawCheckOutTemplate =
      body.checkOutMessageTemplate !== undefined
        ? body.checkOutMessageTemplate
        : body.check_out_message_template;

    const nextCheckInMsgTemplate =
      rawCheckInTemplate !== undefined
        ? validateSmsTemplate(rawCheckInTemplate, 'Check-in SMS template')
        : resolveSafeSmsTemplate(current.checkInMessageTemplate, 'check_in', {
            organizationId: authUser.organizationId,
            source: 'settings_update_preserve',
          }).template;

    const nextCheckOutMsgTemplate =
      rawCheckOutTemplate !== undefined
        ? validateSmsTemplate(rawCheckOutTemplate, 'Check-out SMS template')
        : resolveSafeSmsTemplate(current.checkOutMessageTemplate, 'check_out', {
            organizationId: authUser.organizationId,
            source: 'settings_update_preserve',
          }).template;

    const [updated] = await db
      .update(smsSettings)
      .set({
        enabled: nextEnabled,
        gatewayProvider: nextProvider,
        senderId: nextSenderId,
        countryCode: nextCountryCode,
        adminMobileNumber: nextAdminMobile,
        parentNotificationsEnabled: nextParentEnabled,
        adminNotificationsEnabled: nextAdminEnabled,
        androidGatewayConnectionMode: nextConnectionMode,
        androidGatewayEndpointUrl: nextEndpointUrl,
        androidGatewayLastError:
          body.androidGatewayEndpointUrl !== undefined ? '' : current.androidGatewayLastError,
        dltEntityId: nextDltEntityId,
        dltCheckInTemplateId: nextDltCheckInTemplateId,
        dltCheckOutTemplateId: nextDltCheckOutTemplateId,
        checkInMessageTemplate: nextCheckInMsgTemplate,
        checkOutMessageTemplate: nextCheckOutMsgTemplate,
        updatedByUserId: authUser.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(smsSettings.id, current.id),
          eq(smsSettings.organizationId, authUser.organizationId)
        )
      )
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'SMS settings updated',
      entityType: 'sms_settings',
      entityId: updated.id,
      referenceText: `${updated.enabled ? 'Enabled' : 'Disabled'} · ${updated.gatewayProvider.toUpperCase()} · Parent:${updated.parentNotificationsEnabled ? 'ON' : 'OFF'} · Admin:${updated.adminNotificationsEnabled ? 'ON' : 'OFF'}`,
      result: 'Success',
    });

    const templatesUpdated = rawCheckInTemplate !== undefined || rawCheckOutTemplate !== undefined;
    console.info('[SMS] Settings updated.', {
      organizationId: authUser.organizationId,
      userId: authUser.id,
      enabled: updated.enabled,
      provider: updated.gatewayProvider,
      templatesUpdated,
      checkInTemplateLength: updated.checkInMessageTemplate.length,
      checkOutTemplateLength: updated.checkOutMessageTemplate.length,
    });

    res.json({
      settings: serializeSmsSettings(updated),
      providerCredentialsConfigured: getSmsProviderEnvStatus(),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update SMS settings error:', err);
    res.status(500).json({ error: 'Failed to update SMS settings' });
  }
});

router.post(
  '/android-gateway/generate-token',
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authUser = req.authUser!;
      const result = await generateAndroidGatewayToken({
        organizationId: authUser.organizationId,
        actorUserId: authUser.id,
        actorUserName: authUser.fullName,
      });

      res.json({
        gatewayKey: result.gatewayKey,
        settings: result.settings,
      });
    } catch (err) {
      console.error('Generate Android gateway token error:', err);
      res.status(500).json({ error: 'Failed to generate Android SMS Gateway key' });
    }
  }
);

router.post('/test', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const notification = await sendAdminTestSms({
      organizationId: authUser.organizationId,
      actorUserId: authUser.id,
      actorUserName: authUser.fullName,
    });

    res.json({
      notification: {
        ...notification,
        recipientPhone: notification.recipientPhone
          ? maskParentPhoneNumber(notification.recipientPhone)
          : '',
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Send test SMS error:', err);
    res.status(500).json({ error: 'Failed to send test SMS' });
  }
});

router.get('/notifications', async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const eventType = req.query.eventType
      ? parseEnum(
          String(req.query.eventType),
          ['all', 'check_in', 'check_out', 'test'] as const,
          'eventType'
        )
      : 'all';
    const status = req.query.status
      ? parseEnum(
          String(req.query.status),
          ['all', 'pending', 'sending', 'sent', 'delivered', 'failed'] as const,
          'status'
        )
      : 'all';
    const date = req.query.date ? parseIsoDate(req.query.date) : undefined;
    const search = sanitizeText(req.query.search, 100);

    const data = await listSmsNotificationsWithStudents({
      organizationId: authUser.organizationId,
      eventType,
      status,
      date,
      search,
    });

    res.json(data);
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('List SMS notifications error:', err);
    res.status(500).json({ error: 'Failed to load SMS notification history' });
  }
});

router.post('/notifications/:id/retry', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const notificationId = parsePositiveInt(req.params.id, 'SMS notification ID');

    const updated = await retryFailedSmsNotification({
      organizationId: authUser.organizationId,
      notificationId,
      actorUserId: authUser.id,
      actorUserName: authUser.fullName,
    });

    res.json({
      notification: {
        ...updated,
        recipientPhone: updated.recipientPhone
          ? maskParentPhoneNumber(updated.recipientPhone)
          : '',
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Retry SMS notification error:', err);
    res.status(500).json({ error: 'Failed to retry SMS notification' });
  }
});

export default router;
