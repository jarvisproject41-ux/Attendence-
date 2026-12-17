import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  organizationMembers,
  organizations,
  students,
  teacherAssignments,
  teachers,
  userProfiles,
} from '../db/schema.ts';
import { verifyFirebaseTokenSafely } from './security/firebaseGuard.ts';
import { recordSecurityEvent } from './security/securityEvents.ts';
import { ValidationError } from './security/validation.ts';

function resolveSessionSecret(): string {
  if (process.env.SESSION_SECRET) {
    return process.env.SESSION_SECRET;
  }
  const secretPath = path.resolve(process.cwd(), 'data', '.session-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = resolveSessionSecret();

export const SESSION_COOKIE_NAME = 'datapilot_session';

const revokedSessionJtis = new Map<string, number>();
const revokedCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [jti, exp] of revokedSessionJtis.entries()) {
    if (exp <= now) revokedSessionJtis.delete(jti);
  }
}, 5 * 60 * 1000);
revokedCleanupTimer.unref();

export interface AuthUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'admin' | 'teacher' | 'student';
  isSuperAdmin: boolean;
  requiresLoginCode: boolean;
  organizationId: number;
  teacherId: number | null;
  studentId: number | null;
  tokenVersion: number;
  teacherPermissions?: {
    canMarkAttendance: boolean;
    canScanQr: boolean;
    canManualVerify: boolean;
  } | null;
}

export interface AuthRequest extends Request {
  authUser?: AuthUser;
}

const PASSWORD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PASSWORD_LOWER = 'abcdefghjkmnpqrstuvwxyz';
const PASSWORD_DIGITS = '23456789';
const PASSWORD_SYMBOLS = '@#$%&*!?';
const PASSWORD_ALL = PASSWORD_UPPER + PASSWORD_LOWER + PASSWORD_DIGITS + PASSWORD_SYMBOLS;

