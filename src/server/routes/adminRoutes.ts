import crypto from 'node:crypto';
import { Router } from 'express';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db, getSqliteClient, getSyncState, setSyncState } from '../../db/index.ts';
import { organizationMembers, userProfiles } from '../../db/schema.ts';
import {
  type AuthRequest,
  generateAdminLoginCode,
  generateStrongPassword,
  hashLoginCodeLookup,
  hashPassword,
  requireAuth,
  requireSuperAdmin,
  validateAdminLoginCode,
} from '../auth.ts';
import { logActivity } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import { recordSecurityEvent } from '../security/securityEvents.ts';
import {
  parseEmail,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  validatePasswordStrength,
  ValidationError,
} from '../security/validation.ts';

const router = Router();

// Strictly enforce Super Admin authorization on every Manage Admins route
router.use(requireAuth, requireSuperAdmin);

interface SafeAdminSummary {
  id: number;
  fullName: string;
  email: string;
  role: 'admin';
  isSuperAdmin: boolean;
  isPermanent: boolean;
  isActive: boolean;
  requiresLoginCode: boolean;
  createdByUserId: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  if (typeof value === 'string' && value.trim()) return value;
  return new Date().toISOString();
}

function validateAdminPassword(raw: unknown): string {
  const valid = validatePasswordStrength(raw, 'Password');
  if (valid.length < 8) {
    throw new ValidationError('Admin password must be at least 8 characters');
  }
  return valid;
}

function allocateUniqueLoginCode(
  sqlite: ReturnType<typeof getSqliteClient>,
  requestedCode?: string | null,
  excludeUserId?: number
): { plainCode: string; lookupHash: string } {
  const existsStmt = excludeUserId
    ? sqlite.prepare(
        'SELECT id FROM user_profiles WHERE login_code_lookup_hash = ? AND id != ? LIMIT 1'
      )
    : sqlite.prepare('SELECT id FROM user_profiles WHERE login_code_lookup_hash = ? LIMIT 1');

  const isTaken = (lookupHash: string) =>
    Boolean(excludeUserId ? existsStmt.get(lookupHash, excludeUserId) : existsStmt.get(lookupHash));

  if (requestedCode) {
    const normalized = validateAdminLoginCode(requestedCode);
    const lookupHash = hashLoginCodeLookup(normalized);
    if (isTaken(lookupHash)) {
      throw new ValidationError(
        'That login verification code is already assigned to another Admin. Please choose a unique code.',
        409
      );
    }
    return { plainCode: normalized, lookupHash };
  }

  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = generateAdminLoginCode();
    const lookupHash = hashLoginCodeLookup(candidate);
    if (!isTaken(lookupHash)) {
      return { plainCode: candidate, lookupHash };
    }
  }
  throw new Error('Unable to generate a unique login verification code. Please retry.');
}

async function listOrgAdmins(organizationId: number): Promise<SafeAdminSummary[]> {
  const rows = await db
    .select({
      id: userProfiles.id,
      fullName: userProfiles.fullName,
      email: userProfiles.email,
      isSuperAdmin: userProfiles.isSuperAdmin,
      isActive: userProfiles.isActive,
      createdByUserId: userProfiles.createdByUserId,
      createdAt: userProfiles.createdAt,
      updatedAt: userProfiles.updatedAt,
    })
    .from(userProfiles)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.userId, userProfiles.id),
        eq(organizationMembers.organizationId, organizationId)
      )
    )
    .where(eq(userProfiles.role, 'admin'))
    .orderBy(desc(userProfiles.isSuperAdmin), asc(userProfiles.id));

  const nameById = new Map<number, string>();
  for (const r of rows) {
    nameById.set(r.id, r.fullName);
  }

  return rows.map((r) => {
    const isSuper = Boolean(r.isSuperAdmin);
    return {
      id: r.id,
      fullName: r.fullName,
      email: r.email,
      role: 'admin',
      isSuperAdmin: isSuper,
      isPermanent: isSuper,
      isActive: Boolean(r.isActive),
      requiresLoginCode: !isSuper,
      createdByUserId: r.createdByUserId ?? null,
      createdByName: r.createdByUserId ? nameById.get(r.createdByUserId) ?? null : null,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    };
  });
}

async function loadOrgAdminById(organizationId: number, adminId: number) {
  const [row] = await db
    .select({
      id: userProfiles.id,
      uid: userProfiles.uid,
      fullName: userProfiles.fullName,
      email: userProfiles.email,
      role: userProfiles.role,
      isSuperAdmin: userProfiles.isSuperAdmin,
      isActive: userProfiles.isActive,
      tokenVersion: userProfiles.tokenVersion,
      createdByUserId: userProfiles.createdByUserId,
      createdAt: userProfiles.createdAt,
      updatedAt: userProfiles.updatedAt,
    })
    .from(userProfiles)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.userId, userProfiles.id),
        eq(organizationMembers.organizationId, organizationId)
      )
    )
    .where(and(eq(userProfiles.id, adminId), eq(userProfiles.role, 'admin')))
    .limit(1);
  return row ?? null;
}

