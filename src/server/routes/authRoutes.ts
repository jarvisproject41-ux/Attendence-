import crypto from 'node:crypto';
import { type Request, type Response, Router } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, getSqliteClient, getSyncState, setSyncState } from '../../db/index.ts';
import {
  organizationMembers,
  organizations,
  students,
  teachers,
  userProfiles,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  clearSessionCookie,
  ensureDefaultOrganization,
  hashPassword,
  normalizeLoginCode,
  requireAuth,
  requireRole,
  resolveAuthUser,
  revokeSessionToken,
  setSessionCookie,
  sha256,
  signSessionToken,
  verifyPassword,
} from '../auth.ts';
import { seedDemoDataset } from '../demoSeed.ts';
import { createNotification, logActivity } from '../helpers.ts';
import { getPublicBrandingSync } from './brandingRoutes.ts';
import { FIREBASE_CONFIG } from '../firebase/config.ts';
import {
  checkCloudRegistrationLock,
  type FirebaseCallerContext,
  hydrateFromFirestoreIfNeeded,
  migrateExistingSqliteToFirestore,
  syncPendingChangesToFirestore,
} from '../firebase/firestoreSync.ts';
import { verifyFirebaseTokenSafely } from '../security/firebaseGuard.ts';
import {
  buildLockoutKey,
  checkLoginLockout,
  clearLoginAttempts,
  recordFailedLoginAttempt,
} from '../security/loginProtection.ts';
import {
  authLoginLimiter,
  authSensitiveLimiter,
  passkeyActionLimiter,
} from '../security/rateLimiter.ts';
import { recordSecurityEvent } from '../security/securityEvents.ts';
import {
  parseEmail,
  parseRequiredText,
  sanitizeText,
  ValidationError,
  validatePasswordStrength,
} from '../security/validation.ts';

type LoginPortalRole = 'teacher' | 'student' | 'admin';

const ALLOWED_PORTAL_ROLES = new Set<string>(['teacher', 'student', 'admin']);

function parseExpectedRole(raw: unknown): LoginPortalRole | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new ValidationError('Invalid login portal role specified.');
  }
  const normalized = raw.trim().toLowerCase();
  if (!ALLOWED_PORTAL_ROLES.has(normalized)) {
    throw new ValidationError('Invalid login portal role specified.');
  }
  return normalized as LoginPortalRole;
}

function formatPortalRoleLabel(role: LoginPortalRole): string {
  return role === 'admin' ? 'Admin' : role === 'teacher' ? 'Teacher' : 'Student';
}

const router = Router();
const passkeyChallenges = new Map<
  string,
  {
    challenge: string;
    userId?: number;
    email?: string;
    expectedRole?: LoginPortalRole;
    rpId: string;
    expectedOrigins: string[];
    exp: number;
  }
>();

function cleanExpiredChallenges() {
  const now = Date.now();
  for (const [k, v] of passkeyChallenges.entries()) {
    if (v.exp < now) passkeyChallenges.delete(k);
  }
}

function normalizeHostWithoutPort(hostHeader: string): string {
  const trimmed = hostHeader.split(',')[0].trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']');
    return endIdx > 0 ? trimmed.slice(1, endIdx) : trimmed;
  }
  return trimmed.split(':')[0] || 'localhost';
}

