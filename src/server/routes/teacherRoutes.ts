import crypto from 'node:crypto';
import { Router } from 'express';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activityLogs,
  attendanceRecords,
  classSchedules,
  classes,
  divisions,
  manualIdVerifications,
  organizationMembers,
  photoVerificationRecords,
  students,
  teacherAssignments,
  teachers,
  userProfiles,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  generateStrongPassword,
  getTeacherAssignedScope,
  hashPassword,
  requireAuth,
  requireRole,
  requireSuperAdmin,
} from '../auth.ts';
import { generateCode, logActivity, todayIsoDate } from '../helpers.ts';
import { buildLockoutKey, clearLoginAttempts } from '../security/loginProtection.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import { recordSecurityEvent } from '../security/securityEvents.ts';
import {
  parseEmail,
  parseOptionalPositiveInt,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

type TeacherAccountStatus = 'active' | 'deactivated' | 'none';

function resolveAccountStatus(
  profile?: { isActive: boolean } | null,
  memberStatus?: string | null
): TeacherAccountStatus {
  if (!profile) return 'none';
  return profile.isActive && memberStatus !== 'inactive' ? 'active' : 'deactivated';
}

function getSqliteConstraintMessage(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const direct = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  const cause =
    'cause' in err && err.cause && typeof err.cause === 'object' && 'message' in err.cause
      ? String((err.cause as { message?: unknown }).message || '')
      : '';
  return `${direct} ${cause}`;
}

async function assertUniqueTeacherEmail(
  email: string,
  organizationId: number,
  options: { excludeUserId?: number | null; excludeTeacherId?: number | null } = {}
) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return;

  const userCond = options.excludeUserId
    ? and(
        sql`lower(${userProfiles.email}) = ${normalized}`,
        ne(userProfiles.id, options.excludeUserId)
      )
    : sql`lower(${userProfiles.email}) = ${normalized}`;
  const [dupUser] = await db
    .select({ id: userProfiles.id })
    .from(userProfiles)
    .where(userCond)
    .limit(1);
  if (dupUser) {
    throw new ValidationError(
      `An account with Gmail/email "${normalized}" already exists. Use a different email address.`,
      409
    );
  }

  const teacherCond = options.excludeTeacherId
    ? and(
        eq(teachers.organizationId, organizationId),
        sql`lower(${teachers.email}) = ${normalized}`,
        ne(teachers.id, options.excludeTeacherId)
      )
    : and(
        eq(teachers.organizationId, organizationId),
        sql`lower(${teachers.email}) = ${normalized}`
      );
  const [dupTeacher] = await db
    .select({ id: teachers.id })
    .from(teachers)
    .where(teacherCond)
    .limit(1);
  if (dupTeacher) {
    throw new ValidationError(
      `Gmail/email "${normalized}" is already registered to another teacher.`,
      409
    );
  }
}

async function getLinkedTeacherAccount(organizationId: number, userId: number | null) {
  if (!userId) return null;
  const [profile] = await db
    .select({
      id: userProfiles.id,
      email: userProfiles.email,
      fullName: userProfiles.fullName,
      role: userProfiles.role,
      isActive: userProfiles.isActive,
      tokenVersion: userProfiles.tokenVersion,
    })
    .from(userProfiles)
    .where(eq(userProfiles.id, userId))
    .limit(1);
  if (!profile) return null;

  const [membership] = await db
    .select({
      id: organizationMembers.id,
      status: organizationMembers.status,
      role: organizationMembers.role,
    })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.userId, profile.id),
        eq(organizationMembers.organizationId, organizationId)
      )
    )
    .limit(1);

  return { profile, membership: membership || null };
}

function sanitizeSubjectsList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 30)
    .map((item) => sanitizeText(item, 80))
    .filter(Boolean);
}

async function getHydratedAssignments(organizationId: number, teacherId: number) {
  return db
    .select({
      id: teacherAssignments.id,
      teacherId: teacherAssignments.teacherId,
      classId: teacherAssignments.classId,
      className: classes.name,
      divisionId: teacherAssignments.divisionId,
      divisionName: divisions.name,
      subjectName: teacherAssignments.subjectName,
      isClassTeacher: teacherAssignments.isClassTeacher,
    })
    .from(teacherAssignments)
    .innerJoin(classes, eq(teacherAssignments.classId, classes.id))
    .leftJoin(divisions, eq(teacherAssignments.divisionId, divisions.id))
    .where(
      and(
        eq(teacherAssignments.organizationId, organizationId),
        eq(teacherAssignments.teacherId, teacherId)
      )
    );
}

