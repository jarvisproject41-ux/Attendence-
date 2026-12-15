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
  getTeacherAssignedScope,
  hashPassword,
  requireAuth,
  requireRole,
} from '../auth.ts';
import { generateCode, logActivity, todayIsoDate } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseEmail,
  parseOptionalPositiveInt,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  validatePasswordStrength,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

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

    const enriched = teacherRows.map((t) => ({
      ...t,
      assignments: assignmentRows.filter((a) => a.teacherId === t.id),
    }));

    res.json({ teachers: enriched });
  } catch (err) {
    console.error('Get teachers error:', err);
    res.status(500).json({ error: 'Failed to load teachers' });
  }
});

router.post('/', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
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
      loginPassword,
    } = req.body || {};

    const trimmedName = parseRequiredText(fullName, 'Teacher full name', 120);
    const normalizedEmail = parseEmail(email, true);
    const cleanPhone = sanitizeText(phone, 40);
    const cleanSubjects = sanitizeSubjectsList(subjectsList);
    const validLoginPassword =
      loginPassword !== undefined && loginPassword !== ''
        ? validatePasswordStrength(loginPassword, 'Initial sign-in password')
        : null;

    const [dupTeacher] = await db
      .select({ id: teachers.id })
      .from(teachers)
      .where(
        and(eq(teachers.organizationId, authUser.organizationId), eq(teachers.email, normalizedEmail))
      )
      .limit(1);

    if (dupTeacher) {
      return res.status(409).json({
        error: 'A teacher with this email address already exists in your school.',
      });
    }

    let linkedUserId: number | null = null;
    const [existingUser] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.email, normalizedEmail))
      .limit(1);

    if (existingUser) {
      linkedUserId = existingUser.id;
      const profileUpdate: Record<string, unknown> = {
        fullName: trimmedName,
        isActive: true,
        updatedAt: new Date(),
      };
      if (existingUser.role === 'student') {
        profileUpdate.role = 'teacher';
      }
      if (validLoginPassword) {
        const { hash, salt } = hashPassword(validLoginPassword);
        profileUpdate.passwordHash = hash;
        profileUpdate.passwordSalt = salt;
        profileUpdate.tokenVersion = (existingUser.tokenVersion || 1) + 1;
      }
      await db.update(userProfiles).set(profileUpdate).where(eq(userProfiles.id, existingUser.id));

      const [member] = await db
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, authUser.organizationId),
            eq(organizationMembers.userId, existingUser.id)
          )
        )
        .limit(1);
      if (member) {
        if (member.role === 'student' || member.status !== 'active') {
          await db
            .update(organizationMembers)
            .set({
              role: member.role === 'student' ? 'teacher' : member.role,
              status: 'active',
            })
            .where(eq(organizationMembers.id, member.id));
        }
      } else {
        await db.insert(organizationMembers).values({
          organizationId: authUser.organizationId,
          userId: existingUser.id,
          role: 'teacher',
          status: 'active',
        });
      }
    } else if (validLoginPassword) {
      const { hash, salt } = hashPassword(validLoginPassword);
      const [newUser] = await db
        .insert(userProfiles)
        .values({
          uid: `tch_${crypto.randomBytes(10).toString('hex')}`,
          email: normalizedEmail,
          fullName: trimmedName,
          role: 'teacher',
          passwordHash: hash,
          passwordSalt: salt,
          tokenVersion: 1,
          isActive: true,
        })
        .returning();
      linkedUserId = newUser.id;
      await db
        .insert(organizationMembers)
        .values({
          organizationId: authUser.organizationId,
          userId: newUser.id,
          role: 'teacher',
          status: 'active',
        })
        .onConflictDoNothing();
    }

    const code = teacherCode ? parseRequiredText(teacherCode, 'Teacher code', 40) : generateCode('TCH');
    const [created] = await db
      .insert(teachers)
      .values({
        organizationId: authUser.organizationId,
        userId: linkedUserId,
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
      .returning();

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

    res.status(201).json({ teacher: { ...created, assignments: [] } });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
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
      loginPassword,
    } = req.body || {};

    const [existingTeacher] = await db
      .select()
      .from(teachers)
      .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
      .limit(1);

    if (!existingTeacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    const validLoginPassword =
      loginPassword !== undefined && loginPassword !== ''
        ? validatePasswordStrength(loginPassword, 'Password')
        : null;

    const nextEmail = email !== undefined ? parseEmail(email, true) : existingTeacher.email;
    if (nextEmail !== existingTeacher.email) {
      const [dupEmail] = await db
        .select({ id: teachers.id })
        .from(teachers)
        .where(
          and(
            eq(teachers.organizationId, authUser.organizationId),
            eq(teachers.email, nextEmail),
            ne(teachers.id, teacherId)
          )
        )
        .limit(1);
      if (dupEmail) {
        return res.status(409).json({ error: 'Another teacher already uses this email address' });
      }
    }

    const nextName =
      fullName !== undefined
        ? parseRequiredText(fullName, 'Teacher full name', 120)
        : existingTeacher.fullName;
    const nextCode =
      teacherCode !== undefined
        ? parseRequiredText(teacherCode, 'Teacher code', 40)
        : existingTeacher.teacherCode;

    let linkedUserId = existingTeacher.userId;

    if (linkedUserId) {
      const userUpdates: Record<string, unknown> = {
        fullName: nextName,
        email: nextEmail,
        updatedAt: new Date(),
      };
      if (isActive !== undefined) {
        userUpdates.isActive = Boolean(isActive);
      }
      if (validLoginPassword) {
        const { hash, salt } = hashPassword(validLoginPassword);
        userUpdates.passwordHash = hash;
        userUpdates.passwordSalt = salt;
      }
      if (validLoginPassword || isActive === false) {
        userUpdates.tokenVersion = sql`${userProfiles.tokenVersion} + 1`;
      }
      await db.update(userProfiles).set(userUpdates).where(eq(userProfiles.id, linkedUserId));
    } else if (validLoginPassword) {
      const [existingUser] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.email, nextEmail))
        .limit(1);
      const { hash, salt } = hashPassword(validLoginPassword);
      if (existingUser) {
        linkedUserId = existingUser.id;
        await db
          .update(userProfiles)
          .set({
            fullName: nextName,
            role: existingUser.role === 'student' ? 'teacher' : existingUser.role,
            passwordHash: hash,
            passwordSalt: salt,
            tokenVersion: (existingUser.tokenVersion || 1) + 1,
            isActive: isActive !== undefined ? Boolean(isActive) : true,
            updatedAt: new Date(),
          })
          .where(eq(userProfiles.id, existingUser.id));
      } else {
        const [newUser] = await db
          .insert(userProfiles)
          .values({
            uid: `tch_${crypto.randomBytes(10).toString('hex')}`,
            email: nextEmail,
            fullName: nextName,
            role: 'teacher',
            passwordHash: hash,
            passwordSalt: salt,
            tokenVersion: 1,
            isActive: isActive !== undefined ? Boolean(isActive) : true,
          })
          .returning();
        linkedUserId = newUser.id;
      }
      await db
        .insert(organizationMembers)
        .values({
          organizationId: authUser.organizationId,
          userId: linkedUserId,
          role: 'teacher',
          status: 'active',
        })
        .onConflictDoNothing();
    }

    const [updated] = await db
      .update(teachers)
      .set({
        userId: linkedUserId,
        fullName: nextName,
        email: nextEmail,
        teacherCode: nextCode,
        ...(phone !== undefined ? { phone: sanitizeText(phone, 40) } : {}),
        ...(Array.isArray(subjectsList) ? { subjectsList: sanitizeSubjectsList(subjectsList) } : {}),
        ...(canMarkAttendance !== undefined ? { canMarkAttendance: Boolean(canMarkAttendance) } : {}),
        ...(canScanQr !== undefined ? { canScanQr: Boolean(canScanQr) } : {}),
        ...(canManualVerify !== undefined ? { canManualVerify: Boolean(canManualVerify) } : {}),
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(teachers.id, teacherId), eq(teachers.organizationId, authUser.organizationId)))
      .returning();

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

    res.json({ teacher: { ...updated, assignments } });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update teacher error:', err);
    res.status(400).json({ error: 'Failed to update teacher (check duplicate email or teacher code)' });
  }
});

router.delete('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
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
          .where(eq(userProfiles.id, linkedProfile.id));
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
