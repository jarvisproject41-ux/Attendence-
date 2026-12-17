import crypto from 'node:crypto';
import { db } from '../db/index.ts';
import { activityLogs, notifications } from '../db/schema.ts';

export async function logActivity(params: {
  organizationId: number;
  userId?: number | null;
  userName: string;
  action: string;
  entityType: string;
  entityId?: string | number;
  referenceText?: string;
  verificationMethod?: string;
  result?: string;
  details?: Record<string, unknown>;
}) {
  try {
    await db.insert(activityLogs).values({
      organizationId: params.organizationId,
      userId: params.userId ?? null,
      userName: params.userName || 'System',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId !== undefined ? String(params.entityId) : '',
      referenceText: params.referenceText || '',
      verificationMethod: params.verificationMethod || '—',
      result: params.result || 'Success',
      details: params.details || {},
    });
  } catch (err) {
    console.error('Failed to write activity log:', err);
  }
}

export async function createNotification(params: {
  organizationId: number;
  userId?: number | null;
  type:
    | 'attendance_confirmed'
    | 'attendance_checkout'
    | 'sms_failed'
    | 'qr_scan_failed'
    | 'invalid_pass'
    | 'import_success'
    | 'import_failed'
    | 'sheets_sync'
    | 'session_expiry'
    | 'verification_rejected'
    | 'message'
    | 'general';
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await db.insert(notifications).values({
      organizationId: params.organizationId,
      userId: params.userId ?? null,
      type: params.type,
      title: params.title,
      message: params.message,
      metadata: params.metadata || {},
    });
  } catch (err) {
    console.error('Failed to create notification:', err);
  }
}

export function generateOpaqueQrToken(): { tokenValue: string; tokenHash: string } {
  const randomHex = crypto.randomBytes(18).toString('hex');
  const tokenValue = `dp_qr_${randomHex}`;
  const tokenHash = crypto.createHash('sha256').update(tokenValue).digest('hex');
  return { tokenValue, tokenHash };
}

export function generateCode(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildAvatarDataUri(initials: string, bgHex: string, accentHex: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
    <rect width="240" height="240" fill="${bgHex}"/>
    <circle cx="120" cy="92" r="42" fill="${accentHex}" opacity="0.22"/>
    <path d="M44 224c0-42 34-72 76-72s76 30 76 72" fill="${accentHex}" opacity="0.22"/>
    <text x="120" y="132" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="64" font-weight="600" fill="${accentHex}">${initials}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}