router.get('/me/dashboard', requireRole('teacher', 'admin'), async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const targetTeacherId =
      req.query.teacherId && authUser.role === 'admin'
        ? parsePositiveInt(req.query.teacherId, 'teacherId')
        : authUser.teacherId;

    if (!targetTeacherId) {
      return res.status(404).json({ error: 'Teacher profile is not linked to this account' });
    }

    const [teacher] = await db
      .select()
      .from(teachers)
      .where(
        and(eq(teachers.id, targetTeacherId), eq(teachers.organizationId, authUser.organizationId))
      )
      .limit(1);

    if (!teacher) {
      return res.status(404).json({ error: 'Teacher record not found' });
    }

    const today = todayIsoDate();
    const todayWeekday = new Date(`${today}T12:00:00Z`).getUTCDay();

    const assignments = await getHydratedAssignments(authUser.organizationId, teacher.id);
    const scope = await getTeacherAssignedScope(teacher.id);

    const orgClasses = await db
      .select()
      .from(classes)
      .where(eq(classes.organizationId, authUser.organizationId))
      .orderBy(asc(classes.name));

    const orgDivisions = await db
      .select()
      .from(divisions)
      .where(eq(divisions.organizationId, authUser.organizationId))
      .orderBy(asc(divisions.name));

    const orgStudents = await db
      .select({
        id: students.id,
        classId: students.classId,
        divisionId: students.divisionId,
      })
      .from(students)
      .where(
        and(eq(students.organizationId, authUser.organizationId), eq(students.isActive, true))
      );

    const assignedStudents = orgStudents.filter((s) =>
      scope.assignments.some(
        (a) => a.classId === s.classId && (a.divisionId === null || a.divisionId === s.divisionId)
      )
    );
    const assignedStudentIds = assignedStudents.map((s) => s.id);

    let todayAttendance: Array<{
      studentId: number;
      classId: number;
      divisionId: number;
      status: string;
      verificationMethod: string | null;
    }> = [];
    let photoVerifiedToday = 0;
    let manualIdToday = 0;

    if (assignedStudentIds.length > 0) {
      todayAttendance = await db
        .select({
          studentId: attendanceRecords.studentId,
          classId: attendanceRecords.classId,
          divisionId: attendanceRecords.divisionId,
          status: attendanceRecords.status,
          verificationMethod: attendanceRecords.verificationMethod,
        })
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.organizationId, authUser.organizationId),
            inArray(attendanceRecords.studentId, assignedStudentIds),
            eq(attendanceRecords.attendanceDate, today)
          )
        );

      const photoVerifs = await db
        .select({ id: photoVerificationRecords.id, verificationResult: photoVerificationRecords.verificationResult })
        .from(photoVerificationRecords)
        .where(
          and(
            eq(photoVerificationRecords.organizationId, authUser.organizationId),
            inArray(photoVerificationRecords.studentId, assignedStudentIds),
            eq(photoVerificationRecords.attendanceDate, today)
          )
        );
      photoVerifiedToday = photoVerifs.filter((v) => v.verificationResult === 'confirmed').length;

      const manualVerifs = await db
        .select({ id: manualIdVerifications.id })
        .from(manualIdVerifications)
        .where(
          and(
            eq(manualIdVerifications.organizationId, authUser.organizationId),
            inArray(manualIdVerifications.studentId, assignedStudentIds),
            eq(manualIdVerifications.attendanceDate, today)
          )
        );
      manualIdToday = manualVerifs.length;
    }

    const totalAssignedStudents = assignedStudents.length;
    const presentToday = todayAttendance.filter((r) => r.status === 'present').length;
    const absentToday = todayAttendance.filter((r) => r.status === 'absent').length;
    const notCheckedInToday = Math.max(0, totalAssignedStudents - presentToday - absentToday);
    const attendancePercentage =
      totalAssignedStudents > 0
        ? Math.round((presentToday / totalAssignedStudents) * 1000) / 10
        : 0;

    // Build concrete class-division entries for assigned classes
    const assignedDivisionCards: Array<{
      classId: number;
      className: string;
      divisionId: number;
      divisionName: string;
      subjectName: string;
      isClassTeacher: boolean;
      studentCount: number;
      presentToday: number;
      absentToday: number;
    }> = [];
    const seenDivPairs = new Set<string>();

    for (const a of assignments) {
      const cls = orgClasses.find((c) => c.id === a.classId);
      if (!cls) continue;
      const targetDivs = a.divisionId
        ? orgDivisions.filter((d) => d.id === a.divisionId)
        : orgDivisions.filter((d) => d.classId === a.classId);

      for (const div of targetDivs) {
        const pairKey = `${cls.id}:${div.id}`;
        if (seenDivPairs.has(pairKey)) continue;
        seenDivPairs.add(pairKey);

        const divStudents = assignedStudents.filter(
          (s) => s.classId === cls.id && s.divisionId === div.id
        );
        const divPresent = todayAttendance.filter(
          (r) => r.classId === cls.id && r.divisionId === div.id && r.status === 'present'
        ).length;
        const divAbsent = todayAttendance.filter(
          (r) => r.classId === cls.id && r.divisionId === div.id && r.status === 'absent'
        ).length;

        assignedDivisionCards.push({
          classId: cls.id,
          className: cls.name,
          divisionId: div.id,
          divisionName: div.name,
          subjectName: a.subjectName || '',
          isClassTeacher: a.isClassTeacher,
          studentCount: divStudents.length,
          presentToday: divPresent,
          absentToday: divAbsent,
        });
      }
    }

    const scheduleRows = await db
      .select({
        id: classSchedules.id,
        classId: classSchedules.classId,
        className: classes.name,
        divisionId: classSchedules.divisionId,
        divisionName: divisions.name,
        subjectName: classSchedules.subjectName,
        teacherId: classSchedules.teacherId,
        weekday: classSchedules.weekday,
        startTime: classSchedules.startTime,
        endTime: classSchedules.endTime,
        roomNumber: classSchedules.roomNumber,
      })
      .from(classSchedules)
      .innerJoin(classes, eq(classSchedules.classId, classes.id))
      .innerJoin(divisions, eq(classSchedules.divisionId, divisions.id))
      .where(
        and(
          eq(classSchedules.organizationId, authUser.organizationId),
          eq(classSchedules.teacherId, teacher.id)
        )
      )
      .orderBy(asc(classSchedules.weekday), asc(classSchedules.startTime));

    const todaysClasses = scheduleRows.filter((s) => s.weekday === todayWeekday);

    const orgLogs = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.organizationId, authUser.organizationId))
      .orderBy(desc(activityLogs.createdAt))
      .limit(100);

    const recentActivity = orgLogs
      .filter(
        (r) =>
          (teacher.userId && r.userId === teacher.userId) ||
          (r.entityType === 'teacher' && r.entityId === String(teacher.id))
      )
      .slice(0, 10);

    res.json({
      teacher,
      todayDate: today,
      todayWeekday,
      assignments,
      summary: {
        assignedClassCount: scope.classIds.length,
        assignedDivisionCount: assignedDivisionCards.length,
        totalAssignedStudents,
        presentToday,
        absentToday,
        notCheckedInToday,
        attendancePercentage,
        photoVerifiedToday,
        manualIdToday,
      },
      assignedClasses: assignedDivisionCards,
      todaysClasses,
      weeklyTimetable: scheduleRows,
      recentActivity,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Teacher dashboard error:', err);
    res.status(500).json({ error: 'Failed to load teacher dashboard' });
  }
});