// GET /api/admins — list all Admin accounts (Super Admin + additional Admins) without secrets
router.get('/', async (req: AuthRequest, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const admins = await listOrgAdmins(req.authUser!.organizationId);
    res.json({ admins });
  } catch (err) {
    console.error('List admins error:', err);
    res.status(500).json({ error: 'Failed to load admin accounts' });
  }
});

// POST /api/admins — create a new additional Admin account with hashed password & unique login code
router.post('/', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const authUser = req.authUser!;
    const { fullName, email, password, loginCode } = req.body || {};

    const cleanName = parseRequiredText(fullName, 'Full name', 120);
    const normalizedEmail = parseEmail(email, true);

    const hasCustomPassword = typeof password === 'string' && password.length > 0;
    const plainPassword = hasCustomPassword
      ? validateAdminPassword(password)
      : generateStrongPassword(14);

    const hasCustomCode = typeof loginCode === 'string' && loginCode.trim().length > 0;
    const requestedCode = hasCustomCode ? loginCode : null;

    const { hash: passwordHash, salt: passwordSalt } = hashPassword(plainPassword);
    const uid = `local_admin_${crypto.randomBytes(12).toString('hex')}`;
    const sqlite = getSqliteClient();

    const created = sqlite.transaction(() => {
      const existingEmail = sqlite
        .prepare('SELECT id FROM user_profiles WHERE lower(email) = ? LIMIT 1')
        .get(normalizedEmail) as { id: number } | undefined;
      if (existingEmail) {
        throw new ValidationError(
          'An account with this email address already exists. Please use a different Gmail address.',
          409
        );
      }

      const { plainCode, lookupHash } = allocateUniqueLoginCode(sqlite, requestedCode);
      const { hash: loginCodeHash, salt: loginCodeSalt } = hashPassword(plainCode);
      const nowSec = Math.floor(Date.now() / 1000);

      const insertRes = sqlite
        .prepare(
          `INSERT INTO user_profiles (
             uid, email, full_name, role, is_super_admin,
             password_hash, password_salt,
             login_code_hash, login_code_salt, login_code_lookup_hash,
             created_by_user_id, passkey_credentials, token_version,
             is_active, is_demo, created_at, updated_at
           ) VALUES (?, ?, ?, 'admin', 0, ?, ?, ?, ?, ?, ?, '[]', 1, 1, 0, ?, ?)`
        )
        .run(
          uid,
          normalizedEmail,
          cleanName,
          passwordHash,
          passwordSalt,
          loginCodeHash,
          loginCodeSalt,
          lookupHash,
          authUser.id,
          nowSec,
          nowSec
        );
      const userId = Number(insertRes.lastInsertRowid);

      sqlite
        .prepare(
          `INSERT INTO organization_members (organization_id, user_id, role, status, created_at)
           VALUES (?, ?, 'admin', 'active', ?)`
        )
        .run(authUser.organizationId, userId, nowSec);

      return { userId, plainCode, nowSec };
    }).immediate();

    if (getSyncState('registration_locked') !== '1') {
      setSyncState('registration_locked', '1');
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Admin account created',
      entityType: 'user',
      entityId: created.userId,
      referenceText: normalizedEmail,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: 'admin_account_created',
      severity: 'info',
      req,
      details: {
        targetUserId: created.userId,
        targetEmail: normalizedEmail,
        customPassword: hasCustomPassword,
        customLoginCode: hasCustomCode,
      },
    });

    const summary: SafeAdminSummary = {
      id: created.userId,
      fullName: cleanName,
      email: normalizedEmail,
      role: 'admin',
      isSuperAdmin: false,
      isPermanent: false,
      isActive: true,
      requiresLoginCode: true,
      createdByUserId: authUser.id,
      createdByName: authUser.fullName,
      createdAt: toIso(created.nowSec),
      updatedAt: toIso(created.nowSec),
    };

    return res.status(201).json({
      admin: summary,
      credentials: {
        adminName: cleanName,
        loginId: normalizedEmail,
        password: plainPassword,
        loginCode: created.plainCode,
        mode: 'created' as const,
      },
    });
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    const msg = err instanceof Error ? err.message : '';
    if (/UNIQUE constraint failed/i.test(msg)) {
      if (msg.includes('login_code_lookup_hash')) {
        return res.status(409).json({
          error: 'That login verification code is already assigned to another Admin.',
        });
      }
      return res.status(409).json({
        error: 'An account with this email address already exists.',
      });
    }
    console.error('Create admin error:', err);
    return res.status(500).json({ error: 'Failed to create admin account' });
  }
});