function resolveWebAuthnRpConfig(req: Request): {
  rpId: string;
  rpName: string;
  expectedOrigins: string[];
} {
  const forwardedHost =
    (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
    req.get('host') ||
    'localhost';
  const requestHostname = normalizeHostWithoutPort(forwardedHost);
  const rpId = process.env.WEBAUTHN_RP_ID?.trim().toLowerCase() || requestHostname;

  const origins = new Set<string>();
  if (process.env.WEBAUTHN_ORIGIN) {
    for (const part of process.env.WEBAUTHN_ORIGIN.split(',')) {
      const cleaned = part.trim().replace(/\/+$/, '');
      if (cleaned) origins.add(cleaned);
    }
  }
  if (process.env.APP_URL) {
    try {
      origins.add(new URL(process.env.APP_URL).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }

  const forwardedProto =
    (typeof req.headers['x-forwarded-proto'] === 'string' &&
      req.headers['x-forwarded-proto'].split(',')[0].trim()) ||
    req.protocol ||
    'https';
  const rawHost = forwardedHost.split(',')[0].trim();
  if (rawHost) {
    origins.add(`${forwardedProto}://${rawHost}`);
    if (requestHostname === 'localhost' || requestHostname === '127.0.0.1') {
      origins.add(`http://${rawHost}`);
    }
  }

  return {
    rpId,
    rpName: getPublicBrandingSync().websiteName,
    expectedOrigins: Array.from(origins),
  };
}

function isOriginAllowedForWebAuthn(
  origin: unknown,
  rpId: string,
  expectedOrigins: string[]
): boolean {
  if (typeof origin !== 'string' || !origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  const normalizedOrigin = parsed.origin;
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
    return false;
  }

  if (expectedOrigins.includes(normalizedOrigin)) {
    return true;
  }

  return parsed.hostname === rpId || parsed.hostname.endsWith(`.${rpId}`);
}

let registrationMutex: Promise<void> = Promise.resolve();

async function withRegistrationLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = registrationMutex;
  let release!: () => void;
  registrationMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

function readOrgRegistrationLockedFlag(rawSettings: unknown): boolean {
  if (typeof rawSettings !== 'string' || !rawSettings.trim()) return false;
  try {
    const parsed = JSON.parse(rawSettings) as { registrationLocked?: unknown };
    return parsed?.registrationLocked === true;
  } catch {
    return false;
  }
}

function parseOrgSettingsObject(rawSettings: unknown): Record<string, unknown> {
  if (typeof rawSettings === 'string' && rawSettings.trim()) {
    try {
      const parsed = JSON.parse(rawSettings);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
  }
  return {
    allowStudentHistory: true,
    requirePhotoConsent: true,
    photoRetentionDays: 365,
    allowManualCheckInByTeacher: true,
    qrPassExpiryDays: 365,
    defaultCheckInCutoff: '09:30',
  };
}

interface RegistrationState {
  hasAdmin: boolean;
  registrationOpen: boolean;
  registrationLocked: boolean;
  verificationUnavailable: boolean;
}

async function getRegistrationState(options?: {
  firebaseIdToken?: string;
}): Promise<RegistrationState> {
  const sqlite = getSqliteClient();
  const userCount = (
    sqlite.prepare('SELECT COUNT(*) as n FROM user_profiles').get() as { n: number }
  ).n;
  const adminCount = (
    sqlite.prepare("SELECT COUNT(*) as n FROM user_profiles WHERE role = 'admin'").get() as {
      n: number;
    }
  ).n;
  const stateLocked = getSyncState('registration_locked') === '1';
  const orgRow = sqlite
    .prepare('SELECT settings FROM organizations ORDER BY id ASC LIMIT 1')
    .get() as { settings?: string } | undefined;
  const orgLocked = readOrgRegistrationLockedFlag(orgRow?.settings);

  if (userCount > 0 || adminCount > 0 || stateLocked || orgLocked) {
    if (!stateLocked) {
      setSyncState('registration_locked', '1');
    }
    return {
      hasAdmin: adminCount > 0 || stateLocked || orgLocked,
      registrationOpen: false,
      registrationLocked: true,
      verificationUnavailable: false,
    };
  }

  // Local DB has zero users and is not locally locked: confirm with Cloud Firestore if configured
  const cloudCheck = await checkCloudRegistrationLock(options?.firebaseIdToken);
  if (cloudCheck.status === 'locked') {
    return {
      hasAdmin: true,
      registrationOpen: false,
      registrationLocked: true,
      verificationUnavailable: false,
    };
  }
  if (cloudCheck.status === 'error') {
    // Fail closed so a transient cloud error cannot open registration on a fresh container
    return {
      hasAdmin: false,
      registrationOpen: false,
      registrationLocked: false,
      verificationUnavailable: true,
    };
  }

  return {
    hasAdmin: false,
    registrationOpen: true,
    registrationLocked: false,
    verificationUnavailable: false,
  };
}

function claimFirstUserAtomically(params: {
  uid: string;
  email: string;
  fullName: string;
  passwordHash: string | null;
  passwordSalt: string | null;
  organizationName?: string;
}): { ok: true; userId: number; orgId: number } | { ok: false; reason: 'already_exists' | 'already_locked' } {
  const sqlite = getSqliteClient();
  const tx = sqlite.transaction(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const nowIso = new Date().toISOString();

    const existingUsers = (
      sqlite.prepare('SELECT COUNT(*) as n FROM user_profiles').get() as { n: number }
    ).n;
    if (existingUsers > 0) {
      sqlite
        .prepare(
          `INSERT INTO _fs_state (key, value, updated_at)
           VALUES ('registration_locked', '1', ?)
           ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`
        )
        .run(nowSec);
      return { ok: false as const, reason: 'already_exists' as const };
    }

    const existingLock = sqlite
      .prepare("SELECT value FROM _fs_state WHERE key = 'registration_locked' LIMIT 1")
      .get() as { value?: string } | undefined;
    if (existingLock?.value === '1') {
      return { ok: false as const, reason: 'already_locked' as const };
    }

    let orgRow = sqlite
      .prepare('SELECT id, name, settings FROM organizations ORDER BY id ASC LIMIT 1')
      .get() as { id: number; name: string; settings: string } | undefined;
    if (orgRow && readOrgRegistrationLockedFlag(orgRow.settings)) {
      sqlite
        .prepare(
          `INSERT INTO _fs_state (key, value, updated_at)
           VALUES ('registration_locked', '1', ?)
           ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`
        )
        .run(nowSec);
      return { ok: false as const, reason: 'already_locked' as const };
    }

    // Primary-key atomic sentinel insert: prevents any concurrent claim even across processes
    try {
      sqlite
        .prepare(
          `INSERT INTO _fs_state (key, value, updated_at)
           VALUES ('registration_locked', '1', ?)`
        )
        .run(nowSec);
    } catch {
      return { ok: false as const, reason: 'already_locked' as const };
    }

    const cleanOrgName = params.organizationName?.trim() || '';
    if (!orgRow) {
      const initialSettings = JSON.stringify({
        allowStudentHistory: true,
        requirePhotoConsent: true,
        photoRetentionDays: 365,
        allowManualCheckInByTeacher: true,
        qrPassExpiryDays: 365,
        defaultCheckInCutoff: '09:30',
        registrationLocked: true,
        registrationLockedAt: nowIso,
      });
      const orgInsert = sqlite
        .prepare(
          `INSERT INTO organizations (name, academic_year, settings, created_at, updated_at)
           VALUES (?, '2026-2027', ?, ?, ?)`
        )
        .run(cleanOrgName || 'Institute Portal', initialSettings, nowSec, nowSec);
      orgRow = {
        id: Number(orgInsert.lastInsertRowid),
        name: cleanOrgName || 'Institute Portal',
        settings: initialSettings,
      };
    } else {
      const nextSettings = JSON.stringify({
        ...parseOrgSettingsObject(orgRow.settings),
        registrationLocked: true,
        registrationLockedAt: nowIso,
      });
      sqlite
        .prepare('UPDATE organizations SET name = ?, settings = ?, updated_at = ? WHERE id = ?')
        .run(cleanOrgName || orgRow.name, nextSettings, nowSec, orgRow.id);
    }

    const userInsert = sqlite
      .prepare(
        `INSERT INTO user_profiles (
           uid, email, full_name, role, is_super_admin, password_hash, password_salt,
           passkey_credentials, token_version, is_active, is_demo, created_at, updated_at
         ) VALUES (?, ?, ?, 'admin', 1, ?, ?, '[]', 1, 1, 0, ?, ?)`
      )
      .run(
        params.uid,
        params.email,
        params.fullName,
        params.passwordHash,
        params.passwordSalt,
        nowSec,
        nowSec
      );
    const userId = Number(userInsert.lastInsertRowid);

    sqlite
      .prepare(
        `INSERT INTO organization_members (organization_id, user_id, role, status, created_at)
         VALUES (?, ?, 'admin', 'active', ?)`
      )
      .run(orgRow.id, userId, nowSec);

    return { ok: true as const, userId, orgId: orgRow.id };
  });

  return tx.immediate();
}

router.get('/bootstrap-status', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const org = await ensureDefaultOrganization();
    const state = await getRegistrationState();
    res.json({
      hasAdmin: state.hasAdmin,
      registrationOpen: state.registrationOpen,
      registrationLocked: state.registrationLocked,
      verificationUnavailable: state.verificationUnavailable,
      adminRegistrationCodeConfigured: false,
      organizationName: getPublicBrandingSync(org.id).instituteName,
      academicYear: org.academicYear,
    });
  } catch (err) {
    console.error('Bootstrap status error:', err);
    res.status(500).json({ error: 'Failed to load workspace status' });
  }
});

router.post('/register', authSensitiveLimiter, async (req, res) => {
  try {
    const result = await withRegistrationLock(async () => {
      const org = await ensureDefaultOrganization();
      const state = await getRegistrationState();

      if (state.verificationUnavailable) {
        return {
          status: 503 as const,
          body: {
            error:
              'Unable to verify registration status with the cloud database right now. Please try again shortly or sign in with an existing account.',
            registrationLocked: false,
          },
        };
      }

      if (!state.registrationOpen || state.registrationLocked) {
        const attemptedEmail =
          typeof req.body?.email === 'string'
            ? sanitizeText(req.body.email, 254).toLowerCase()
            : '';
        const attemptedRole =
          typeof req.body?.role === 'string' ? sanitizeText(req.body.role, 32) : '';
        await recordSecurityEvent({
          organizationId: org.id,
          email: attemptedEmail || null,
          eventType: 'registration_blocked',
          severity: 'warning',
          req,
          details: {
            reason: 'registration_permanently_closed',
            ...(attemptedRole ? { attemptedRole } : {}),
          },
        });
        return {
          status: 403 as const,
          body: {
            error:
              'Public registration is permanently closed. Only accounts created by the Super Admin can sign in.',
            registrationLocked: true,
          },
        };
      }

      const { email, password, fullName, organizationName } = req.body || {};
      const normalizedEmail = parseEmail(email, true);
      const cleanName = parseRequiredText(fullName, 'Full name', 120);
      const validPassword = validatePasswordStrength(password, 'Password');
      const cleanOrgName = sanitizeText(organizationName, 140);

      const { hash, salt } = hashPassword(validPassword);
      const uid = `local_${crypto.randomBytes(12).toString('hex')}`;

      const claim = claimFirstUserAtomically({
        uid,
        email: normalizedEmail,
        fullName: cleanName,
        passwordHash: hash,
        passwordSalt: salt,
        organizationName: cleanOrgName || undefined,
      });

      if (!claim.ok) {
        await recordSecurityEvent({
          organizationId: org.id,
          email: normalizedEmail,
          eventType: 'registration_blocked',
          severity: 'warning',
          req,
          details: { reason: claim.reason },
        });
        return {
          status: 403 as const,
          body: {
            error:
              'Public registration is permanently closed. A Super Admin account already exists.',
            registrationLocked: true,
          },
        };
      }

      return {
        status: 201 as const,
        userId: claim.userId,
        orgId: claim.orgId,
        email: normalizedEmail,
        fullName: cleanName,
      };
    });

    if (result.status !== 201) {
      return res.status(result.status).json(result.body);
    }

    await seedDemoDataset(result.orgId, result.userId, result.fullName);

    await logActivity({
      organizationId: result.orgId,
      userId: result.userId,
      userName: result.fullName,
      action: 'Super Admin registered',
      entityType: 'user',
      entityId: result.userId,
      referenceText: result.email,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: result.orgId,
      userId: result.userId,
      email: result.email,
      eventType: 'super_admin_initialized',
      severity: 'info',
      req,
      details: { role: 'admin', isSuperAdmin: true, method: 'password' },
    });

    const authUser = await resolveAuthUser(result.userId);
    if (!authUser) {
      return res.status(500).json({ error: 'Unable to initialize Super Admin profile' });
    }
    const token = signSessionToken({
      userId: authUser.id,
      uid: authUser.uid,
      role: authUser.role,
      organizationId: authUser.organizationId,
      tokenVersion: authUser.tokenVersion,
    });
    setSessionCookie(req, res, token);

    return res.status(201).json({ token, user: authUser, registrationLocked: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

async function handlePasswordLogin(
  req: Request,
  res: Response,
  forcedRole?: LoginPortalRole
) {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const { email, password, loginCode } = req.body || {};
    const expectedRole = forcedRole ?? parseExpectedRole(req.body?.expectedRole);
    if (!email || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const normalizedEmail = parseEmail(email, true);
    const lockoutKey = buildLockoutKey(normalizedEmail, req);
    const lockout = await checkLoginLockout(lockoutKey);
    if (lockout.locked) {
      const waitMinutes = Math.max(1, Math.ceil(lockout.retryAfterSeconds / 60));
      res.setHeader('Retry-After', String(lockout.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many failed sign-in attempts. Please wait ${waitMinutes} minute(s) before trying again.`,
        retryAfterSeconds: lockout.retryAfterSeconds,
      });
    }

    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(sql`lower(${userProfiles.email}) = ${normalizedEmail}`)
      .limit(1);

    if (!profile) {
      const attempt = await recordFailedLoginAttempt({
        identifierKey: lockoutKey,
        email: normalizedEmail,
        req,
        reason: 'unknown_email',
      });
      if (attempt.locked) {
        return res.status(429).json({
          error: 'Too many failed sign-in attempts. Account temporarily locked for 15 minutes.',
          retryAfterSeconds: attempt.retryAfterSeconds,
        });
      }
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const [member] = await db
      .select({ organizationId: organizationMembers.organizationId })
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, profile.id))
      .limit(1);
    const orgId = member?.organizationId ?? null;

    if (!profile.isActive) {
      await recordSecurityEvent({
        organizationId: orgId,
        userId: profile.id,
        email: normalizedEmail,
        eventType: 'login_failed',
        severity: 'warning',
        req,
        details: { reason: 'account_deactivated' },
      });
      return res.status(403).json({ error: 'Account has been deactivated' });
    }
    if (!profile.passwordHash || !profile.passwordSalt) {
      return res.status(401).json({
        error: 'This account does not have a password set. Sign in with Google or use Forgot password.',
      });
    }
    if (!verifyPassword(password, profile.passwordHash, profile.passwordSalt)) {
      const attempt = await recordFailedLoginAttempt({
        identifierKey: lockoutKey,
        email: normalizedEmail,
        organizationId: orgId,
        userId: profile.id,
        userName: profile.fullName,
        req,
        reason: 'invalid_password',
      });
      if (attempt.locked) {
        res.setHeader('Retry-After', String(attempt.retryAfterSeconds));
        return res.status(429).json({
          error: 'Too many failed sign-in attempts. Account temporarily locked for 15 minutes.',
          retryAfterSeconds: attempt.retryAfterSeconds,
        });
      }
      return res.status(401).json({
        error:
          attempt.remainingAttempts <= 2
            ? `Invalid email or password (${attempt.remainingAttempts} attempt(s) remaining before temporary lockout).`
            : 'Invalid email or password',
      });
    }

    // Enforce portal role separation strictly AFTER password verification so callers cannot
    // enumerate which portal an email belongs to without valid credentials.
    if (expectedRole && profile.role !== expectedRole) {
      await recordSecurityEvent({
        organizationId: orgId,
        userId: profile.id,
        email: normalizedEmail,
        eventType: 'login_failed',
        severity: 'warning',
        req,
        details: {
          reason: 'role_portal_mismatch',
          expectedRole,
          actualRole: profile.role,
        },
      });
      return res.status(403).json({
        error: `This account is not authorized for the ${formatPortalRoleLabel(expectedRole)} portal. Please go back and select your assigned portal.`,
        wrongPortal: true,
      });
    }

    // Additional Admins (created by Super Admin) must verify their unique login verification code
    if (profile.role === 'admin' && !profile.isSuperAdmin) {
      if (!profile.loginCodeHash || !profile.loginCodeSalt) {
        return res.status(403).json({
          error: 'Admin login verification code is not configured. Contact the Super Admin.',
        });
      }
      const normalizedCode = typeof loginCode === 'string' ? normalizeLoginCode(loginCode) : '';
      if (!normalizedCode) {
        return res.status(401).json({
          error: 'Please enter your unique Admin login verification code to sign in.',
          requiresLoginCode: true,
        });
      }
      if (!verifyPassword(normalizedCode, profile.loginCodeHash, profile.loginCodeSalt)) {
        const attempt = await recordFailedLoginAttempt({
          identifierKey: lockoutKey,
          email: normalizedEmail,
          organizationId: orgId,
          userId: profile.id,
          userName: profile.fullName,
          req,
          reason: 'invalid_admin_login_code',
        });
        await recordSecurityEvent({
          organizationId: orgId,
          userId: profile.id,
          email: normalizedEmail,
          eventType: 'admin_login_code_failed',
          severity: 'warning',
          req,
          details: { method: 'password', reason: 'invalid_code' },
        });
        if (attempt.locked) {
          res.setHeader('Retry-After', String(attempt.retryAfterSeconds));
          return res.status(429).json({
            error: 'Too many failed sign-in attempts. Account temporarily locked for 15 minutes.',
            retryAfterSeconds: attempt.retryAfterSeconds,
          });
        }
        return res.status(401).json({
          error:
            attempt.remainingAttempts <= 2
              ? `Invalid login verification code (${attempt.remainingAttempts} attempt(s) remaining before temporary lockout).`
              : 'Invalid login verification code.',
          requiresLoginCode: true,
        });
      }
    }

    const authUser = await resolveAuthUser(profile.id);
    if (!authUser) {
      return res.status(403).json({
        error:
          profile.role === 'teacher'
            ? 'Teacher profile is inactive or removed. Contact an Administrator.'
            : 'Unable to load user profile',
      });
    }

    await clearLoginAttempts(lockoutKey);
    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: 'login_success',
      severity: 'info',
      req,
      details: { method: 'password', role: authUser.role, isSuperAdmin: authUser.isSuperAdmin },
    });

    const token = signSessionToken({
      userId: authUser.id,
      uid: authUser.uid,
      role: authUser.role,
      organizationId: authUser.organizationId,
      tokenVersion: authUser.tokenVersion,
    });
    setSessionCookie(req, res, token);

    res.json({ token, user: authUser });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Login error:', err);
    res.status(500).json({ error: 'Sign-in failed' });
  }
}

router.post('/login', authLoginLimiter, (req, res) => handlePasswordLogin(req, res));
router.post('/teacher/login', authLoginLimiter, (req, res) =>
  handlePasswordLogin(req, res, 'teacher')
);
router.post('/student/login', authLoginLimiter, (req, res) =>
  handlePasswordLogin(req, res, 'student')
);
router.post('/admin/login', authLoginLimiter, (req, res) =>
  handlePasswordLogin(req, res, 'admin')
);

router.post('/google', authSensitiveLimiter, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const { idToken } = req.body || {};
    const expectedRole = parseExpectedRole(req.body?.expectedRole);
    if (!idToken || typeof idToken !== 'string') {
      return res.status(400).json({ error: 'Google ID token is required' });
    }

    let verified;
    try {
      verified = await verifyFirebaseTokenSafely(idToken, {
        requireVerifiedEmail: true,
      });
    } catch (verifyErr) {
      console.error('Firebase token verification error:', verifyErr);
      await recordSecurityEvent({
        eventType: 'login_failed',
        severity: 'warning',
        req,
        details: { method: 'google', reason: 'invalid_firebase_token' },
      });
      return res.status(401).json({ error: 'Invalid or expired Google credential. Please sign in again.' });
    }
    if (!verified.email) {
      return res.status(400).json({ error: 'Google account has no verified email' });
    }

    const normalizedEmail = verified.email.trim().toLowerCase();
    const firebaseCaller: FirebaseCallerContext = {
      uid: verified.uid,
      email: normalizedEmail,
      emailVerified: verified.emailVerified,
      idToken,
    };

    try {
      await hydrateFromFirestoreIfNeeded(firebaseCaller);
    } catch (hydrateErr) {
      console.warn(
        'Firestore hydration skipped during Google sign-in:',
        hydrateErr instanceof Error ? hydrateErr.message : 'Unknown error'
      );
    }

    const org = await ensureDefaultOrganization();

    let [existing] = await db
      .select()
      .from(userProfiles)
      .where(sql`lower(${userProfiles.email}) = ${normalizedEmail}`)
      .limit(1);

    let isFirstUserCreated = false;
    let firstUserOrgId = org.id;

    if (!existing) {
      const outcome = await withRegistrationLock(async () => {
        const [rechecked] = await db
          .select()
          .from(userProfiles)
          .where(sql`lower(${userProfiles.email}) = ${normalizedEmail}`)
          .limit(1);
        if (rechecked) {
          return { kind: 'existing' as const, profile: rechecked };
        }

        const state = await getRegistrationState({ firebaseIdToken: idToken });
        if (state.verificationUnavailable) {
          return {
            kind: 'error' as const,
            status: 503 as const,
            error:
              'Unable to verify registration status with the cloud database right now. Please try again shortly.',
          };
        }

        const displayName =
          sanitizeText(verified.name || normalizedEmail.split('@')[0], 120) || 'User';

        if (state.registrationOpen && !state.registrationLocked) {
          if (expectedRole && expectedRole !== 'admin') {
            return {
              kind: 'error' as const,
              status: 403 as const,
              error:
                'Initial setup must be completed as the first Super Admin through the Admin portal.',
              wrongPortal: true,
            };
          }
          const claim = claimFirstUserAtomically({
            uid: verified.uid,
            email: normalizedEmail,
            fullName: displayName,
            passwordHash: null,
            passwordSalt: null,
          });
          if (claim.ok) {
            const [createdProfile] = await db
              .select()
              .from(userProfiles)
              .where(eq(userProfiles.id, claim.userId))
              .limit(1);
            if (createdProfile) {
              return {
                kind: 'first_user' as const,
                profile: createdProfile,
                orgId: claim.orgId,
              };
            }
          }
        }

        // Registration is locked: allow ONLY the configured Firebase project owner (for cloud sync)
        // or a pre-registered teacher/student record already created by the Super Admin.
        const isBootstrappedOwner =
          verified.emailVerified &&
          Boolean(FIREBASE_CONFIG.bootstrappedAdminEmail) &&
          normalizedEmail === FIREBASE_CONFIG.bootstrappedAdminEmail.toLowerCase();

        let role: 'admin' | 'teacher' | 'student' | null = null;
        let matchedTeacherId: number | null = null;
        let matchedStudentId: number | null = null;

        if (isBootstrappedOwner && (!expectedRole || expectedRole === 'admin')) {
          role = 'admin';
        } else {
          if (!expectedRole || expectedRole === 'teacher') {
            const [teacherMatch] = await db
              .select()
              .from(teachers)
              .where(
                and(
                  eq(teachers.organizationId, org.id),
                  sql`lower(${teachers.email}) = ${normalizedEmail}`
                )
              )
              .limit(1);
            if (teacherMatch) {
              if (!teacherMatch.isActive) {
                return {
                  kind: 'error' as const,
                  status: 403 as const,
                  error: 'This teacher account has been deactivated.',
                };
              }
              if (teacherMatch.userId === null) {
                role = 'teacher';
                matchedTeacherId = teacherMatch.id;
              }
            }
          }

          if (!role && (!expectedRole || expectedRole === 'student')) {
            const [studentMatch] = await db
              .select()
              .from(students)
              .where(
                and(
                  eq(students.organizationId, org.id),
                  sql`lower(${students.email}) = ${normalizedEmail}`
                )
              )
              .limit(1);
            if (studentMatch) {
              if (!studentMatch.isActive) {
                return {
                  kind: 'error' as const,
                  status: 403 as const,
                  error: 'This student account has been deactivated.',
                };
              }
              if (studentMatch.userId === null) {
                role = 'student';
                matchedStudentId = studentMatch.id;
              }
            }
          }
        }

        if (!role) {
          await recordSecurityEvent({
            organizationId: org.id,
            email: normalizedEmail,
            eventType: 'registration_blocked',
            severity: 'warning',
            req,
            details: {
              method: 'google',
              reason: expectedRole ? 'no_matching_portal_record' : 'registration_permanently_closed',
              ...(expectedRole ? { expectedRole } : {}),
            },
          });
          const roleError =
            expectedRole === 'teacher'
              ? 'No pre-registered Teacher profile matches this Google email. Please ask your Super Admin to create your Teacher account first.'
              : expectedRole === 'student'
                ? 'No pre-registered Student profile matches this Google email. Please ask your School Administrator to create your Student account first.'
                : expectedRole === 'admin'
                  ? 'No authorized Admin account matches this Google email. Public registration is permanently closed.'
                  : 'Public registration is permanently closed. Please ask your Super Admin to create your account first.';
          return {
            kind: 'error' as const,
            status: 403 as const,
            error: roleError,
          };
        }

        const [created] = await db
          .insert(userProfiles)
          .values({
            uid: verified.uid,
            email: normalizedEmail,
            fullName: displayName,
            role,
            isSuperAdmin: isBootstrappedOwner && role === 'admin',
            tokenVersion: 1,
            isActive: true,
          })
          .onConflictDoUpdate({
            target: userProfiles.uid,
            set: { email: normalizedEmail, updatedAt: new Date() },
          })
          .returning();

        await db
          .insert(organizationMembers)
          .values({
            organizationId: org.id,
            userId: created.id,
            role,
            status: 'active',
          })
          .onConflictDoNothing();

        if (matchedTeacherId) {
          await db
            .update(teachers)
            .set({ userId: created.id, updatedAt: new Date() })
            .where(and(eq(teachers.id, matchedTeacherId), isNull(teachers.userId)));
        }
        if (matchedStudentId) {
          await db
            .update(students)
            .set({ userId: created.id, updatedAt: new Date() })
            .where(and(eq(students.id, matchedStudentId), isNull(students.userId)));
        }

        if (getSyncState('registration_locked') !== '1') {
          setSyncState('registration_locked', '1');
        }

        return { kind: 'created' as const, profile: created };
      });

      if (outcome.kind === 'error') {
        return res.status(outcome.status).json({
          error: outcome.error,
          registrationLocked: outcome.status === 403,
        });
      }
      existing = outcome.profile;
      if (outcome.kind === 'first_user') {
        isFirstUserCreated = true;
        firstUserOrgId = outcome.orgId;
      }
    } else {
      if (getSyncState('registration_locked') !== '1') {
        setSyncState('registration_locked', '1');
      }
      // Check whether a pre-registered teacher email matches an existing student row
      let matchingActiveTeacher: typeof teachers.$inferSelect | null = null;
      if (existing.role === 'student' && (!expectedRole || expectedRole === 'teacher')) {
        const [teacherMatch] = await db
          .select()
          .from(teachers)
          .where(
            and(
              eq(teachers.organizationId, org.id),
              sql`lower(${teachers.email}) = ${normalizedEmail}`
            )
          )
          .limit(1);
        if (teacherMatch && teacherMatch.isActive) {
          matchingActiveTeacher = teacherMatch;
        }
      }
      const effectiveExistingRole = matchingActiveTeacher ? 'teacher' : existing.role;

      // Enforce portal role separation BEFORE mutating uid or leaking login-code requirement
      if (expectedRole && effectiveExistingRole !== expectedRole) {
        await recordSecurityEvent({
          organizationId: org.id,
          userId: existing.id,
          email: normalizedEmail,
          eventType: 'login_failed',
          severity: 'warning',
          req,
          details: {
            method: 'google',
            reason: 'role_portal_mismatch',
            expectedRole,
            actualRole: effectiveExistingRole,
          },
        });
        return res.status(403).json({
          error: `This Google account is not authorized for the ${formatPortalRoleLabel(expectedRole)} portal. Please go back and select your assigned portal.`,
          wrongPortal: true,
        });
      }

      // Prevent additional Admins from bypassing their required unique login verification code via Google
      if (existing.role === 'admin' && !existing.isSuperAdmin) {
        await recordSecurityEvent({
          organizationId: org.id,
          userId: existing.id,
          email: normalizedEmail,
          eventType: 'admin_login_code_failed',
          severity: 'warning',
          req,
          details: { method: 'google', reason: 'login_code_required' },
        });
        return res.status(403).json({
          error:
            'Additional Admin accounts must sign in with Gmail, password, and their unique login verification code.',
          requiresLoginCode: true,
        });
      }
      if (existing.uid !== verified.uid) {
        await db
          .update(userProfiles)
          .set({ uid: verified.uid, updatedAt: new Date() })
          .where(eq(userProfiles.id, existing.id));
      }
      if (existing.role === 'student' && matchingActiveTeacher) {
        const teacherMatch = matchingActiveTeacher;
        await db
          .update(userProfiles)
          .set({ role: 'teacher', updatedAt: new Date() })
          .where(eq(userProfiles.id, existing.id));
        await db
          .update(organizationMembers)
          .set({ role: 'teacher' })
          .where(
            and(
              eq(organizationMembers.organizationId, org.id),
              eq(organizationMembers.userId, existing.id)
            )
          );
        await db
          .update(teachers)
          .set({ userId: existing.id, updatedAt: new Date() })
          .where(eq(teachers.id, teacherMatch.id));
        existing = { ...existing, role: 'teacher' };
      }
    }

    if (isFirstUserCreated) {
      await seedDemoDataset(firstUserOrgId, existing.id, existing.fullName);
      await logActivity({
        organizationId: firstUserOrgId,
        userId: existing.id,
        userName: existing.fullName,
        action: 'Super Admin registered',
        entityType: 'user',
        entityId: existing.id,
        referenceText: normalizedEmail,
        result: 'Success',
      });
      await recordSecurityEvent({
        organizationId: firstUserOrgId,
        userId: existing.id,
        email: normalizedEmail,
        eventType: 'super_admin_initialized',
        severity: 'info',
        req,
        details: { role: 'admin', isSuperAdmin: true, method: 'google' },
      });
    }

    if (!existing.isActive) {
      return res.status(403).json({ error: 'Account is deactivated' });
    }

    const authUser = await resolveAuthUser(existing.id);
    if (!authUser) {
      return res.status(403).json({ error: 'Account or teacher profile is deactivated' });
    }
    if (expectedRole && authUser.role !== expectedRole) {
      return res.status(403).json({
        error: `This Google account is not authorized for the ${formatPortalRoleLabel(expectedRole)} portal. Please go back and select your assigned portal.`,
        wrongPortal: true,
      });
    }

    await clearLoginAttempts(buildLockoutKey(normalizedEmail, req));
    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: 'login_success',
      severity: 'info',
      req,
      details: { method: 'google', role: authUser.role },
    });

    const token = signSessionToken({
      userId: authUser.id,
      uid: authUser.uid,
      role: authUser.role,
      organizationId: authUser.organizationId,
      tokenVersion: authUser.tokenVersion,
    });
    setSessionCookie(req, res, token);

    try {
      if (authUser.role === 'admin' && !getSyncState('migrated_at')) {
        await migrateExistingSqliteToFirestore(firebaseCaller);
      } else {
        await syncPendingChangesToFirestore(firebaseCaller);
      }
    } catch (syncErr) {
      console.warn(
        'Firestore sync skipped during Google sign-in:',
        syncErr instanceof Error ? syncErr.message : 'Unknown error'
      );
    }

    res.json({ token, user: authUser });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Google login error:', err);
    res.status(500).json({ error: 'Google sign-in failed on the server' });
  }
});

router.post('/password-reset/request', authSensitiveLimiter, async (req, res) => {
  try {
    const { email } = req.body || {};
    const normalizedEmail = parseEmail(email, true);
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);

    const org = await ensureDefaultOrganization();
    if (profile) {
      const rawToken = crypto.randomBytes(4).toString('hex').toUpperCase();
      const tokenHash = sha256(rawToken);
      const expiresAt = new Date(Date.now() + 1000 * 60 * 30);
      await db
        .update(userProfiles)
        .set({ resetTokenHash: tokenHash, resetTokenExpiresAt: expiresAt })
        .where(eq(userProfiles.id, profile.id));

      await createNotification({
        organizationId: org.id,
        type: 'general',
        title: 'Password reset requested',
        message: `Password reset requested for ${normalizedEmail}. Admin can approve or issue a reset code in Teachers / Settings.`,
      });
    }

    await recordSecurityEvent({
      organizationId: org.id,
      userId: profile?.id ?? null,
      email: normalizedEmail,
      eventType: 'password_reset_requested',
      severity: 'info',
      req,
    });

    // Never reveal whether an email exists or leak reset codes unauthenticated
    res.json({
      message:
        'If an account matches that email, a password reset request has been logged for your organization administrator.',
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Password reset request error:', err);
    res.status(500).json({ error: 'Failed to process password reset request' });
  }
});

router.post(
  '/password-reset/admin-issue',
  requireAuth,
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const { email } = req.body || {};
      const normalizedEmail = parseEmail(email, true);
      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.email, normalizedEmail))
        .limit(1);
      if (!profile) {
        return res.status(404).json({ error: 'User account not found' });
      }
      if (profile.isSuperAdmin && profile.id !== req.authUser!.id) {
        await recordSecurityEvent({
          organizationId: req.authUser!.organizationId,
          userId: req.authUser!.id,
          email: req.authUser!.email,
          eventType: 'privilege_escalation_attempt',
          severity: 'critical',
          req,
          details: { action: 'password_reset_admin_issue_super_admin', targetUserId: profile.id },
        });
        return res.status(403).json({
          error: 'Cannot issue a password reset code for the permanent Super Admin account.',
        });
      }
      if (!req.authUser!.isSuperAdmin && profile.role === 'admin') {
        await recordSecurityEvent({
          organizationId: req.authUser!.organizationId,
          userId: req.authUser!.id,
          email: req.authUser!.email,
          eventType: 'privilege_escalation_attempt',
          severity: 'warning',
          req,
          details: { action: 'password_reset_admin_issue_admin', targetUserId: profile.id },
        });
        return res.status(403).json({
          error: 'Only the Super Admin can reset credentials for Admin accounts.',
        });
      }
      const [targetMembership] = await db
        .select({ id: organizationMembers.id })
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.userId, profile.id),
            eq(organizationMembers.organizationId, req.authUser!.organizationId)
          )
        )
        .limit(1);
      if (!targetMembership) {
        return res.status(404).json({ error: 'User account not found' });
      }
      const resetCode = crypto.randomBytes(4).toString('hex').toUpperCase();
      await db
        .update(userProfiles)
        .set({
          resetTokenHash: sha256(resetCode),
          resetTokenExpiresAt: new Date(Date.now() + 1000 * 60 * 30),
        })
        .where(eq(userProfiles.id, profile.id));

      await logActivity({
        organizationId: req.authUser!.organizationId,
        userId: req.authUser!.id,
        userName: req.authUser!.fullName,
        action: 'Password reset code issued',
        entityType: 'user',
        entityId: profile.id,
        referenceText: normalizedEmail,
        result: 'Success',
      });

      res.json({ resetCode, expiresInMinutes: 30 });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Admin issue reset error:', err);
      res.status(500).json({ error: 'Failed to issue reset code' });
    }
  }
);

router.post('/password-reset/confirm', authSensitiveLimiter, async (req, res) => {
  try {
    const { email, resetCode, newPassword } = req.body || {};
    if (!email || !resetCode || !newPassword) {
      return res.status(400).json({ error: 'Email, reset code, and new password are required' });
    }
    const normalizedEmail = parseEmail(email, true);
    const validPassword = validatePasswordStrength(newPassword, 'New password');
    const cleanCode = sanitizeText(resetCode, 32, { stripTags: true }).toUpperCase();
    const lockoutKey = `reset:${buildLockoutKey(normalizedEmail, req)}`;
    const lockout = await checkLoginLockout(lockoutKey);
    if (lockout.locked) {
      res.setHeader('Retry-After', String(lockout.retryAfterSeconds));
      return res.status(429).json({
        error: 'Too many failed reset attempts. Please wait 15 minutes before trying again.',
        retryAfterSeconds: lockout.retryAfterSeconds,
      });
    }

    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);

    if (
      !profile ||
      !profile.resetTokenHash ||
      !profile.resetTokenExpiresAt ||
      profile.resetTokenExpiresAt.getTime() < Date.now()
    ) {
      await recordFailedLoginAttempt({
        identifierKey: lockoutKey,
        email: normalizedEmail,
        userId: profile?.id ?? null,
        req,
        reason: 'invalid_or_expired_reset_code',
      });
      return res.status(400).json({ error: 'Invalid or expired reset code' });
    }

    const expectedBuf = Buffer.from(profile.resetTokenHash, 'hex');
    const providedBuf = Buffer.from(sha256(cleanCode), 'hex');
    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      await recordFailedLoginAttempt({
        identifierKey: lockoutKey,
        email: normalizedEmail,
        userId: profile.id,
        req,
        reason: 'reset_code_mismatch',
      });
      return res.status(400).json({ error: 'Invalid or expired reset code' });
    }

    const { hash, salt } = hashPassword(validPassword);
    await db
      .update(userProfiles)
      .set({
        passwordHash: hash,
        passwordSalt: salt,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        tokenVersion: (profile.tokenVersion ?? 1) + 1,
        updatedAt: new Date(),
      })
      .where(eq(userProfiles.id, profile.id));

    await clearLoginAttempts(lockoutKey);
    await clearLoginAttempts(buildLockoutKey(normalizedEmail, req));
    await recordSecurityEvent({
      userId: profile.id,
      email: normalizedEmail,
      eventType: 'password_reset_completed',
      severity: 'info',
      req,
    });

    res.json({ message: 'Password updated successfully. You can now sign in.' });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Password reset confirm error:', err);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// WebAuthn Passkeys (Device fingerprint / Face ID)
router.post('/passkey/register-challenge', passkeyActionLimiter, requireAuth, async (req: AuthRequest, res) => {
  if (req.authUser!.role === 'admin' && !req.authUser!.isSuperAdmin) {
    return res.status(403).json({
      error:
        'Additional Admin accounts must sign in using Gmail, password, and their unique login verification code.',
    });
  }
  cleanExpiredChallenges();
  const { rpId, rpName, expectedOrigins } = resolveWebAuthnRpConfig(req);
  const [profile] = await db
    .select({ passkeyCredentials: userProfiles.passkeyCredentials })
    .from(userProfiles)
    .where(eq(userProfiles.id, req.authUser!.id))
    .limit(1);

  const existingPasskeys = Array.isArray(profile?.passkeyCredentials)
    ? profile.passkeyCredentials
    : [];

  const challenge = crypto.randomBytes(32).toString('base64url');
  const challengeId = crypto.randomBytes(12).toString('hex');
  passkeyChallenges.set(challengeId, {
    challenge,
    userId: req.authUser!.id,
    rpId,
    expectedOrigins,
    exp: Date.now() + 1000 * 60 * 5,
  });
  res.json({
    challengeId,
    challenge,
    rp: {
      id: rpId,
      name: rpName,
    },
    user: {
      id: Buffer.from(req.authUser!.uid).toString('base64url'),
      name: req.authUser!.email,
      displayName: req.authUser!.fullName,
    },
    excludeCredentials: existingPasskeys.map((c) => ({
      id: c.id,
      type: 'public-key' as const,
    })),
  });
});

router.post('/passkey/register', passkeyActionLimiter, requireAuth, async (req: AuthRequest, res) => {
  try {
    const { challengeId, credentialId, clientDataJSON, publicKey, label } = req.body || {};
    if (
      typeof challengeId !== 'string' ||
      typeof credentialId !== 'string' ||
      typeof clientDataJSON !== 'string' ||
      typeof publicKey !== 'string' ||
      !credentialId.trim() ||
      !clientDataJSON.trim() ||
      !publicKey.trim()
    ) {
      return res.status(400).json({ error: 'Incomplete passkey registration payload' });
    }

    const entry = passkeyChallenges.get(challengeId);
    if (!entry || entry.userId !== req.authUser!.id || entry.exp < Date.now()) {
      return res.status(400).json({ error: 'Passkey registration challenge expired' });
    }
    passkeyChallenges.delete(challengeId);

    const clientData = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
    if (clientData.challenge !== entry.challenge || clientData.type !== 'webauthn.create') {
      return res.status(400).json({ error: 'Invalid WebAuthn challenge response' });
    }
    if (!isOriginAllowedForWebAuthn(clientData.origin, entry.rpId, entry.expectedOrigins)) {
      return res.status(400).json({ error: 'WebAuthn origin mismatch for passkey registration' });
    }

    const rawCredBuf = Buffer.from(credentialId, 'base64url');
    const rawAttestationBuf = Buffer.from(publicKey, 'base64url');
    if (rawCredBuf.length < 8 || rawAttestationBuf.length < 16) {
      return res.status(400).json({ error: 'Invalid WebAuthn attestation credential payload' });
    }

    const cleanLabel = sanitizeText(label || 'Device Passkey', 80) || 'Device Passkey';
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.id, req.authUser!.id))
      .limit(1);

    const existing = Array.isArray(profile?.passkeyCredentials) ? profile.passkeyCredentials : [];
    const updated = [
      ...existing.filter((p) => p.id !== credentialId),
      {
        id: credentialId,
        label: cleanLabel,
        publicKey,
        createdAt: new Date().toISOString(),
      },
    ];

    await db
      .update(userProfiles)
      .set({ passkeyCredentials: updated, updatedAt: new Date() })
      .where(eq(userProfiles.id, req.authUser!.id));

    await logActivity({
      organizationId: req.authUser!.organizationId,
      userId: req.authUser!.id,
      userName: req.authUser!.fullName,
      action: 'Device passkey enrolled',
      entityType: 'user',
      entityId: req.authUser!.id,
      referenceText: cleanLabel,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: req.authUser!.organizationId,
      userId: req.authUser!.id,
      email: req.authUser!.email,
      eventType: 'passkey_enrolled',
      severity: 'info',
      req,
      details: { label: cleanLabel },
    });

    res.json({ passkeys: updated });
  } catch (err) {
    console.error('Passkey register error:', err);
    res.status(400).json({ error: 'Failed to register device passkey' });
  }
});

router.post('/passkey/login-challenge', authSensitiveLimiter, async (req, res) => {
  try {
    cleanExpiredChallenges();
    const { email } = req.body || {};
    const expectedRole = parseExpectedRole(req.body?.expectedRole);
    const normalizedEmail = parseEmail(email, true);
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);

    if (!profile || (expectedRole && profile.role !== expectedRole)) {
      return res.status(404).json({ error: 'No passkeys registered for this account' });
    }
    if (!profile.isActive) {
      return res.status(403).json({ error: 'Account has been deactivated' });
    }
    if (!Array.isArray(profile.passkeyCredentials) || profile.passkeyCredentials.length === 0) {
      return res.status(404).json({ error: 'No passkeys registered for this account' });
    }

    const { rpId, expectedOrigins } = resolveWebAuthnRpConfig(req);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = crypto.randomBytes(12).toString('hex');
    passkeyChallenges.set(challengeId, {
      challenge,
      userId: profile.id,
      email: normalizedEmail,
      ...(expectedRole ? { expectedRole } : {}),
      rpId,
      expectedOrigins,
      exp: Date.now() + 1000 * 60 * 5,
    });

    res.json({
      challengeId,
      challenge,
      rpId,
      allowCredentials: profile.passkeyCredentials.map((c) => ({
        id: c.id,
        type: 'public-key' as const,
      })),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Passkey login-challenge error:', err);
    res.status(500).json({ error: 'Failed to start passkey sign-in' });
  }
});

router.post('/passkey/verify', authLoginLimiter, async (req, res) => {
  try {
    const { challengeId, credentialId, clientDataJSON, authenticatorData, signature } = req.body || {};
    if (
      typeof challengeId !== 'string' ||
      typeof credentialId !== 'string' ||
      typeof clientDataJSON !== 'string' ||
      typeof authenticatorData !== 'string' ||
      typeof signature !== 'string' ||
      !credentialId.trim() ||
      !clientDataJSON.trim() ||
      !authenticatorData.trim() ||
      !signature.trim()
    ) {
      return res.status(400).json({ error: 'Incomplete passkey assertion payload' });
    }

    const entry = passkeyChallenges.get(challengeId);
    if (!entry || !entry.userId || entry.exp < Date.now()) {
      return res.status(400).json({ error: 'Passkey challenge expired' });
    }
    passkeyChallenges.delete(challengeId);

    const lockoutKey = buildLockoutKey(entry.email || '', req);
    const lockout = await checkLoginLockout(lockoutKey);
    if (lockout.locked) {
      res.setHeader('Retry-After', String(lockout.retryAfterSeconds));
      return res.status(429).json({
        error: 'Too many failed sign-in attempts. Account temporarily locked for 15 minutes.',
        retryAfterSeconds: lockout.retryAfterSeconds,
      });
    }

    const clientData = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
    if (clientData.challenge !== entry.challenge || clientData.type !== 'webauthn.get') {
      await recordFailedLoginAttempt({
        identifierKey: lockoutKey,
        email: entry.email || '',
        userId: entry.userId,
        req,
        reason: 'passkey_challenge_mismatch',
      });
      return res.status(400).json({ error: 'Passkey verification failed' });
    }
    if (!isOriginAllowedForWebAuthn(clientData.origin, entry.rpId, entry.expectedOrigins)) {
      return res.status(400).json({ error: 'WebAuthn origin mismatch during passkey sign-in' });
    }

    const authDataBuf = Buffer.from(authenticatorData, 'base64url');
    const signatureBuf = Buffer.from(signature, 'base64url');
    if (authDataBuf.length < 37 || signatureBuf.length < 8) {
      return res.status(400).json({ error: 'Invalid authenticator assertion data' });
    }
    const expectedRpIdHash = crypto.createHash('sha256').update(entry.rpId).digest();
    const actualRpIdHash = authDataBuf.subarray(0, 32);
    if (!crypto.timingSafeEqual(expectedRpIdHash, actualRpIdHash)) {
      return res.status(400).json({ error: 'Passkey Relying Party ID verification failed' });
    }
    const flags = authDataBuf[32];
    const userPresent = (flags & 0x01) !== 0;
    if (!userPresent) {
      return res.status(400).json({ error: 'Passkey user presence check failed' });
    }

    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.id, entry.userId))
      .limit(1);

    if (!profile || !profile.isActive) {
      return res.status(401).json({ error: 'Account unavailable' });
    }
    if (entry.expectedRole && profile.role !== entry.expectedRole) {
      return res.status(403).json({
        error: `This account is not authorized for the ${formatPortalRoleLabel(entry.expectedRole)} portal. Please go back and select your assigned portal.`,
        wrongPortal: true,
      });
    }
    if (profile.role === 'admin' && !profile.isSuperAdmin) {
      return res.status(403).json({
        error:
          'Additional Admin accounts must sign in using Gmail, password, and their unique login verification code.',
      });
    }

    const matched = (profile.passkeyCredentials || []).find((c) => c.id === credentialId);
    if (!matched) {
      await recordFailedLoginAttempt({
        identifierKey: lockoutKey,
        email: profile.email,
        userId: profile.id,
        req,
        reason: 'unrecognized_passkey_credential',
      });
      return res.status(401).json({ error: 'Unrecognized passkey credential' });
    }

    const authUser = await resolveAuthUser(profile.id);
    if (!authUser) return res.status(401).json({ error: 'Profile unavailable' });

    await clearLoginAttempts(lockoutKey);
    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: 'passkey_login_success',
      severity: 'info',
      req,
    });

    const token = signSessionToken({
      userId: authUser.id,
      uid: authUser.uid,
      role: authUser.role,
      organizationId: authUser.organizationId,
      tokenVersion: authUser.tokenVersion,
    });
    setSessionCookie(req, res, token);

    res.json({ token, user: authUser });
  } catch (err) {
    console.error('Passkey verify error:', err);
    res.status(400).json({ error: 'Passkey verification failed' });
  }
});

router.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, req.authUser!.organizationId))
      .limit(1);

    const [profile] = await db
      .select({
        passkeyCredentials: userProfiles.passkeyCredentials,
        createdAt: userProfiles.createdAt,
      })
      .from(userProfiles)
      .where(eq(userProfiles.id, req.authUser!.id))
      .limit(1);

    res.json({
      user: req.authUser,
      organization: org,
      passkeys: profile?.passkeyCredentials || [],
    });
  } catch (err) {
    console.error('Auth me error:', err);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

router.patch('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { fullName, currentPassword, newPassword } = req.body || {};
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    const cleanName = fullName !== undefined ? sanitizeText(fullName, 120) : '';
    if (fullName !== undefined && !cleanName) {
      return res.status(400).json({ error: 'Full name cannot be empty' });
    }
    if (cleanName) {
      updates.fullName = cleanName;
    }

    let passwordRotated = false;
    if (newPassword) {
      const validNewPassword = validatePasswordStrength(newPassword, 'New password');
      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.id, req.authUser!.id))
        .limit(1);
      if (profile?.passwordHash && profile?.passwordSalt) {
        if (
          typeof currentPassword !== 'string' ||
          !currentPassword ||
          !verifyPassword(currentPassword, profile.passwordHash, profile.passwordSalt)
        ) {
          return res.status(400).json({ error: 'Current password is incorrect' });
        }
      }
      const { hash, salt } = hashPassword(validNewPassword);
      updates.passwordHash = hash;
      updates.passwordSalt = salt;
      updates.tokenVersion = (profile?.tokenVersion ?? 1) + 1;
      passwordRotated = true;
    }

    await db
      .update(userProfiles)
      .set(updates)
      .where(eq(userProfiles.id, req.authUser!.id));

    if (cleanName && req.authUser!.teacherId) {
      await db
        .update(teachers)
        .set({ fullName: cleanName, updatedAt: new Date() })
        .where(eq(teachers.id, req.authUser!.teacherId));
    }

    const updated = await resolveAuthUser(req.authUser!.id);
    if (!updated) {
      return res.status(401).json({ error: 'Account unavailable' });
    }

    let freshToken: string | undefined;
    if (passwordRotated) {
      revokeSessionToken(req);
      freshToken = signSessionToken({
        userId: updated.id,
        uid: updated.uid,
        role: updated.role,
        organizationId: updated.organizationId,
        tokenVersion: updated.tokenVersion,
      });
      setSessionCookie(req, res, freshToken);
      await recordSecurityEvent({
        organizationId: updated.organizationId,
        userId: updated.id,
        email: updated.email,
        eventType: 'password_changed',
        severity: 'info',
        req,
      });
    }

    res.json({ user: updated, ...(freshToken ? { token: freshToken } : {}) });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

router.post('/logout', (req, res) => {
  revokeSessionToken(req);
  clearSessionCookie(req, res);
  void recordSecurityEvent({
    eventType: 'logout',
    severity: 'info',
    req,
  });
  res.json({ ok: true });
});

export default router;