router.get('/', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    if (authUser.role === 'student') {
      return res.status(403).json({ error: 'Students cannot access teacher directory' });
    }

    let teacherRows = await db
      .select()
      .from(teachers)
      .where(eq(teachers.organizationId, authUser.organizationId))
      .orderBy(asc(teachers.fullName));

    if (authUser.role === 'teacher') {
      teacherRows = teacherRows.filter((t) => t.id === authUser.teacherId);
    }

    const assignmentRows = await db
      .select({
        id: teacherAssignments.id,
        teacherId: teacherAssignments.teacherId,
        classId: teacherAssignments.classId,
        className: classes.name,
        divisionId: teacherAssignments.divisionId,
        divisionName: divisions.name,
        subjectName: teacherAssignments.subjectName,
        isClassTeacher: teacherAssignments.isClassTeacher,
      })
      .from(teacherAssignments)
      .innerJoin(classes, eq(teacherAssignments.classId, classes.id))
      .leftJoin(divisions, eq(teacherAssignments.divisionId, divisions.id))
      .where(eq(teacherAssignments.organizationId, authUser.organizationId));

    const linkedUserIds = teacherRows
      .map((t) => t.userId)
      .filter((id): id is number => typeof id === 'number');

    const profileMap = new Map<number, { email: string; isActive: boolean }>();
    const memberStatusMap = new Map<number, string>();

    if (linkedUserIds.length > 0) {
      const profiles = await db
        .select({
          id: userProfiles.id,
          email: userProfiles.email,
          isActive: userProfiles.isActive,
        })
        .from(userProfiles)
        .where(inArray(userProfiles.id, linkedUserIds));
      for (const p of profiles) {
        profileMap.set(p.id, { email: p.email, isActive: p.isActive });
      }

      const memberships = await db
        .select({
          userId: organizationMembers.userId,
          status: organizationMembers.status,
        })
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, authUser.organizationId),
            inArray(organizationMembers.userId, linkedUserIds)
          )
        );
      for (const m of memberships) {
        memberStatusMap.set(m.userId, m.status);
      }
    }

    const enriched = teacherRows.map((t) => {
      const linkedProfile = t.userId ? profileMap.get(t.userId) || null : null;
      const memberStatus = t.userId ? memberStatusMap.get(t.userId) || null : null;
      return {
        ...t,
        accountStatus: resolveAccountStatus(linkedProfile, memberStatus),
        loginEmail: linkedProfile?.email || '',
        assignments: assignmentRows.filter((a) => a.teacherId === t.id),
      };
    });

    res.json({ teachers: enriched });
  } catch (err) {
    console.error('Get teachers error:', err);
    res.status(500).json({ error: 'Failed to load teachers' });
  }
});