export function generateStrongPassword(length = 12): string {
  const targetLen = Math.max(12, Math.min(length, 32));
  const chars: string[] = [
    PASSWORD_UPPER[crypto.randomInt(PASSWORD_UPPER.length)],
    PASSWORD_UPPER[crypto.randomInt(PASSWORD_UPPER.length)],
    PASSWORD_LOWER[crypto.randomInt(PASSWORD_LOWER.length)],
    PASSWORD_LOWER[crypto.randomInt(PASSWORD_LOWER.length)],
    PASSWORD_DIGITS[crypto.randomInt(PASSWORD_DIGITS.length)],
    PASSWORD_DIGITS[crypto.randomInt(PASSWORD_DIGITS.length)],
    PASSWORD_SYMBOLS[crypto.randomInt(PASSWORD_SYMBOLS.length)],
  ];
  while (chars.length < targetLen) {
    chars.push(PASSWORD_ALL[crypto.randomInt(PASSWORD_ALL.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function hashPassword(password: string, existingSalt?: string): {
  hash: string;
  salt: string;
} {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(
  password: string,
  storedHash: string,
  storedSalt: string
): boolean {
  const { hash } = hashPassword(password, storedSalt);
  const bufA = Buffer.from(hash, 'hex');
  const bufB = Buffer.from(storedHash, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

const LOGIN_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOGIN_CODE_RE = /^[A-Z0-9][A-Z0-9-]{4,30}[A-Z0-9]$/;

export function normalizeLoginCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '');
}

export function validateAdminLoginCode(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ValidationError('Login verification code must be a string');
  }
  const normalized = normalizeLoginCode(value);
  if (normalized.length < 6 || normalized.length > 32) {
    throw new ValidationError('Login verification code must be between 6 and 32 characters');
  }
  if (!LOGIN_CODE_RE.test(normalized)) {
    throw new ValidationError(
      'Login verification code may contain only letters, numbers, and hyphens'
    );
  }
  return normalized;
}

export function generateAdminLoginCode(): string {
  const part = (len: number) => {
    let out = '';
    for (let i = 0; i < len; i++) {
      out += LOGIN_CODE_CHARS[crypto.randomInt(LOGIN_CODE_CHARS.length)];
    }
    return out;
  };
  return `ADM-${part(4)}-${part(4)}`;
}

export function hashLoginCodeLookup(normalizedCode: string): string {
  return sha256(`admin-login-code:v1:${normalizedCode}`);
}

export function signSessionToken(payload: {
  userId: number;
  uid: string;
  role: string;
  organizationId: number;
  tokenVersion?: number;
}): string {
  const iat = Date.now();
  const exp = iat + 1000 * 60 * 60 * 24 * 7; // 7 days
  const jti = crypto.randomBytes(12).toString('hex');
  const body = Buffer.from(
    JSON.stringify({
      userId: payload.userId,
      uid: payload.uid,
      role: payload.role,
      organizationId: payload.organizationId,
      tokenVersion: payload.tokenVersion ?? 1,
      jti,
      iat,
      exp,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): {
  userId: number;
  uid: string;
  role: string;
  organizationId: number;
  tokenVersion?: number;
  jti?: string;
  iat?: number;
  exp: number;
} | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(body)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    if (parsed.jti && revokedSessionJtis.has(String(parsed.jti))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function revokeSessionToken(req: Request) {
  const authHeader = req.headers.authorization;
  const cookies = parseCookies(req.headers.cookie);
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : null;
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  for (const token of [bearerToken, cookieToken]) {
    if (!token) continue;
    const payload = verifySessionToken(token);
    if (payload?.jti) {
      revokedSessionJtis.set(payload.jti, payload.exp);
    }
  }
}

export function setSessionCookie(req: Request, res: Response, token: string) {
  const forwardedProto =
    typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
      : '';
  const isHttps =
    req.secure ||
    forwardedProto === 'https' ||
    (req.headers.host &&
      !req.headers.host.startsWith('localhost') &&
      !req.headers.host.startsWith('127.0.0.1'));

  if (isHttps) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${60 * 60 * 24 * 7}`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 7}`
    );
  }
}

export function clearSessionCookie(req: Request, res: Response) {
  const forwardedProto =
    typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
      : '';
  const isHttps =
    req.secure ||
    forwardedProto === 'https' ||
    (req.headers.host &&
      !req.headers.host.startsWith('localhost') &&
      !req.headers.host.startsWith('127.0.0.1'));

  if (isHttps) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
    );
  }
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

export async function ensureDefaultOrganization() {
  const existing = await db.select().from(organizations).limit(1);
  if (existing.length > 0) return existing[0];
  const [created] = await db
    .insert(organizations)
    .values({
      name: 'Institute Portal',
      academicYear: '2026-2027',
    })
    .returning();
  return created;
}

export async function resolveAuthUser(userId: number): Promise<AuthUser | null> {
  const [profile] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.id, userId))
    .limit(1);
  if (!profile || !profile.isActive) return null;

  let [membership] = await db
    .select()
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, profile.id))
    .limit(1);

  if (!membership) {
    const org = await ensureDefaultOrganization();
    const [createdMembership] = await db
      .insert(organizationMembers)
      .values({
        organizationId: org.id,
        userId: profile.id,
        role: profile.role,
        status: 'active',
      })
      .onConflictDoNothing()
      .returning();
    membership = createdMembership;
    if (!membership) {
      [membership] = await db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, profile.id))
        .limit(1);
    }
  }

  if (!membership || membership.status !== 'active') return null;

  let teacherId: number | null = null;
  let studentId: number | null = null;
  let teacherPermissions: AuthUser['teacherPermissions'] = null;

  if (profile.role === 'teacher') {
    let [teacher] = await db
      .select()
      .from(teachers)
      .where(
        and(
          eq(teachers.userId, profile.id),
          eq(teachers.organizationId, membership.organizationId)
        )
      )
      .limit(1);

    if (!teacher) {
      const [teacherByEmail] = await db
        .select()
        .from(teachers)
        .where(
          and(
            eq(teachers.email, profile.email),
            eq(teachers.organizationId, membership.organizationId)
          )
        )
        .limit(1);
      if (teacherByEmail) {
        await db
          .update(teachers)
          .set({ userId: profile.id, updatedAt: new Date() })
          .where(eq(teachers.id, teacherByEmail.id));
        teacher = teacherByEmail;
      }
    }

    if (!teacher || !teacher.isActive) {
      return null;
    }

    teacherId = teacher.id;
    teacherPermissions = {
      canMarkAttendance: teacher.canMarkAttendance,
      canScanQr: teacher.canScanQr,
      canManualVerify: teacher.canManualVerify,
    };
  }

  if (profile.role === 'student') {
    const [student] = await db
      .select({ id: students.id })
      .from(students)
      .where(
        and(
          eq(students.userId, profile.id),
          eq(students.organizationId, membership.organizationId)
        )
      )
      .limit(1);
    if (student) {
      studentId = student.id;
    } else if (profile.email) {
      const normalizedProfileEmail = profile.email.trim().toLowerCase();
      const [studentByEmail] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(
            eq(students.organizationId, membership.organizationId),
            isNull(students.userId),
            sql`lower(${students.email}) = ${normalizedProfileEmail}`
          )
        )
        .limit(1);
      if (studentByEmail) {
        await db
          .update(students)
          .set({ userId: profile.id, updatedAt: new Date() })
          .where(and(eq(students.id, studentByEmail.id), isNull(students.userId)));
        studentId = studentByEmail.id;
      }
    }
  }

  const role = (profile.role as 'admin' | 'teacher' | 'student') || 'student';
  const isSuperAdmin = role === 'admin' && Boolean(profile.isSuperAdmin);

  return {
    id: profile.id,
    uid: profile.uid,
    email: profile.email,
    fullName: profile.fullName,
    role,
    isSuperAdmin,
    requiresLoginCode: role === 'admin' && !isSuperAdmin,
    organizationId: membership.organizationId,
    teacherId,
    studentId,
    tokenVersion: profile.tokenVersion ?? 1,
    teacherPermissions,
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const authHeader = req.headers.authorization;
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];

    if (cookieToken && !authHeader && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const requestedWith = req.headers['x-requested-with'];
      const origin = req.headers.origin;
      const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
      const originMatchesHost =
        origin && host ? origin.includes(host) : false;
      if (requestedWith !== 'DataPilot' && !originMatchesHost) {
        void recordSecurityEvent({
          eventType: 'csrf_blocked',
          severity: 'warning',
          req,
          details: { reason: 'Missing X-Requested-With or mismatched Origin' },
        });
        return res.status(403).json({ error: 'CSRF check failed' });
      }
    }

    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : null;

    const candidateToken = bearerToken || cookieToken;
    if (!candidateToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const sessionPayload = verifySessionToken(candidateToken);
    if (sessionPayload) {
      const authUser = await resolveAuthUser(sessionPayload.userId);
      if (!authUser) {
        return res.status(401).json({ error: 'Account inactive or not found' });
      }
      const tokenVersion = sessionPayload.tokenVersion ?? 1;
      if (tokenVersion !== authUser.tokenVersion) {
        void recordSecurityEvent({
          organizationId: authUser.organizationId,
          userId: authUser.id,
          email: authUser.email,
          eventType: 'unauthorized_token',
          severity: 'warning',
          req,
          details: { reason: 'Session token invalidated by password or security change' },
        });
        return res.status(401).json({ error: 'Session expired. Please sign in again.' });
      }
      req.authUser = authUser;
      return next();
    }

    // Fallback: verify Firebase ID token if provided via Bearer
    if (bearerToken) {
      try {
        const verified = await verifyFirebaseTokenSafely(bearerToken, {
          requireVerifiedEmail: false,
        });
        const [profile] = await db
          .select()
          .from(userProfiles)
          .where(eq(userProfiles.uid, verified.uid))
          .limit(1);
        if (profile) {
          const authUser = await resolveAuthUser(profile.id);
          if (authUser) {
            req.authUser = authUser;
            return next();
          }
        }
      } catch {
        // invalid firebase token
      }
    }

    void recordSecurityEvent({
      eventType: 'unauthorized_token',
      severity: 'warning',
      req,
      details: { reason: 'Invalid or expired session token presented' },
    });
    return res.status(401).json({ error: 'Invalid or expired session' });
  } catch (err) {
    console.error('Auth middleware error:', err);
    return res.status(500).json({ error: 'Authentication verification failed' });
  }
};

