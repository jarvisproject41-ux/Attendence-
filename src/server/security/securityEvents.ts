import type { Request } from 'express';
import { desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { securityEvents } from '../../db/schema.ts';

export type SecurityEventSeverity = 'info' | 'warning' | 'critical';

export type SecurityEventType =
  | 'login_success'
  | 'login_failed'
  | 'account_locked'
  | 'logout'
  | 'register_success'
  | 'privilege_escalation_attempt'
  | 'password_changed'
  | 'password_reset_requested'
  | 'password_reset_completed'
  | 'password_reset_failed'
  | 'passkey_enrolled'
  | 'passkey_login_success'
  | 'passkey_login_failed'
  | 'rate_limit_exceeded'
  | 'rbac_denied'
  | 'csrf_blocked'
  | 'unauthorized_token'
  | 'https_rejected'
  | 'student_account_created'
  | 'student_password_reset'
  | 'student_account_activated'
  | 'student_account_deactivated'
  | 'teacher_account_created'
  | 'teacher_password_reset'
  | 'branding_updated'
  | 'bulk_message_sent'
  | 'super_admin_initialized'
  | 'registration_blocked'
  | 'admin_account_created'
  | 'admin_account_updated'
  | 'admin_account_deactivated'
  | 'admin_account_activated'
  | 'admin_account_deleted'
  | 'admin_credentials_rotated'
  | 'admin_login_code_failed';

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

export async function recordSecurityEvent(params: {
  organizationId?: number | null;
  userId?: number | null;
  email?: string | null;
  eventType: SecurityEventType;
  severity?: SecurityEventSeverity;
  req?: Request;
  ipAddress?: string;
  details?: Record<string, unknown>;
}) {
  try {
    const ipAddress = params.ipAddress || (params.req ? getClientIp(params.req) : 'unknown');
    const userAgent = params.req
      ? String(params.req.headers['user-agent'] || '').slice(0, 220)
      : '';
    const requestPath = params.req ? String(params.req.originalUrl || params.req.path || '').slice(0, 180) : '';
    const method = params.req ? String(params.req.method || '').slice(0, 12) : '';

    await db.insert(securityEvents).values({
      organizationId: params.organizationId ?? null,
      userId: params.userId ?? null,
      email: params.email ? String(params.email).toLowerCase().slice(0, 254) : '',
      eventType: params.eventType,
      severity: params.severity || 'info',
      ipAddress,
      userAgent,
      path: requestPath,
      method,
      details: params.details || {},
    });
  } catch (err) {
    console.error('Security event write error:', err);
  }
}

export async function getRecentSecurityEvents(
  organizationId: number,
  limit = 100
) {
  return db
    .select()
    .from(securityEvents)
    .where(eq(securityEvents.organizationId, organizationId))
    .orderBy(desc(securityEvents.createdAt))
    .limit(Math.min(Math.max(limit, 1), 250));
}