router.post('/', requireSuperAdmin, sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const {
      fullName,
      email,
      phone,
      teacherCode,
      subjectsList,
      canMarkAttendance,
      canScanQr,
      canManualVerify,
    } = req.body || {};

    const trimmedName = parseRequiredText(fullName, 'Teacher full name', 120);
    const normalizedEmail = parseEmail(email, true);
    const cleanPhone = sanitizeText(phone, 40);
    const cleanSubjects = sanitizeSubjectsList(subjectsList);
    const code = teacherCode ? parseRequiredText(teacherCode, 'Teacher code', 40) : generateCode('TCH');

    await assertUniqueTeacherEmail(normalizedEmail, authUser.organizationId);

    const generatedPassword = generateStrongPassword(12);
    const { hash: passwordHash, salt: passwordSalt } = hashPassword(generatedPassword);
    const accountUid = `local_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date();

    const { created, createdUser } = db.transaction((tx) => {
      const txDupUser = tx
        .select({ id: userProfiles.id })
        .from(userProfiles)
        .where(sql`lower(${userProfiles.email}) = ${normalizedEmail}`)
        .limit(1)
        .get();
      if (txDupUser) {
        throw new ValidationError(
          `An account with Gmail/email "${normalizedEmail}" already exists. Use a different email address.`,
          409
        );
      }

      const txDupTeacher = tx
        .select({ id: teachers.id })
        .from(teachers)
        .where(
          and(
            eq(teachers.organizationId, authUser.organizationId),
            sql`lower(${teachers.email}) = ${normalizedEmail}`
          )
        )
        .limit(1)
        .get();
      if (txDupTeacher) {
        throw new ValidationError(
          `Gmail/email "${normalizedEmail}" is already registered to another teacher.`,
          409
        );
      }

      const txUser = tx
        .insert(userProfiles)
        .values({
          uid: accountUid,
          email: normalizedEmail,
          fullName: trimmedName,
          role: 'teacher',
          passwordHash,
          passwordSalt,
          tokenVersion: 1,
          isActive: true,
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: userProfiles.id, email: userProfiles.email })
        .get();

      tx.insert(organizationMembers)
        .values({
          organizationId: authUser.organizationId,
          userId: txUser.id,
          role: 'teacher',
          status: 'active',
          createdAt: now,
        })
        .run();

      const txTeacher = tx
        .insert(teachers)
        .values({
          organizationId: authUser.organizationId,
          userId: txUser.id,
          teacherCode: code,
          fullName: trimmedName,
          email: normalizedEmail,
          phone: cleanPhone,
          subjectsList: cleanSubjects,
          canMarkAttendance: canMarkAttendance !== false,
          canScanQr: canScanQr !== false,
          canManualVerify: canManualVerify !== false,
          isActive: true,
          isDemo: false,
        })
        .returning()
        .get();

      return { created: txTeacher, createdUser: txUser };
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Teacher added',
      entityType: 'teacher',
      entityId: created.id,
      referenceText: `${created.fullName} (${created.teacherCode})`,
      result: 'Success',
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Teacher login account created',
      entityType: 'user',
      entityId: createdUser.id,
      referenceText: `${created.fullName} (${createdUser.email})`,
      result: 'Active',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: createdUser.email,
      eventType: 'teacher_account_created',
      severity: 'info',
      req,
      details: {
        teacherId: created.id,
        teacherUserId: createdUser.id,
        provisionedBy: 'admin_registration',
      },
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      teacher: {
        ...created,
        accountStatus: 'active' as TeacherAccountStatus,
        loginEmail: createdUser.email,
        assignments: [],
      },
      credentials: {
        teacherId: created.id,
        teacherName: created.fullName,
        loginId: createdUser.email,
        password: generatedPassword,
        mode: 'created' as const,
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    const constraintMsg = getSqliteConstraintMessage(err);
    if (constraintMsg.includes('UNIQUE constraint failed')) {
      if (constraintMsg.includes('teacher_code') || constraintMsg.includes('teachers_org_code')) {
        return res.status(409).json({
          error: 'A teacher with this teacher code already exists in your school.',
        });
      }
      return res.status(409).json({
        error: 'An account with this Gmail/email address already exists.',
      });
    }
    console.error('Create teacher error:', err);
    res.status(400).json({ error: 'Failed to add teacher (duplicate teacher ID or invalid data)' });
  }
});

router.patch('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const teacherId = parsePositiveInt(req.params.id, 'teacher ID');
    const {
      fullName,
      email,
      phone,
      teacherCode,
      subjectsList,
      canMarkAttendance,
      canScanQr,
      canManualVerify,
      isActive,
    } = req.body || {};

    const [existingTeacher] = await db
      .select()
      .from(teachers)
      .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
      .limit(1);

    if (!existingTeacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    const nextEmail = email !== undefined ? parseEmail(email, true) : existingTeacher.email;
    const emailChanged = nextEmail.toLowerCase() !== existingTeacher.email.toLowerCase();
    if (emailChanged) {
      await assertUniqueTeacherEmail(nextEmail, authUser.organizationId, {
        excludeUserId: existingTeacher.userId,
        excludeTeacherId: teacherId,
      });
    }

    const nextName =
      fullName !== undefined
        ? parseRequiredText(fullName, 'Teacher full name', 120)
        : existingTeacher.fullName;
    const nextCode =
      teacherCode !== undefined
        ? parseRequiredText(teacherCode, 'Teacher code', 40)
        : existingTeacher.teacherCode;

    const linked = await getLinkedTeacherAccount(authUser.organizationId, existingTeacher.userId);
    const now = new Date();

    const updated = db.transaction((tx) => {
      if (linked && linked.profile.role === 'teacher') {
        const userUpdates: Record<string, unknown> = {
          fullName: nextName,
          email: nextEmail,
          updatedAt: now,
        };
        if (isActive !== undefined) {
          userUpdates.isActive = Boolean(isActive);
        }
        if (isActive === false || emailChanged) {
          userUpdates.tokenVersion = sql`${userProfiles.tokenVersion} + 1`;
        }
        tx.update(userProfiles)
          .set(userUpdates)
          .where(and(eq(userProfiles.id, linked.profile.id), eq(userProfiles.role, 'teacher')))
          .run();

        if (isActive !== undefined) {
          tx.update(organizationMembers)
            .set({ status: Boolean(isActive) ? 'active' : 'inactive' })
            .where(
              and(
                eq(organizationMembers.userId, linked.profile.id),
                eq(organizationMembers.organizationId, authUser.organizationId)
              )
            )
            .run();
        }
      }

      return tx
        .update(teachers)
        .set({
          fullName: nextName,
          email: nextEmail,
          teacherCode: nextCode,
          ...(phone !== undefined ? { phone: sanitizeText(phone, 40) } : {}),
          ...(Array.isArray(subjectsList) ? { subjectsList: sanitizeSubjectsList(subjectsList) } : {}),
          ...(canMarkAttendance !== undefined ? { canMarkAttendance: Boolean(canMarkAttendance) } : {}),
          ...(canScanQr !== undefined ? { canScanQr: Boolean(canScanQr) } : {}),
          ...(canManualVerify !== undefined ? { canManualVerify: Boolean(canManualVerify) } : {}),
          ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
          updatedAt: now,
        })
        .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
        .returning()
        .get();
    });

    const refreshedLinked = await getLinkedTeacherAccount(authUser.organizationId, updated.userId);
    const assignments = await getHydratedAssignments(authUser.organizationId, updated.id);

    const actionText =
      isActive !== undefined && isActive !== existingTeacher.isActive
        ? Boolean(isActive)
          ? 'Teacher activated'
          : 'Teacher deactivated'
        : 'Teacher updated';

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: actionText,
      entityType: 'teacher',
      entityId: updated.id,
      referenceText: `${updated.fullName} (${updated.teacherCode})`,
      result: 'Success',
    });

    res.json({
      teacher: {
        ...updated,
        accountStatus: resolveAccountStatus(
          refreshedLinked?.profile || null,
          refreshedLinked?.membership?.status || null
        ),
        loginEmail: refreshedLinked?.profile.email || '',
        assignments,
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    const constraintMsg = getSqliteConstraintMessage(err);
    if (constraintMsg.includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        error: 'Update conflicts with an existing Gmail/email address or teacher code.',
      });
    }
    console.error('Update teacher error:', err);
    res.status(400).json({ error: 'Failed to update teacher (check duplicate email or teacher code)' });
  }
});

// Admin: Provision a login account for an existing teacher without a linked account
router.post('/:id/account', requireSuperAdmin, sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const teacherId = parsePositiveInt(req.params.id, 'teacher ID');

    const [existing] = await db
      .select()
      .from(teachers)
      .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Teacher not found' });

    if (existing.userId) {
      return res.status(409).json({
        error: 'This teacher already has a login account. Use Reset Password to generate new credentials.',
      });
    }

    const suppliedEmail =
      req.body && req.body.email !== undefined ? sanitizeText(req.body.email, 254) : '';
    const candidateEmail = suppliedEmail || sanitizeText(existing.email, 254);
    if (!candidateEmail) {
      return res.status(400).json({
        error: 'Please enter a valid Gmail/email address to create this teacher login account.',
      });
    }
    const cleanEmail = parseEmail(candidateEmail, true);
    await assertUniqueTeacherEmail(cleanEmail, authUser.organizationId, {
      excludeTeacherId: existing.id,
    });

    const generatedPassword = generateStrongPassword(12);
    const { hash: passwordHash, salt: passwordSalt } = hashPassword(generatedPassword);
    const accountUid = `local_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date();

    const createdUser = db.transaction((tx) => {
      const txTeacherCheck = tx
        .select({ userId: teachers.userId })
        .from(teachers)
        .where(
          and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId))
        )
        .limit(1)
        .get();
      if (txTeacherCheck?.userId) {
        throw new ValidationError('This teacher already has a login account.', 409);
      }

      const txDupUser = tx
        .select({ id: userProfiles.id })
        .from(userProfiles)
        .where(sql`lower(${userProfiles.email}) = ${cleanEmail}`)
        .limit(1)
        .get();
      if (txDupUser) {
        throw new ValidationError(
          `An account with Gmail/email "${cleanEmail}" already exists. Use a different email address.`,
          409
        );
      }

      const txUser = tx
        .insert(userProfiles)
        .values({
          uid: accountUid,
          email: cleanEmail,
          fullName: existing.fullName,
          role: 'teacher',
          passwordHash,
          passwordSalt,
          tokenVersion: 1,
          isActive: Boolean(existing.isActive),
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: userProfiles.id, email: userProfiles.email, isActive: userProfiles.isActive })
        .get();

      tx.insert(organizationMembers)
        .values({
          organizationId: authUser.organizationId,
          userId: txUser.id,
          role: 'teacher',
          status: existing.isActive ? 'active' : 'inactive',
          createdAt: now,
        })
        .run();

      tx.update(teachers)
        .set({ userId: txUser.id, email: cleanEmail, updatedAt: now })
        .where(
          and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId))
        )
        .run();

      return txUser;
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Teacher login account created',
      entityType: 'user',
      entityId: createdUser.id,
      referenceText: `${existing.fullName} (${createdUser.email})`,
      result: existing.isActive ? 'Active' : 'Inactive',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: createdUser.email,
      eventType: 'teacher_account_created',
      severity: 'info',
      req,
      details: {
        teacherId: existing.id,
        teacherUserId: createdUser.id,
        provisionedBy: 'admin_manual_provision',
      },
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      accountStatus: resolveAccountStatus(createdUser, existing.isActive ? 'active' : 'inactive'),
      loginEmail: createdUser.email,
      userId: createdUser.id,
      credentials: {
        teacherId: existing.id,
        teacherName: existing.fullName,
        loginId: createdUser.email,
        password: generatedPassword,
        mode: 'created' as const,
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    const constraintMsg = getSqliteConstraintMessage(err);
    if (constraintMsg.includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        error: 'An account with this Gmail/email address already exists.',
      });
    }
    console.error('Create teacher account error:', err);
    res.status(500).json({ error: 'Failed to create teacher login account' });
  }
});

