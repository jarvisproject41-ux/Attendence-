import crypto from 'node:crypto';
import { type Request, Router } from 'express';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { db, getSyncState } from '../../db/index.ts';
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
import { createNotification, generateCode, logActivity } from '../helpers.ts';
import { getPublicBrandingSync } from './brandingRoutes.ts';
import {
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
  parseEnum,
  parseRequiredText,
  sanitizeText,
  ValidationError,
  validatePasswordStrength,
} from '../security/validation.ts';

const router = Router();
const passkeyChallenges = new Map<
  string,
  {
    challenge: string;
    userId?: number;
    email?: string;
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

router.get('/bootstrap-status', async (_req, res) => {
  try {
    const org = await ensureDefaultOrganization();
    const [{ value: adminCount }] = await db
      .select({ value: count() })
      .from(userProfiles)
      .where(eq(userProfiles.role, 'admin'));
    res.json({
      hasAdmin: Number(adminCount) > 0,
      adminRegistrationCodeConfigured: Boolean(process.env.ADMIN_REGISTRATION_CODE?.trim()),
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
    const {
      email,
      password,
      fullName,
      role: requestedRole,
      organizationName,
      adminCode,
    } = req.body || {};
    const normalizedEmail = parseEmail(email, true);
    const cleanName = parseRequiredText(fullName, 'Full name', 120);
    const validPassword = validatePasswordStrength(password, 'Password');
    const parsedRole =
      requestedRole !== undefined && requestedRole !== null && requestedRole !== ''
        ? parseEnum(requestedRole, ['admin', 'teacher', 'student'] as const, 'role')
        : 'student';

    const existing = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({
        error: 'An account with this email already exists. Please sign in with your password or Google.',
      });
    }

    const org = await ensureDefaultOrganization();
    const [{ value: adminCount }] = await db
      .select({ value: count() })
      .from(userProfiles)
      .where(eq(userProfiles.role, 'admin'));

    const isFirstAdmin = Number(adminCount) === 0;
    let assignedRole: 'admin' | 'teacher' | 'student' = 'student';
    let existingTeacherId: number | null = null;

    if (isFirstAdmin) {
      assignedRole = 'admin';
      const cleanOrgName = sanitizeText(organizationName, 140);
      if (cleanOrgName) {
        await db
          .update(organizations)
          .set({ name: cleanOrgName, updatedAt: new Date() })
          .where(eq(organizations.id, org.id));
      }
    } else if (parsedRole === 'admin') {
      const adminRegLockoutKey = `admin_reg:${buildLockoutKey(normalizedEmail, req)}`;
      const lockout = await checkLoginLockout(adminRegLockoutKey);
      if (lockout.locked) {
        const waitMinutes = Math.max(1, Math.ceil(lockout.retryAfterSeconds / 60));
        res.setHeader('Retry-After', String(lockout.retryAfterSeconds));
        return res.status(429).json({
          error: `Too many failed Admin registration attempts. Please wait ${waitMinutes} minute(s) before trying again.`,
          retryAfterSeconds: lockout.retryAfterSeconds,
        });
      }

      const configuredAdminCode = process.env.ADMIN_REGISTRATION_CODE?.trim() || '';
      if (!configuredAdminCode) {
        await recordSecurityEvent({
          organizationId: org.id,
          email: normalizedEmail,
          eventType: 'privilege_escalation_attempt',
          severity: 'warning',
          req,
          details: { requestedRole: 'admin', reason: 'admin_registration_code_not_configured' },
        });
        return res.status(403).json({
          error:
            'Additional Admin registration is disabled until ADMIN_REGISTRATION_CODE is configured on the server.',
        });
      }

      const providedCode = typeof adminCode === 'string' ? adminCode.trim() : '';
      const expectedBuf = Buffer.from(sha256(configuredAdminCode), 'hex');
      const providedBuf = Buffer.from(sha256(providedCode), 'hex');
      const codeMatches =
        providedCode.length > 0 &&
        expectedBuf.length === providedBuf.length &&
        crypto.timingSafeEqual(expectedBuf, providedBuf);

      if (!codeMatches) {
        await recordFailedLoginAttempt({
          identifierKey: adminRegLockoutKey,
          email: normalizedEmail,
          organizationId: org.id,
          req,
          reason: 'invalid_admin_registration_code',
        });
        await recordSecurityEvent({
          organizationId: org.id,
          email: normalizedEmail,
          eventType: 'privilege_escalation_attempt',
          severity: 'warning',
          req,
          details: { requestedRole: 'admin', reason: 'invalid_admin_registration_code' },
        });
        return res.status(403).json({
          error: 'Valid Admin registration code is required to create an Administrator account.',
        });
      }

      await clearLoginAttempts(adminRegLockoutKey);
      assignedRole = 'admin';
    } else if (parsedRole === 'teacher') {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(and(eq(teachers.organizationId, org.id), eq(teachers.email, normalizedEmail)))
        .limit(1);

      if (teacherRow) {
        if (!teacherRow.isActive) {
          return res.status(403).json({
            error: 'This teacher account is deactivated. Please contact your Administrator.',
          });
        }
        existingTeacherId = teacherRow.id;
      }
      assignedRole = 'teacher';
    } else {
      assignedRole = 'student';
    }

    const { hash, salt } = hashPassword(validPassword);
    const uid = `local_${crypto.randomBytes(12).toString('hex')}`;

    const [created] = await db
      .insert(userProfiles)
      .values({
        uid,
        email: normalizedEmail,
        fullName: cleanName,
        role: assignedRole,
        passwordHash: hash,
        passwordSalt: salt,
        tokenVersion: 1,
        isActive: true,
      })
      .returning();

    await db
      .insert(organizationMembers)
      .values({
        organizationId: org.id,
        userId: created.id,
        role: assignedRole,
        status: 'active',
      })
      .onConflictDoNothing();

    if (assignedRole === 'teacher') {
      if (existingTeacherId) {
        await db
          .update(teachers)
          .set({ userId: created.id, updatedAt: new Date() })
          .where(eq(teachers.id, existingTeacherId));
      } else {
        await db.insert(teachers).values({
          organizationId: org.id,
          userId: created.id,
          teacherCode: generateCode('TCH'),
          fullName: cleanName,
          email: normalizedEmail,
          subjectsList: [],
          canMarkAttendance: true,
          canScanQr: true,
          canManualVerify: true,
          isActive: true,
          isDemo: false,
        });
      }
    } else if (assignedRole === 'student') {
      await db
        .update(students)
        .set({ userId: created.id, updatedAt: new Date() })
        .where(
          and(
            eq(students.organizationId, org.id),
            isNull(students.userId),
            sql`lower(${students.email}) = ${normalizedEmail}`
          )
        );
    }

    if (isFirstAdmin) {
      await seedDemoDataset(org.id, created.id, created.fullName);
    }

    await logActivity({
      organizationId: org.id,
      userId: created.id,
      userName: created.fullName,
      action: `${assignedRole === 'admin' ? 'Admin' : assignedRole === 'teacher' ? 'Teacher' : 'Student'} registered`,
      entityType: 'user',
      entityId: created.id,
      referenceText: normalizedEmail,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: org.id,
      userId: created.id,
      email: normalizedEmail,
      eventType: 'register_success',
      severity: 'info',
      req,
      details: { role: assignedRole },
    });

    const authUser = await resolveAuthUser(created.id);
    if (!authUser) {
      return res.status(403).json({
        error:
          assignedRole === 'teacher'
            ? 'Teacher profile is inactive or unavailable. Contact an Administrator.'
            : 'Unable to initialize user profile',
      });
    }
    const token = signSessionToken({
      userId: authUser.id,
      uid: authUser.uid,
      role: authUser.role,
      organizationId: authUser.organizationId,
      tokenVersion: authUser.tokenVersion,
    });
    setSessionCookie(req, res, token);

    res.status(201).json({ token, user: authUser });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

router.post('/login', authLoginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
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
      .where(eq(userProfiles.email, normalizedEmail))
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
      details: { method: 'password', role: authUser.role },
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
});

router.post('/google', authSensitiveLimiter, async (req, res) => {
  try {
    const { idToken } = req.body || {};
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

    const normalizedEmail = verified.email;
    const firebaseCaller: FirebaseCallerContext = {
      uid: verified.uid,
      email: normalizedEmail.trim().toLowerCase(),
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

    const [{ value: adminCount }] = await db
      .select({ value: count() })
      .from(userProfiles)
      .where(eq(userProfiles.role, 'admin'));

    let [existing] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);

    if (!existing) {
      let role: 'admin' | 'teacher' | 'student' = 'student';
      let matchedTeacherId: number | null = null;
      if (Number(adminCount) === 0 || normalizedEmail === 'aritrapatra7278@gmail.com') {
        role = 'admin';
      } else {
        const [teacherMatch] = await db
          .select()
          .from(teachers)
          .where(and(eq(teachers.organizationId, org.id), eq(teachers.email, normalizedEmail)))
          .limit(1);
        if (teacherMatch) {
          if (!teacherMatch.isActive) {
            return res.status(403).json({ error: 'This teacher account has been deactivated.' });
          }
          role = 'teacher';
          matchedTeacherId = teacherMatch.id;
        }
      }

      const [created] = await db
        .insert(userProfiles)
        .values({
          uid: verified.uid,
          email: normalizedEmail,
          fullName: sanitizeText(verified.name || normalizedEmail.split('@')[0], 120) || 'User',
          role,
          tokenVersion: 1,
          isActive: true,
        })
        .onConflictDoUpdate({
          target: userProfiles.uid,
          set: { email: normalizedEmail, updatedAt: new Date() },
        })
        .returning();
      existing = created;

      await db
        .insert(organizationMembers)
        .values({
          organizationId: org.id,
          userId: existing.id,
          role,
          status: 'active',
        })
        .onConflictDoNothing();

      if (matchedTeacherId) {
        await db
          .update(teachers)
          .set({ userId: existing.id, updatedAt: new Date() })
          .where(eq(teachers.id, matchedTeacherId));
      }

      if (role === 'admin') {
        await seedDemoDataset(org.id, existing.id, existing.fullName);
      }
    } else {
      if (existing.uid !== verified.uid) {
        await db
          .update(userProfiles)
          .set({ uid: verified.uid, updatedAt: new Date() })
          .where(eq(userProfiles.id, existing.id));
      }
      if (existing.role === 'student') {
        const [teacherMatch] = await db
          .select()
          .from(teachers)
          .where(and(eq(teachers.organizationId, org.id), eq(teachers.email, normalizedEmail)))
          .limit(1);
        if (teacherMatch && teacherMatch.isActive) {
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
    }

    if (!existing.isActive) {
      return res.status(403).json({ error: 'Account is deactivated' });
    }

    const authUser = await resolveAuthUser(existing.id);
    if (!authUser) {
      return res.status(403).json({ error: 'Account or teacher profile is deactivated' });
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
    const normalizedEmail = parseEmail(email, true);
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);

    if (!profile) {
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