// PATCH /api/admins/:id — update display name or activate/deactivate an additional Admin
router.patch('/:id', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const authUser = req.authUser!;
    const adminId = parsePositiveInt(req.params.id, 'admin ID');
    const target = await loadOrgAdminById(authUser.organizationId, adminId);

    if (!target) {
      return res.status(404).json({ error: 'Admin account not found' });
    }
    if (target.isSuperAdmin) {
      await recordSecurityEvent({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        email: authUser.email,
        eventType: 'privilege_escalation_attempt',
        severity: 'critical',
        req,
        details: { action: 'modify_permanent_super_admin', targetUserId: target.id },
      });
      return res.status(403).json({
        error: 'The permanent Super Admin account cannot be modified or deactivated here.',
      });
    }
    if (target.id === authUser.id) {
      return res.status(403).json({ error: 'You cannot deactivate your own account.' });
    }

    const { fullName, isActive } = req.body || {};
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    let nextName = target.fullName;
    let nextActive = Boolean(target.isActive);
    let statusChanged = false;

    if (fullName !== undefined) {
      const cleanName = sanitizeText(fullName, 120);
      if (!cleanName) {
        return res.status(400).json({ error: 'Full name cannot be empty' });
      }
      updates.fullName = cleanName;
      nextName = cleanName;
    }

    if (typeof isActive === 'boolean' && isActive !== Boolean(target.isActive)) {
      updates.isActive = isActive;
      // Bump token version so any active sessions are revoked immediately on status change
      updates.tokenVersion = (target.tokenVersion ?? 1) + 1;
      nextActive = isActive;
      statusChanged = true;
    }

    if (Object.keys(updates).length === 1) {
      return res.status(400).json({ error: 'No valid changes provided' });
    }

    await db
      .update(userProfiles)
      .set(updates)
      .where(
        and(
          eq(userProfiles.id, target.id),
          eq(userProfiles.role, 'admin'),
          eq(userProfiles.isSuperAdmin, false)
        )
      );

    if (statusChanged) {
      await db
        .update(organizationMembers)
        .set({ status: nextActive ? 'active' : 'inactive' })
        .where(
          and(
            eq(organizationMembers.organizationId, authUser.organizationId),
            eq(organizationMembers.userId, target.id)
          )
        );
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: statusChanged
        ? nextActive
          ? 'Admin account activated'
          : 'Admin account deactivated'
        : 'Admin account updated',
      entityType: 'user',
      entityId: target.id,
      referenceText: target.email,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: statusChanged
        ? nextActive
          ? 'admin_account_activated'
          : 'admin_account_deactivated'
        : 'admin_account_updated',
      severity: 'info',
      req,
      details: { targetUserId: target.id, targetEmail: target.email, isActive: nextActive },
    });

    const admins = await listOrgAdmins(authUser.organizationId);
    const updated = admins.find((a) => a.id === target.id) ?? {
      id: target.id,
      fullName: nextName,
      email: target.email,
      role: 'admin' as const,
      isSuperAdmin: false,
      isPermanent: false,
      isActive: nextActive,
      requiresLoginCode: true,
      createdByUserId: target.createdByUserId ?? null,
      createdByName: null,
      createdAt: toIso(target.createdAt),
      updatedAt: new Date().toISOString(),
    };

    return res.json({ admin: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update admin error:', err);
    return res.status(500).json({ error: 'Failed to update admin account' });
  }
});