// Admin: Reset a teacher's password and immediately revoke older active sessions
router.post(
  '/:id/account/reset-password',
  requireSuperAdmin,
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const authUser = req.authUser!;
      const teacherId = parsePositiveInt(req.params.id, 'teacher ID');

      const [existing] = await db
        .select()
        .from(teachers)
        .where(
          and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId))
        )
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Teacher not found' });

      if (!existing.userId) {
        return res.status(400).json({
          error: 'This teacher does not have a login account yet. Create a login account first.',
        });
      }

      const linked = await getLinkedTeacherAccount(authUser.organizationId, existing.userId);
      if (!linked || !linked.membership || linked.profile.role !== 'teacher') {
        return res.status(404).json({ error: 'Linked teacher login account not found' });
      }

      const generatedPassword = generateStrongPassword(12);
      const { hash: passwordHash, salt: passwordSalt } = hashPassword(generatedPassword);
      const nextTokenVersion = (linked.profile.tokenVersion ?? 1) + 1;
      const now = new Date();

      await db
        .update(userProfiles)
        .set({
          passwordHash,
          passwordSalt,
          tokenVersion: nextTokenVersion,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          updatedAt: now,
        })
        .where(and(eq(userProfiles.id, linked.profile.id), eq(userProfiles.role, 'teacher')));

      await clearLoginAttempts(buildLockoutKey(linked.profile.email));

      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'Teacher password reset',
        entityType: 'user',
        entityId: linked.profile.id,
        referenceText: `${existing.fullName} (${linked.profile.email})`,
        result: 'Success',
      });

      await recordSecurityEvent({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        email: linked.profile.email,
        eventType: 'teacher_password_reset',
        severity: 'info',
        req,
        details: {
          teacherId: existing.id,
          teacherUserId: linked.profile.id,
          sessionsRevoked: true,
        },
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        accountStatus: resolveAccountStatus(linked.profile, linked.membership.status),
        loginEmail: linked.profile.email,
        credentials: {
          teacherId: existing.id,
          teacherName: existing.fullName,
          loginId: linked.profile.email,
          password: generatedPassword,
          mode: 'reset' as const,
        },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Reset teacher password error:', err);
      res.status(500).json({ error: 'Failed to reset teacher password' });
    }
  }
);

