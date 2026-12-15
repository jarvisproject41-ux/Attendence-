import type { Request } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { authLockouts } from '../../db/schema.ts';
import { createNotification, logActivity } from '../helpers.ts';
import { getClientIp, recordSecurityEvent } from './securityEvents.ts';

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

export function buildLockoutKey(email: string, req?: Request): string {
  const normalized = email.trim().toLowerCase();
  if (normalized) return `email:${normalized}`;
  return `ip:${req ? getClientIp(req) : 'unknown'}`;
}

export async function checkLoginLockout(identifierKey: string): Promise<{
  locked: boolean;
  retryAfterSeconds: number;
}> {
  const [row] = await db
    .select()
    .from(authLockouts)
    .where(eq(authLockouts.identifierKey, identifierKey))
    .limit(1);

  if (!row || !row.lockedUntil) {
    return { locked: false, retryAfterSeconds: 0 };
  }

  const now = Date.now();
  const lockMs = row.lockedUntil.getTime();
  if (lockMs > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((lockMs - now) / 1000)),
    };
  }

  // Expired lockout -> reset automatically
  await db
    .update(authLockouts)
    .set({ failedAttempts: 0, lockedUntil: null, updatedAt: new Date() })
    .where(eq(authLockouts.id, row.id));

  return { locked: false, retryAfterSeconds: 0 };
}

export async function recordFailedLoginAttempt(params: {
  identifierKey: string;
  email: string;
  organizationId?: number | null;
  userId?: number | null;
  userName?: string | null;
  req: Request;
  reason?: string;
}): Promise<{ locked: boolean; retryAfterSeconds: number; remainingAttempts: number }> {
  const now = new Date();
  const nowMs = now.getTime();
  const ip = getClientIp(params.req);

  const [existing] = await db
    .select()
    .from(authLockouts)
    .where(eq(authLockouts.identifierKey, params.identifierKey))
    .limit(1);

  let nextAttempts = 1;
  if (existing) {
    const withinWindow =
      existing.lastFailedAt && nowMs - existing.lastFailedAt.getTime() <= ATTEMPT_WINDOW_MS;
    nextAttempts = withinWindow ? existing.failedAttempts + 1 : 1;
  }

  const shouldLock = nextAttempts >= MAX_FAILED_LOGIN_ATTEMPTS;
  const lockedUntil = shouldLock ? new Date(nowMs + LOCKOUT_DURATION_MS) : null;

  await db
    .insert(authLockouts)
    .values({
      identifierKey: params.identifierKey,
      failedAttempts: nextAttempts,
      lastFailedAt: now,
      lockedUntil,
      lastIp: ip,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: authLockouts.identifierKey,
      set: {
        failedAttempts: nextAttempts,
        lastFailedAt: now,
        lockedUntil,
        lastIp: ip,
        updatedAt: now,
      },
    });

  await recordSecurityEvent({
    organizationId: params.organizationId ?? null,
    userId: params.userId ?? null,
    email: params.email,
    eventType: shouldLock ? 'account_locked' : 'login_failed',
    severity: shouldLock ? 'critical' : 'warning',
    req: params.req,
    details: {
      failedAttempts: nextAttempts,
      reason: params.reason || 'invalid_credentials',
    },
  });

  if (shouldLock && params.organizationId) {
    await logActivity({
      organizationId: params.organizationId,
      userId: params.userId ?? null,
      userName: params.userName || params.email || 'Unknown',
      action: 'Account temporarily locked',
      entityType: 'security',
      referenceText: `${params.email || ip} (${nextAttempts} failed attempts)`,
      result: 'Locked (15m)',
    });

    await createNotification({
      organizationId: params.organizationId,
      type: 'general',
      title: 'Temporary Login Lockout Triggered',
      message: `Multiple failed sign-in attempts detected for ${params.email || ip}. Access is locked for 15 minutes.`,
    });
  }

  return {
    locked: shouldLock,
    retryAfterSeconds: shouldLock ? Math.ceil(LOCKOUT_DURATION_MS / 1000) : 0,
    remainingAttempts: Math.max(0, MAX_FAILED_LOGIN_ATTEMPTS - nextAttempts),
  };
}

export async function clearLoginAttempts(identifierKey: string) {
  await db.delete(authLockouts).where(eq(authLockouts.identifierKey, identifierKey));
}