// POST /api/admins/:id/credentials — regenerate or set new password and/or login code
router.post('/:id/credentials', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const authUser = req.authUser!;
    const adminId = parsePositiveInt(req.params.id, 'admin ID');
    const target = await loadOrgAdminById(authUser.organizationId, adminId);

    if (!target) {
      return res.status(404).json({ error: 'Admin account not found' });
    }
    if (target.isSuperAdmin || target.id === authUser.id) {
      await recordSecurityEvent({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        email: authUser.email,
        eventType: 'privilege_escalation_attempt',
        severity: 'critical',
        req,
        details: { action: 'rotate_super_admin_credentials', targetUserId: target.id },
      });
      return res.status(403).json({
        error: 'The permanent Super Admin credentials cannot be rotated from Manage Admins.',
      });
    }

    const { password, loginCode, rotatePassword, rotateLoginCode } = req.body || {};
    const hasCustomPassword = typeof password === 'string' && password.length > 0;
    const hasCustomCode = typeof loginCode === 'string' && loginCode.trim().length > 0;
    const defaultBoth =
      !hasCustomPassword &&
      !hasCustomCode &&
      rotatePassword === undefined &&
      rotateLoginCode === undefined;

    const shouldUpdatePassword = defaultBoth || hasCustomPassword || rotatePassword === true;
    const shouldUpdateCode = defaultBoth || hasCustomCode || rotateLoginCode === true;

    if (!shouldUpdatePassword && !shouldUpdateCode) {
      return res.status(400).json({
        error: 'Choose to regenerate or set at least a password or a login verification code.',
      });
    }

    const newPlainPassword = shouldUpdatePassword
      ? hasCustomPassword
        ? validateAdminPassword(password)
        : generateStrongPassword(14)
      : null;

    const sqlite = getSqliteClient();
    const { newPlainCode } = sqlite.transaction(() => {
      const nowSec = Math.floor(Date.now() / 1000);
      const setClauses: string[] = ['token_version = token_version + 1', 'updated_at = ?'];
      const values: unknown[] = [nowSec];

      if (newPlainPassword) {
        const { hash, salt } = hashPassword(newPlainPassword);
        setClauses.push('password_hash = ?', 'password_salt = ?');
        values.push(hash, salt);
      }

      let plainCode: string | null = null;
      if (shouldUpdateCode) {
        const allocated = allocateUniqueLoginCode(
          sqlite,
          hasCustomCode ? loginCode : null,
          target.id
        );
        const { hash, salt } = hashPassword(allocated.plainCode);
        plainCode = allocated.plainCode;
        setClauses.push(
          'login_code_hash = ?',
          'login_code_salt = ?',
          'login_code_lookup_hash = ?'
        );
        values.push(hash, salt, allocated.lookupHash);
      }

      values.push(target.id);
      sqlite
        .prepare(
          `UPDATE user_profiles
           SET ${setClauses.join(', ')}
           WHERE id = ? AND role = 'admin' AND is_super_admin = 0`
        )
        .run(...values);

      return { newPlainCode: plainCode };
    }).immediate();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Admin credentials regenerated',
      entityType: 'user',
      entityId: target.id,
      referenceText: target.email,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: 'admin_credentials_rotated',
      severity: 'info',
      req,
      details: {
        targetUserId: target.id,
        targetEmail: target.email,
        rotatedPassword: shouldUpdatePassword,
        rotatedLoginCode: shouldUpdateCode,
      },
    });

    const admins = await listOrgAdmins(authUser.organizationId);
    const updated = admins.find((a) => a.id === target.id) ?? null;

    return res.json({
      admin: updated,
      credentials: {
        adminName: target.fullName,
        loginId: target.email,
        password: newPlainPassword,
        loginCode: newPlainCode,
        mode: 'reset' as const,
      },
    });
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    const msg = err instanceof Error ? err.message : '';
    if (/UNIQUE constraint failed/i.test(msg) && msg.includes('login_code_lookup_hash')) {
      return res.status(409).json({
        error: 'That login verification code is already assigned to another Admin.',
      });
    }
    console.error('Rotate admin credentials error:', err);
    return res.status(500).json({ error: 'Failed to update admin credentials' });
  }
});

// DELETE /api/admins/:id — permanently remove an additional Admin account
router.delete('/:id', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const authUser = req.authUser!;
    const adminId = parsePositiveInt(req.params.id, 'admin ID');
    const target = await loadOrgAdminById(authUser.organizationId, adminId);

    if (!target) {
      return res.status(404).json({ error: 'Admin account not found' });
    }
    if (target.isSuperAdmin) {
      await recordSecurityEvent({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        email: authUser.email,
        eventType: 'privilege_escalation_attempt',
        severity: 'critical',
        req,
        details: { action: 'delete_permanent_super_admin', targetUserId: target.id },
      });
      return res.status(403).json({
        error: 'The permanent Super Admin account cannot be removed.',
      });
    }
    if (target.id === authUser.id) {
      return res.status(403).json({ error: 'You cannot delete your own account.' });
    }

    const sqlite = getSqliteClient();
    const deletedChanges = sqlite.transaction(() => {
      const info = sqlite
        .prepare("DELETE FROM user_profiles WHERE id = ? AND role = 'admin' AND is_super_admin = 0")
        .run(target.id);
      return info.changes;
    }).immediate();

    if (deletedChanges === 0) {
      return res.status(403).json({ error: 'Unable to remove this account.' });
    }

    if (getSyncState('registration_locked') !== '1') {
      setSyncState('registration_locked', '1');
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Admin account removed',
      entityType: 'user',
      entityId: target.id,
      referenceText: target.email,
      result: 'Success',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: authUser.email,
      eventType: 'admin_account_deleted',
      severity: 'warning',
      req,
      details: { targetUserId: target.id, targetEmail: target.email },
    });

    return res.json({ deleted: true, id: target.id });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete admin error:', err);
    return res.status(500).json({ error: 'Failed to remove admin account' });
  }
});

export default router;