router.delete('/:id', requireSuperAdmin, sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const teacherId = parsePositiveInt(req.params.id, 'teacher ID');

    const [deleted] = await db
      .delete(teachers)
      .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
      .returning();

    if (!deleted) return res.status(404).json({ error: 'Teacher not found' });

    if (deleted.userId) {
      const [linkedProfile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.id, deleted.userId))
        .limit(1);
      if (linkedProfile && linkedProfile.role === 'teacher') {
        await db
          .update(userProfiles)
          .set({
            isActive: false,
            tokenVersion: (linkedProfile.tokenVersion || 1) + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(userProfiles.id, linkedProfile.id), eq(userProfiles.role, 'teacher')));
        await db
          .update(organizationMembers)
          .set({ status: 'inactive' })
          .where(
            and(
              eq(organizationMembers.userId, linkedProfile.id),
              eq(organizationMembers.organizationId, authUser.organizationId)
            )
          );
      }
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Teacher removed',
      entityType: 'teacher',
      entityId: teacherId,
      referenceText: `${deleted.fullName} (${deleted.teacherCode})`,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete teacher error:', err);
    res.status(500).json({ error: 'Failed to delete teacher' });
  }
});

router.post('/:id/assignments', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const teacherId = parsePositiveInt(req.params.id, 'teacher ID');
    const { classId, divisionId, subjectName, isClassTeacher } = req.body || {};
    const parsedClassId = parsePositiveInt(classId, 'class ID');
    const targetDivId = parseOptionalPositiveInt(divisionId, 'division ID');
    const cleanSubject = sanitizeText(subjectName, 80);

    const [teacher] = await db
      .select()
      .from(teachers)
      .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
      .limit(1);
    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });

    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, parsedClassId), eq(classes.organizationId, authUser.organizationId)))
      .limit(1);
    if (!cls) return res.status(404).json({ error: 'Selected class not found' });

    let divName: string | null = null;
    if (targetDivId) {
      const [div] = await db
        .select()
        .from(divisions)
        .where(
          and(
            eq(divisions.id, targetDivId),
            eq(divisions.classId, cls.id),
            eq(divisions.organizationId, authUser.organizationId)
          )
        )
        .limit(1);
      if (!div) return res.status(404).json({ error: 'Selected division not found for this class' });
      divName = div.name;
    }

    const [existingDup] = await db
      .select({ id: teacherAssignments.id })
      .from(teacherAssignments)
      .where(
        and(
          eq(teacherAssignments.organizationId, authUser.organizationId),
          eq(teacherAssignments.teacherId, teacherId),
          eq(teacherAssignments.classId, cls.id),
          targetDivId
            ? eq(teacherAssignments.divisionId, targetDivId)
            : isNull(teacherAssignments.divisionId)
        )
      )
      .limit(1);

    if (existingDup) {
      return res.status(409).json({
        error: `${teacher.fullName} is already assigned to ${cls.name}${divName ? ` - Division ${divName}` : ' (All Divisions)'}.`,
      });
    }

    const [created] = await db
      .insert(teacherAssignments)
      .values({
        organizationId: authUser.organizationId,
        teacherId,
        classId: cls.id,
        divisionId: targetDivId,
        subjectName: cleanSubject,
        isClassTeacher: Boolean(isClassTeacher),
      })
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Teacher assigned to class',
      entityType: 'teacher_assignment',
      entityId: created.id,
      referenceText: `${teacher.fullName} -> ${cls.name}${divName ? ` Div ${divName}` : ' (All Divisions)'}`,
      result: 'Success',
    });

    res.status(201).json({
      assignment: {
        ...created,
        className: cls.name,
        divisionName: divName,
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Assign teacher error:', err);
    res.status(500).json({ error: 'Failed to assign teacher' });
  }
});

router.delete('/assignments/:assignmentId', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const assignmentId = parsePositiveInt(req.params.assignmentId, 'assignment ID');
    const [deleted] = await db
      .delete(teacherAssignments)
      .where(
        and(
          eq(teacherAssignments.id, assignmentId),
          eq(teacherAssignments.organizationId, authUser.organizationId)
        )
      )
      .returning();
    if (!deleted) return res.status(404).json({ error: 'Assignment not found' });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Class assignment removed',
      entityType: 'teacher_assignment',
      entityId: assignmentId,
      referenceText: `Teacher #${deleted.teacherId} · Class #${deleted.classId}`,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete assignment error:', err);
    res.status(500).json({ error: 'Failed to remove assignment' });
  }
});

export default router;