export function requireRole(...roles: Array<'admin' | 'teacher' | 'student'>) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!roles.includes(req.authUser.role)) {
      void recordSecurityEvent({
        organizationId: req.authUser.organizationId,
        userId: req.authUser.id,
        email: req.authUser.email,
        eventType: 'rbac_denied',
        severity: 'warning',
        req,
        details: {
          actualRole: req.authUser.role,
          isSuperAdmin: req.authUser.isSuperAdmin,
          requiredRoles: roles,
        },
      });
      return res.status(403).json({
        error: `Access denied. Required role: ${roles.join(' or ')}`,
      });
    }
    return next();
  };
}

export const requireSuperAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.authUser) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (req.authUser.role !== 'admin' || !req.authUser.isSuperAdmin) {
    void recordSecurityEvent({
      organizationId: req.authUser.organizationId,
      userId: req.authUser.id,
      email: req.authUser.email,
      eventType: 'rbac_denied',
      severity: 'warning',
      req,
      details: {
        actualRole: req.authUser.role,
        isSuperAdmin: req.authUser.isSuperAdmin,
        requiredRole: 'super_admin',
      },
    });
    return res.status(403).json({
      error: 'Access denied. Only the Super Admin can perform this action.',
    });
  }
  return next();
};

export async function getTeacherAssignedScope(teacherId: number | null) {
  if (!teacherId) {
    return { classIds: [] as number[], divisionIds: [] as number[], assignments: [] as Array<{ classId: number; divisionId: number | null }> };
  }
  const rows = await db
    .select()
    .from(teacherAssignments)
    .where(eq(teacherAssignments.teacherId, teacherId));
  const classIds = Array.from(new Set(rows.map((r) => r.classId)));
  const divisionIds = Array.from(
    new Set(rows.map((r) => r.divisionId).filter((d): d is number => d !== null))
  );
  return {
    classIds,
    divisionIds,
    assignments: rows.map((r) => ({ classId: r.classId, divisionId: r.divisionId })),
  };
}

export async function canTeacherAccessClassDivision(
  authUser: AuthUser,
  classId: number,
  divisionId?: number | null
): Promise<boolean> {
  if (authUser.role === 'admin') return true;
  if (authUser.role !== 'teacher' || !authUser.teacherId) return false;
  const { assignments } = await getTeacherAssignedScope(authUser.teacherId);
  return assignments.some(
    (a) =>
      a.classId === classId &&
      (a.divisionId === null || !divisionId || a.divisionId === divisionId)
  );
}
