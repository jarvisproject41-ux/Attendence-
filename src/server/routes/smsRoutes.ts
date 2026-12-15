import crypto from 'node:crypto';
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
  parsePositiveInt,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';
import {
  DEFAULT_DEMO_AIRTEL_NUMBER,
  getOrCreateSmsSettings,
  getSmsProviderEnvStatus,
  listSmsNotificationsWithStudents,
  retryFailedSmsNotification,
  type SmsGatewayProvider,
  validateDemoAirtelNumber,
  validateDltId,
  validateSenderIdentity,
  validateSmsTemplate,
} from '../services/smsService.ts';

const router = Router();

// Delivery receipt webhook for gateway callbacks (secured via SMS_WEBHOOK_SECRET)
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
      ['pending', 'sent', 'delivered', 'failed'] as const,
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

// Admin-only routes below
router.use(requireAuth, requireRole('admin'));

router.get('/settings', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const settings = await getOrCreateSmsSettings(authUser.organizationId);
    const providerCredentialsConfigured = getSmsProviderEnvStatus();

    res.json({
      settings,
      providerCredentialsConfigured,
    });
  } catch (err) {
    console.error('Get SMS settings error:', err);
    res.status(500).json({ error: 'Failed to load SMS configuration' });
  }
});

router.put('/settings', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const current = await getOrCreateSmsSettings(authUser.organizationId);
    const body = req.body || {};

    const nextDemoMode =
      body.demoMode !== undefined ? Boolean(body.demoMode) : Boolean(current.demoMode);

    // Enabling Demo SMS Mode activates automatic parent notification simulation immediately
    // unless the Admin explicitly sets enabled: false in the same request.
    const nextEnabled =
      body.enabled !== undefined
        ? Boolean(body.enabled)
        : nextDemoMode && !current.demoMode
          ? true
          : current.enabled;

    const nextCountryCode =
      body.countryCode !== undefined
        ? (() => {
            const cc = sanitizeText(body.countryCode, 6);
            if (!/^\+[1-9]\d{0,3}$/.test(cc)) {
              throw new ValidationError('Country code must be in +XX format (e.g., +91)');
            }
            return cc;
          })()
        : current.countryCode;

    const nextDemoSenderNumber =
      body.demoSenderNumber !== undefined
        ? validateDemoAirtelNumber(body.demoSenderNumber, nextCountryCode)
        : current.demoSenderNumber || DEFAULT_DEMO_AIRTEL_NUMBER;

    const nextProvider = (
      body.gatewayProvider !== undefined
        ? parseEnum(
            body.gatewayProvider,
            ['msg91', 'fast2sms', 'twilio', 'custom_dlt_webhook'] as const,
            'gatewayProvider'
          )
        : current.gatewayProvider
    ) as SmsGatewayProvider;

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

    const nextCheckInMsgTemplate =
      body.checkInMessageTemplate !== undefined
        ? validateSmsTemplate(body.checkInMessageTemplate, 'Check-in SMS template')
        : current.checkInMessageTemplate;

    const nextCheckOutMsgTemplate =
      body.checkOutMessageTemplate !== undefined
        ? validateSmsTemplate(body.checkOutMessageTemplate, 'Check-out SMS template')
        : current.checkOutMessageTemplate;

    const [updated] = await db
      .update(smsSettings)
      .set({
        enabled: nextEnabled,
        demoMode: nextDemoMode,
        demoSenderNumber: nextDemoSenderNumber,
        gatewayProvider: nextProvider,
        senderId: nextSenderId,
        countryCode: nextCountryCode,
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
      referenceText: `${updated.enabled ? 'Enabled' : 'Disabled'} · ${
        updated.demoMode
          ? `DEMO SMS MODE (Airtel ${updated.demoSenderNumber})`
          : `${updated.gatewayProvider.toUpperCase()} · Sender ${updated.senderId}`
      }`,
      result: 'Success',
    });

    res.json({
      settings: updated,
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

router.get('/notifications', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const eventType = req.query.eventType
      ? parseEnum(
          String(req.query.eventType),
          ['all', 'check_in', 'check_out'] as const,
          'eventType'
        )
      : 'all';
    const status = req.query.status
      ? parseEnum(
          String(req.query.status),
          ['all', 'pending', 'sent', 'delivered', 'failed', 'demo_only'] as const,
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

    res.json({ notification: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Retry SMS notification error:', err);
    res.status(500).json({ error: 'Failed to retry SMS notification' });
  }
});

export default router;
