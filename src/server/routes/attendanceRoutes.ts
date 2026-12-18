import { Router } from 'express';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db, getSqliteClient } from '../../db/index.ts';
import {
  attendanceRecords,
  attendanceSessions,
  classes,
  divisions,
  manualIdVerifications,
  organizations,
  studentPhotos,
  studentQrPasses,
  students,
  teachers,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  canTeacherAccessClassDivision,
  requireAuth,
  requireRole,
  sha256,
} from '../auth.ts';
import {
  createNotification,
  logActivity,
  todayIsoDate,
} from '../helpers.ts';
import {
  type FirebaseRequest,
  resolvePhotoFromStorageIfMissing,
} from '../firebase/firestoreSync.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseEnum,
  parseIsoDate,
  parseOptionalPositiveInt,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  validateImageDataUri,
  ValidationError,
} from '../security/validation.ts';
import {
  buildSmsOutcome,
  maskParentPhoneNumber,
  triggerAttendanceParentSms,
} from '../services/smsService.ts';

const router = Router();
router.use(requireAuth);

async function ensureAttendanceSession(
  organizationId: number,
  classId: number,
  divisionId: number,
  attendanceDate: string,
  userId: number
) {
  const [existing] = await db
    .select()
    .from(attendanceSessions)
    .where(
      and(
        eq(attendanceSessions.classId, classId),
        eq(attendanceSessions.divisionId, divisionId),
        eq(attendanceSessions.attendanceDate, attendanceDate)
      )
    )
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(attendanceSessions)
    .values({
      organizationId,
      classId,
      divisionId,
      attendanceDate,
      qrSessionToken: `dp_cls_${classId}_${divisionId}_${attendanceDate}`,
      createdByUserId: userId,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [refetched] = await db
    .select()
    .from(attendanceSessions)
    .where(
      and(
        eq(attendanceSessions.classId, classId),
        eq(attendanceSessions.divisionId, divisionId),
        eq(attendanceSessions.attendanceDate, attendanceDate)
      )
    )
    .limit(1);
  return refetched;
}

router.get('/', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;

    if (authUser.role === 'student') {
      if (!authUser.studentId) {
        return res.json({ student: null, records: [] });
      }
      const [stu] = await db
        .select({
          id: students.id,
          fullName: students.fullName,
          rollNumber: students.rollNumber,
          studentCode: students.studentCode,
          email: students.email,
          classId: students.classId,
          className: classes.name,
          divisionId: students.divisionId,
          divisionName: divisions.name,
        })
        .from(students)
        .innerJoin(classes, eq(students.classId, classes.id))
        .innerJoin(divisions, eq(students.divisionId, divisions.id))
        .where(
          and(
            eq(students.id, authUser.studentId),
            eq(students.organizationId, authUser.organizationId)
          )
        )
        .limit(1);

      if (!stu) {
        return res.json({ student: null, records: [] });
      }

      const [org] = await db
        .select({ settings: organizations.settings })
        .from(organizations)
        .where(eq(organizations.id, authUser.organizationId))
        .limit(1);

      const history =
        org?.settings?.allowStudentHistory === false
          ? []
          : await db
              .select()
              .from(attendanceRecords)
              .where(
                and(
                  eq(attendanceRecords.studentId, stu.id),
                  eq(attendanceRecords.organizationId, authUser.organizationId)
                )
              )
              .orderBy(desc(attendanceRecords.attendanceDate))
              .limit(60);

      return res.json({ student: stu, records: history });
    }

    if (!req.query.classId || !req.query.divisionId) {
      return res.status(400).json({ error: 'classId and divisionId are required' });
    }
    const classId = parsePositiveInt(req.query.classId, 'classId');
    const divisionId = parsePositiveInt(req.query.divisionId, 'divisionId');
    const dateParam = parseIsoDate(req.query.date, todayIsoDate());
    const filter = req.query.filter
      ? parseEnum(String(req.query.filter), ['all', 'checked_in', 'not_checked_in'] as const, 'filter')
      : 'all';
    const search = sanitizeText(req.query.search, 100).toLowerCase();
    const sort = req.query.sort
      ? parseEnum(String(req.query.sort), ['roll', 'name', 'time'] as const, 'sort')
      : 'roll';

    const allowed = await canTeacherAccessClassDivision(authUser, classId, divisionId);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied for this class or division' });
    }

    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, classId), eq(classes.organizationId, authUser.organizationId)))
      .limit(1);
    const [div] = await db
      .select()
      .from(divisions)
      .where(and(eq(divisions.id, divisionId), eq(divisions.classId, classId)))
      .limit(1);
    if (!cls || !div) {
      return res.status(404).json({ error: 'Class or division not found' });
    }

    const session = await ensureAttendanceSession(
      authUser.organizationId,
      classId,
      divisionId,
      dateParam,
      authUser.id
    );

    const classStudents = await db
      .select()
      .from(students)
      .where(
        and(
          eq(students.organizationId, authUser.organizationId),
          eq(students.classId, classId),
          eq(students.divisionId, divisionId),
          eq(students.isActive, true)
        )
      );

    const studentIds = classStudents.map((s) => s.id);
    const recordMap = new Map<number, typeof attendanceRecords.$inferSelect>();
    const photoMap = new Map<number, string>();
    const qrMap = new Map<number, string>();

    if (studentIds.length > 0) {
      const records = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            inArray(attendanceRecords.studentId, studentIds),
            eq(attendanceRecords.attendanceDate, dateParam)
          )
        );
      for (const r of records) recordMap.set(r.studentId, r);

      const photos = await db
        .select({
          id: studentPhotos.id,
          studentId: studentPhotos.studentId,
          imageData: studentPhotos.imageData,
          mimeType: studentPhotos.mimeType,
          storagePath: studentPhotos.storagePath,
          storageStatus: studentPhotos.storageStatus,
        })
        .from(studentPhotos)
        .where(inArray(studentPhotos.studentId, studentIds));
      for (const p of photos) {
        let img = p.imageData;
        if (!img && p.storagePath && p.storageStatus === 'uploaded') {
          const resolved = await resolvePhotoFromStorageIfMissing(
            req as FirebaseRequest,
            'student_photos',
            p.id,
            p.imageData,
            p.storagePath,
            p.mimeType
          );
          if (resolved) img = resolved;
        }
        if (img) photoMap.set(p.studentId, img);
      }

      const passes = await db
        .select({
          studentId: studentQrPasses.studentId,
          tokenValue: studentQrPasses.tokenValue,
        })
        .from(studentQrPasses)
        .where(
          and(inArray(studentQrPasses.studentId, studentIds), eq(studentQrPasses.status, 'active'))
        );
      for (const q of passes) qrMap.set(q.studentId, q.tokenValue);
    }

    const combined = classStudents.map((s) => {
      const rec = recordMap.get(s.id);
      const status = rec?.status || 'not_checked_in';
      return {
        studentId: s.id,
        studentCode: s.studentCode,
        admissionNumber: s.admissionNumber,
        fullName: s.fullName,
        rollNumber: s.rollNumber,
        divisionName: div.name,
        contactVerified: s.contactVerified,
        isDemo: s.isDemo,
        hasPhoto: photoMap.has(s.id),
        photoPreview: photoMap.get(s.id) || null,
        qrToken: qrMap.get(s.id) || null,
        status,
        checkInTime: rec?.checkInTime || null,
        checkOutTime: rec?.checkOutTime || null,
        checkOutMethod: rec?.checkOutMethod || '',
        verificationMethod: rec?.verificationMethod || 'manual_register',
        verificationStatus: rec?.verificationStatus || 'none',
        notes: rec?.notes || '',
      };
    });

    const total = combined.length;
    const checkedIn = combined.filter((r) => r.status === 'present').length;
    const absent = combined.filter((r) => r.status === 'absent').length;
    const notCheckedIn = combined.filter((r) => r.status !== 'present').length;

    let filtered = combined;
    if (filter === 'checked_in') {
      filtered = filtered.filter((r) => r.status === 'present');
    } else if (filter === 'not_checked_in') {
      filtered = filtered.filter((r) => r.status !== 'present');
    }

    if (search) {
      filtered = filtered.filter(
        (r) =>
          r.fullName.toLowerCase().includes(search) ||
          r.rollNumber.toLowerCase().includes(search) ||
          r.studentCode.toLowerCase().includes(search) ||
          (r.admissionNumber && r.admissionNumber.toLowerCase().includes(search))
      );
    }

    if (sort === 'name') {
      filtered.sort((a, b) => a.fullName.localeCompare(b.fullName));
    } else if (sort === 'time') {
      filtered.sort((a, b) => {
        const ta = a.checkInTime ? new Date(a.checkInTime).getTime() : 0;
        const tb = b.checkInTime ? new Date(b.checkInTime).getTime() : 0;
        return tb - ta;
      });
    } else {
      filtered.sort((a, b) =>
        a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true })
      );
    }

    res.json({
      classInfo: { id: cls.id, name: cls.name, academicYear: cls.academicYear },
      divisionInfo: { id: div.id, name: div.name },
      date: dateParam,
      sessionQrToken: session.qrSessionToken,
      counts: { total, checkedIn, notCheckedIn, absent },
      rows: filtered,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get attendance register error:', err);
    res.status(500).json({ error: 'Failed to load attendance register' });
  }
});

router.post('/mark', requireRole('admin', 'teacher'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { studentId, attendanceDate, status, notes, isCorrection } = req.body || {};
    const parsedStudentId = parsePositiveInt(studentId, 'studentId');
    const validStatus = parseEnum(
      status,
      ['present', 'absent', 'not_checked_in'] as const,
      'attendance status'
    );
    const dateParam = parseIsoDate(attendanceDate, todayIsoDate());
    const cleanNotes = sanitizeText(notes, 400);

    const [stu] = await db
      .select()
      .from(students)
      .where(
        and(eq(students.id, parsedStudentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });

    const allowed = await canTeacherAccessClassDivision(authUser, stu.classId, stu.divisionId);
    if (!allowed) {
      return res.status(403).json({ error: 'You are not assigned to this student class' });
    }

    if (authUser.role === 'teacher' && authUser.teacherId) {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(eq(teachers.id, authUser.teacherId))
        .limit(1);
      if (teacherRow && !teacherRow.canMarkAttendance) {
        return res.status(403).json({ error: 'Your account does not have manual attendance permission' });
      }
    }

    const session = await ensureAttendanceSession(
      authUser.organizationId,
      stu.classId,
      stu.divisionId,
      dateParam,
      authUser.id
    );

    const [existingRecord] = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.studentId, stu.id),
          eq(attendanceRecords.attendanceDate, dateParam)
        )
      )
      .limit(1);

    const isAlreadyPresent = existingRecord?.status === 'present' && existingRecord.checkInTime !== null;
    const checkInTime =
      validStatus === 'present'
        ? isAlreadyPresent && !isCorrection
          ? existingRecord.checkInTime
          : new Date()
        : null;
    const nextCheckOutTime = validStatus === 'present' && isAlreadyPresent && !isCorrection
      ? existingRecord.checkOutTime
      : null;
    const nextCheckOutMethod = validStatus === 'present' && isAlreadyPresent && !isCorrection
      ? existingRecord.checkOutMethod
      : '';
    const nextCheckOutByUserId = validStatus === 'present' && isAlreadyPresent && !isCorrection
      ? existingRecord.checkOutByUserId
      : null;
    const verificationStatus = validStatus === 'present' ? 'verified' : 'none';

    const [saved] = await db
      .insert(attendanceRecords)
      .values({
        organizationId: authUser.organizationId,
        sessionId: session.id,
        studentId: stu.id,
        classId: stu.classId,
        divisionId: stu.divisionId,
        attendanceDate: dateParam,
        status: validStatus,
        checkInTime,
        checkOutTime: nextCheckOutTime,
        checkOutMethod: nextCheckOutMethod,
        checkOutByUserId: nextCheckOutByUserId,
        verificationMethod: 'manual_register',
        verificationStatus,
        markedByUserId: authUser.id,
        teacherId: authUser.teacherId,
        notes: cleanNotes,
        isDemo: stu.isDemo,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [attendanceRecords.studentId, attendanceRecords.attendanceDate],
        set: {
          status: validStatus,
          checkInTime,
          checkOutTime: nextCheckOutTime,
          checkOutMethod: nextCheckOutMethod,
          checkOutByUserId: nextCheckOutByUserId,
          verificationMethod: 'manual_register',
          verificationStatus,
          markedByUserId: authUser.id,
          teacherId: authUser.teacherId,
          notes: cleanNotes,
          updatedAt: new Date(),
        },
      })
      .returning();

    const actionLabel = isCorrection
      ? 'Attendance corrected'
      : validStatus === 'present'
        ? 'Attendance confirmed'
        : validStatus === 'absent'
          ? 'Marked absent'
          : 'Check-in cleared';

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: actionLabel,
      entityType: 'attendance',
      entityId: saved.id,
      referenceText: `${stu.fullName} (Roll ${stu.rollNumber}) · ${dateParam}`,
      verificationMethod: 'Manual Register',
      result: validStatus === 'present' ? 'Present' : validStatus === 'absent' ? 'Absent' : 'Not Checked In',
    });

    let smsDispatch: Awaited<ReturnType<typeof triggerAttendanceParentSms>> | null = null;
    if (validStatus === 'present' && saved.checkInTime) {
      try {
        smsDispatch = await triggerAttendanceParentSms({
          organizationId: authUser.organizationId,
          attendanceRecordId: saved.id,
          studentId: stu.id,
          attendanceDate: dateParam,
          eventType: 'check_in',
          eventTimestamp: new Date(saved.checkInTime),
          actorUserId: authUser.id,
          actorUserName: authUser.fullName,
        });
      } catch (smsErr) {
        console.error('Check-in SMS dispatch failed:', smsErr);
      }
    }

    res.json({
      record: saved,
      smsNotification: smsDispatch?.notification
        ? {
            ...smsDispatch.notification,
            recipientPhone: smsDispatch.notification.recipientPhone
              ? maskParentPhoneNumber(smsDispatch.notification.recipientPhone)
              : '',
          }
        : null,
      smsOutcome: buildSmsOutcome(smsDispatch),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Mark attendance error:', err);
    res.status(500).json({ error: 'Failed to save attendance' });
  }
});

router.post('/bulk', requireRole('admin', 'teacher'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { classId, divisionId, attendanceDate, action } = req.body || {};
    const parsedClassId = parsePositiveInt(classId, 'classId');
    const parsedDivisionId = parsePositiveInt(divisionId, 'divisionId');
    const validAction = parseEnum(
      action,
      ['check_in_all', 'check_out_all', 'reset_all'] as const,
      'action'
    );
    const dateParam = parseIsoDate(attendanceDate, todayIsoDate());

    const allowed = await canTeacherAccessClassDivision(
      authUser,
      parsedClassId,
      parsedDivisionId
    );
    if (!allowed) return res.status(403).json({ error: 'Access denied for this class' });

    const [div] = await db
      .select({ id: divisions.id })
      .from(divisions)
      .where(
        and(
          eq(divisions.id, parsedDivisionId),
          eq(divisions.classId, parsedClassId),
          eq(divisions.organizationId, authUser.organizationId)
        )
      )
      .limit(1);
    if (!div) return res.status(404).json({ error: 'Class or division not found' });

    if (authUser.role === 'teacher' && authUser.teacherId) {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(eq(teachers.id, authUser.teacherId))
        .limit(1);
      if (teacherRow && !teacherRow.canMarkAttendance) {
        return res.status(403).json({ error: 'Your account does not have manual attendance permission' });
      }
    }

    const session = await ensureAttendanceSession(
      authUser.organizationId,
      parsedClassId,
      parsedDivisionId,
      dateParam,
      authUser.id
    );

    const classStudents = await db
      .select()
      .from(students)
      .where(
        and(
          eq(students.organizationId, authUser.organizationId),
          eq(students.classId, parsedClassId),
          eq(students.divisionId, parsedDivisionId),
          eq(students.isActive, true)
        )
      );

    const existingRecords = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.classId, parsedClassId),
          eq(attendanceRecords.divisionId, parsedDivisionId),
          eq(attendanceRecords.attendanceDate, dateParam)
        )
      );
    const existingByStudent = new Map(existingRecords.map((r) => [r.studentId, r]));

    let updatedCount = 0;

    if (validAction === 'check_out_all') {
      const now = new Date();
      for (const s of classStudents) {
        const rec = existingByStudent.get(s.id);
        if (!rec || rec.status !== 'present' || !rec.checkInTime || rec.checkOutTime) {
          continue;
        }
        const [updatedRec] = await db
          .update(attendanceRecords)
          .set({
            checkOutTime: now,
            checkOutMethod: 'manual_register',
            checkOutByUserId: authUser.id,
            updatedAt: now,
          })
          .where(
            and(
              eq(attendanceRecords.id, rec.id),
              isNull(attendanceRecords.checkOutTime)
            )
          )
          .returning();

        if (updatedRec) {
          updatedCount++;
          try {
            await triggerAttendanceParentSms({
              organizationId: authUser.organizationId,
              attendanceRecordId: updatedRec.id,
              studentId: s.id,
              attendanceDate: dateParam,
              eventType: 'check_out',
              eventTimestamp: updatedRec.checkOutTime || now,
              actorUserId: authUser.id,
              actorUserName: authUser.fullName,
            });
          } catch (smsErr) {
            console.error('Bulk check-out SMS dispatch failed:', smsErr);
          }
        }
      }
    } else {
      const nextStatus = validAction === 'check_in_all' ? 'present' : 'not_checked_in';
      const now = new Date();

      for (const s of classStudents) {
        const existingRec = existingByStudent.get(s.id);
        if (validAction === 'check_in_all' && existingRec?.status === 'present') {
          // Already checked in; preserve original check-in/out timestamps
          continue;
        }

        const nextTime = validAction === 'check_in_all' ? now : null;
        const [saved] = await db
          .insert(attendanceRecords)
          .values({
            organizationId: authUser.organizationId,
            sessionId: session.id,
            studentId: s.id,
            classId: s.classId,
            divisionId: s.divisionId,
            attendanceDate: dateParam,
            status: nextStatus,
            checkInTime: nextTime,
            checkOutTime: null,
            checkOutMethod: '',
            checkOutByUserId: null,
            verificationMethod: 'manual_register',
            verificationStatus: nextStatus === 'present' ? 'verified' : 'none',
            markedByUserId: authUser.id,
            teacherId: authUser.teacherId,
            isDemo: s.isDemo,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [attendanceRecords.studentId, attendanceRecords.attendanceDate],
            set: {
              status: nextStatus,
              checkInTime: nextTime,
              checkOutTime: null,
              checkOutMethod: '',
              checkOutByUserId: null,
              verificationMethod: 'manual_register',
              verificationStatus: nextStatus === 'present' ? 'verified' : 'none',
              markedByUserId: authUser.id,
              teacherId: authUser.teacherId,
              updatedAt: now,
            },
          })
          .returning();

        updatedCount++;

        if (validAction === 'check_in_all' && saved?.checkInTime) {
          try {
            await triggerAttendanceParentSms({
              organizationId: authUser.organizationId,
              attendanceRecordId: saved.id,
              studentId: s.id,
              attendanceDate: dateParam,
              eventType: 'check_in',
              eventTimestamp: new Date(saved.checkInTime),
              actorUserId: authUser.id,
              actorUserName: authUser.fullName,
            });
          } catch (smsErr) {
            console.error('Bulk check-in SMS dispatch failed:', smsErr);
          }
        }
      }
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action:
        validAction === 'check_in_all'
          ? 'Bulk check-in completed'
          : validAction === 'check_out_all'
            ? 'Bulk check-out completed'
            : 'Bulk check-in reset',
      entityType: 'attendance',
      entityId: session.id,
      referenceText: `Class #${parsedClassId} Div #${parsedDivisionId} (${updatedCount} students updated)`,
      verificationMethod: 'Manual Register',
      result: 'Success',
    });

    res.json({ updated: updatedCount });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Bulk attendance error:', err);
    res.status(500).json({ error: 'Bulk attendance operation failed' });
  }
});

// STEP 2 OF PHOTO VERIFICATION: Verify QR Pass ONLY (DO NOT MARK ATTENDANCE!)
router.post('/qr/verify', requireRole('admin', 'teacher'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const { token, attendanceDate } = req.body || {};
    const rawToken = parseRequiredText(token, 'QR pass token', 256);
    const dateParam = parseIsoDate(attendanceDate, todayIsoDate());

    if (authUser.role === 'teacher' && authUser.teacherId) {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(eq(teachers.id, authUser.teacherId))
        .limit(1);
      if (teacherRow && !teacherRow.canScanQr) {
        return res.status(403).json({ error: 'QR scanning permission is disabled for your account' });
      }
    }

    const tokenHash = sha256(rawToken);

    const [pass] = await db
      .select()
      .from(studentQrPasses)
      .where(
        and(
          eq(studentQrPasses.tokenHash, tokenHash),
          eq(studentQrPasses.organizationId, authUser.organizationId)
        )
      )
      .limit(1);

    if (!pass) {
      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'QR pass scan failed',
        entityType: 'qr_pass',
        referenceText: 'Unrecognized QR token',
        verificationMethod: 'QR Scan',
        result: 'Invalid Pass',
      });
      await createNotification({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        type: 'invalid_pass',
        title: 'Invalid QR Pass Scanned',
        message: 'A scanned QR code did not match any active student pass in this school.',
      });
      return res.status(404).json({ error: 'Invalid QR pass: Pass not recognized.' });
    }

    if (pass.status !== 'active') {
      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'QR pass scan failed',
        entityType: 'qr_pass',
        entityId: pass.id,
        referenceText: 'Revoked QR pass presented',
        verificationMethod: 'QR Scan',
        result: 'Revoked',
      });
      await createNotification({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        type: 'invalid_pass',
        title: 'Revoked QR Pass Rejected',
        message: 'A revoked QR pass was scanned. Ask the student to present their current pass.',
      });
      return res.status(400).json({ error: 'This QR pass has been revoked and is no longer valid.' });
    }

    const [stu] = await db
      .select({
        id: students.id,
        studentCode: students.studentCode,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        classId: students.classId,
        className: classes.name,
        divisionId: students.divisionId,
        divisionName: divisions.name,
        admissionNumber: students.admissionNumber,
        photoConsent: students.photoConsent,
        isActive: students.isActive,
      })
      .from(students)
      .innerJoin(classes, eq(students.classId, classes.id))
      .innerJoin(divisions, eq(students.divisionId, divisions.id))
      .where(eq(students.id, pass.studentId))
      .limit(1);

    if (!stu) {
      return res.status(404).json({ error: 'Student record linked to QR pass not found' });
    }

    if (!stu.isActive) {
      return res.status(400).json({
        error: 'This student account is inactive and cannot be checked in.',
      });
    }

    const allowed = await canTeacherAccessClassDivision(authUser, stu.classId, stu.divisionId);
    if (!allowed) {
      return res.status(403).json({
        error: `Unauthorized: ${stu.fullName} belongs to ${stu.className} - ${stu.divisionName}, which is outside your assigned classes.`,
      });
    }

    // Route QR scan to Exit (Check-out) if student is checked in without checkOutTime, or block if already checked out
    const [existingAttendance] = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.studentId, stu.id),
          eq(attendanceRecords.attendanceDate, dateParam)
        )
      )
      .limit(1);

    if (existingAttendance && existingAttendance.status === 'present' && existingAttendance.checkOutTime) {
      return res.status(409).json({
        error: `${stu.fullName} (Roll ${stu.rollNumber}) has already checked in and checked out for ${dateParam}.`,
        alreadyCheckedIn: true,
        alreadyCheckedOut: true,
        checkInTime: existingAttendance.checkInTime,
        checkOutTime: existingAttendance.checkOutTime,
        student: {
          id: stu.id,
          studentCode: stu.studentCode,
          fullName: stu.fullName,
          rollNumber: stu.rollNumber,
          classId: stu.classId,
          className: stu.className,
          divisionId: stu.divisionId,
          divisionName: stu.divisionName,
        },
      });
    }

    await db
      .update(studentQrPasses)
      .set({ lastScannedAt: new Date() })
      .where(eq(studentQrPasses.id, pass.id));

    const [photo] = await db
      .select()
      .from(studentPhotos)
      .where(eq(studentPhotos.studentId, stu.id))
      .limit(1);

    const resolvedRegisteredPhoto =
      photo && !photo.imageData && photo.storagePath && photo.storageStatus === 'uploaded'
        ? (await resolvePhotoFromStorageIfMissing(
            req as FirebaseRequest,
            'student_photos',
            photo.id,
            photo.imageData,
            photo.storagePath,
            photo.mimeType
          )) ?? photo.imageData
        : photo?.imageData ?? null;

    if (existingAttendance && existingAttendance.status === 'present' && !existingAttendance.checkOutTime) {
      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'QR pass scanned (Exit)',
        entityType: 'qr_pass',
        entityId: pass.id,
        referenceText: `${stu.fullName} (Roll ${stu.rollNumber})`,
        verificationMethod: 'QR Scan (Exit Check-out)',
        result: 'Awaiting Exit Confirmation',
      });

      return res.json({
        scanAction: 'check_out',
        qrPassId: pass.id,
        qrToken: rawToken,
        attendanceDate: dateParam,
        checkInTime: existingAttendance.checkInTime,
        student: stu,
        hasRegisteredPhoto: Boolean(photo && resolvedRegisteredPhoto),
        registeredPhotoData: resolvedRegisteredPhoto,
      });
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'QR pass scanned',
      entityType: 'qr_pass',
      entityId: pass.id,
      referenceText: `${stu.fullName} (Roll ${stu.rollNumber})`,
      verificationMethod: 'QR Scan (Pending Photo Verification)',
      result: 'Awaiting Visual Verification',
    });

    // IMPORTANT: Never mark student present here! Return data for Step 3 (Live Photo Capture) & Step 4 (Side-by-Side Comparison).
    res.json({
      scanAction: 'check_in',
      qrPassId: pass.id,
      qrToken: rawToken,
      attendanceDate: dateParam,
      student: stu,
      hasRegisteredPhoto: Boolean(photo && resolvedRegisteredPhoto),
      registeredPhotoData: resolvedRegisteredPhoto,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('QR verify error:', err);
    res.status(500).json({ error: 'Failed to verify QR pass' });
  }
});

// STEP 5 OF PHOTO VERIFICATION: Confirm Identity & Mark Present OR Reject / Not Verified
router.post('/verify-photo', requireRole('admin', 'teacher'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const {
      studentId,
      qrPassId,
      attendanceDate,
      livePhotoData,
      result,
      rejectionReason,
      continuousMode,
    } = req.body || {};

    const isContinuousMode = continuousMode === true;
    const parsedStudentId = parsePositiveInt(studentId, 'studentId');
    const parsedQrPassId = parseOptionalPositiveInt(qrPassId, 'qrPassId');
    const validResult = parseEnum(result, ['confirmed', 'rejected'] as const, 'verification result');
    const validPhoto = validateImageDataUri(livePhotoData);
    const dateParam = parseIsoDate(attendanceDate, todayIsoDate());
    const cleanRejectionReason = sanitizeText(rejectionReason, 300);

    const [stu] = await db
      .select()
      .from(students)
      .where(
        and(eq(students.id, parsedStudentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });
    if (!stu.isActive) {
      return res.status(400).json({ error: 'This student account is inactive.' });
    }

    const allowed = await canTeacherAccessClassDivision(authUser, stu.classId, stu.divisionId);
    if (!allowed) {
      return res.status(403).json({ error: 'Unauthorized: Student is outside your assigned classes' });
    }

    if (parsedQrPassId) {
      const [ownedPass] = await db
        .select({ id: studentQrPasses.id })
        .from(studentQrPasses)
        .where(
          and(
            eq(studentQrPasses.id, parsedQrPassId),
            eq(studentQrPasses.studentId, stu.id),
            eq(studentQrPasses.organizationId, authUser.organizationId)
          )
        )
        .limit(1);
      if (!ownedPass) {
        return res.status(400).json({ error: 'QR pass does not match this student' });
      }
    }

    if (authUser.role === 'teacher' && authUser.teacherId) {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(eq(teachers.id, authUser.teacherId))
        .limit(1);
      if (teacherRow && isContinuousMode && !teacherRow.canScanQr) {
        return res.status(403).json({
          error: 'QR scanning permission is disabled for your account',
        });
      }
      if (teacherRow && !teacherRow.canManualVerify) {
        return res.status(403).json({
          error: 'Your account does not have permission to confirm or reject photo verifications',
        });
      }
    }

    const [org] = await db
      .select({ settings: organizations.settings })
      .from(organizations)
      .where(eq(organizations.id, authUser.organizationId))
      .limit(1);
    const requirePhotoConsent = org?.settings?.requirePhotoConsent !== false;
    if (validResult === 'confirmed' && requirePhotoConsent && !stu.photoConsent) {
      return res.status(403).json({
        error:
          'Photo consent is not on file for this student. Attendance was not marked Present. Ask an administrator to record consent first.',
        missingPhotoConsent: true,
      });
    }

    const commaIdx = validPhoto.dataUri.indexOf(',');
    const photoSizeBytes =
      commaIdx >= 0 ? Buffer.from(validPhoto.dataUri.slice(commaIdx + 1), 'base64').length : 0;
    const photoContentHash = sha256(validPhoto.dataUri);

    const session = await ensureAttendanceSession(
      authUser.organizationId,
      stu.classId,
      stu.divisionId,
      dateParam,
      authUser.id
    );

    const sqlite = getSqliteClient();
    const now = new Date();
    const nowSec = Math.floor(now.getTime() / 1000);
    const isDemoInt = stu.isDemo ? 1 : 0;
    const rejectionNote = cleanRejectionReason || 'Visual photo mismatch';
    const confirmNote = isContinuousMode ? 'Continuous QR check-in' : '';

    type ExistingAttendanceRow = {
      id: number;
      status: string;
      check_in_time: number | null;
      check_out_time: number | null;
    };

    const txOutcome = sqlite.transaction(() => {
      if (validResult === 'confirmed') {
        const existing = sqlite
          .prepare(
            'SELECT id, status, check_in_time, check_out_time FROM attendance_records WHERE student_id = ? AND attendance_date = ? LIMIT 1'
          )
          .get(stu.id, dateParam) as ExistingAttendanceRow | undefined;

        if (existing && existing.status === 'present' && existing.check_in_time != null) {
          return { conflict: true as const, existing };
        }
      }

      // Save verification photo FIRST inside the same transaction; if this fails, attendance is never marked Present.
      const photoInsert = sqlite
        .prepare(
          `INSERT INTO photo_verification_records (
            organization_id, student_id, attendance_date, qr_pass_id,
            live_photo_data, size_bytes, content_hash,
            verification_result, rejection_reason,
            verified_by_user_id, teacher_id, verified_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          authUser.organizationId,
          stu.id,
          dateParam,
          parsedQrPassId ?? null,
          validPhoto.dataUri,
          photoSizeBytes,
          photoContentHash,
          validResult,
          cleanRejectionReason,
          authUser.id,
          authUser.teacherId ?? null,
          nowSec
        );

      const photoRecordId = Number(photoInsert.lastInsertRowid);
      if (!photoRecordId) {
        throw new Error('Failed to store verification photo');
      }

      if (validResult === 'confirmed') {
        sqlite
          .prepare(
            `INSERT INTO attendance_records (
              organization_id, session_id, student_id, class_id, division_id,
              attendance_date, status, check_in_time, check_out_time,
              check_out_method, check_out_by_user_id,
              verification_method, verification_status,
              marked_by_user_id, teacher_id, notes, is_demo, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'present', ?, NULL, '', NULL, 'qr_photo_verification', 'verified', ?, ?, ?, ?, ?)
            ON CONFLICT(student_id, attendance_date) DO UPDATE SET
              status = 'present',
              check_in_time = excluded.check_in_time,
              check_out_time = NULL,
              check_out_method = '',
              check_out_by_user_id = NULL,
              verification_method = 'qr_photo_verification',
              verification_status = 'verified',
              marked_by_user_id = excluded.marked_by_user_id,
              teacher_id = excluded.teacher_id,
              notes = excluded.notes,
              updated_at = excluded.updated_at`
          )
          .run(
            authUser.organizationId,
            session.id,
            stu.id,
            stu.classId,
            stu.divisionId,
            dateParam,
            nowSec,
            authUser.id,
            authUser.teacherId ?? null,
            confirmNote,
            isDemoInt,
            nowSec
          );
      } else {
        sqlite
          .prepare(
            `INSERT INTO attendance_records (
              organization_id, session_id, student_id, class_id, division_id,
              attendance_date, status, check_in_time, check_out_time,
              check_out_method, check_out_by_user_id,
              verification_method, verification_status,
              marked_by_user_id, teacher_id, notes, is_demo, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'not_checked_in', NULL, NULL, '', NULL, 'qr_photo_verification', 'rejected', ?, ?, ?, ?, ?)
            ON CONFLICT(student_id, attendance_date) DO UPDATE SET
              status = 'not_checked_in',
              check_in_time = NULL,
              check_out_time = NULL,
              check_out_method = '',
              check_out_by_user_id = NULL,
              verification_method = 'qr_photo_verification',
              verification_status = 'rejected',
              marked_by_user_id = excluded.marked_by_user_id,
              teacher_id = excluded.teacher_id,
              notes = excluded.notes,
              updated_at = excluded.updated_at`
          )
          .run(
            authUser.organizationId,
            session.id,
            stu.id,
            stu.classId,
            stu.divisionId,
            dateParam,
            authUser.id,
            authUser.teacherId ?? null,
            rejectionNote,
            isDemoInt,
            nowSec
          );
      }

      const savedRow = sqlite
        .prepare('SELECT id FROM attendance_records WHERE student_id = ? AND attendance_date = ? LIMIT 1')
        .get(stu.id, dateParam) as { id: number } | undefined;

      return { conflict: false as const, photoRecordId, attendanceRecordId: savedRow?.id ?? 0 };
    }).immediate();

    if (txOutcome.conflict) {
      const alreadyCheckedOut = txOutcome.existing.check_out_time != null;
      return res.status(409).json({
        error: alreadyCheckedOut
          ? `${stu.fullName} (Roll ${stu.rollNumber}) has already checked in and checked out for ${dateParam}.`
          : `${stu.fullName} (Roll ${stu.rollNumber}) is already checked in for ${dateParam}.`,
        alreadyCheckedIn: true,
        alreadyCheckedOut,
        checkInTime: txOutcome.existing.check_in_time
          ? new Date(txOutcome.existing.check_in_time * 1000).toISOString()
          : null,
        checkOutTime: txOutcome.existing.check_out_time
          ? new Date(txOutcome.existing.check_out_time * 1000).toISOString()
          : null,
      });
    }

    const [record] = await db
      .select()
      .from(attendanceRecords)
      .where(eq(attendanceRecords.id, txOutcome.attendanceRecordId))
      .limit(1);

    if (validResult === 'confirmed') {
      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: isContinuousMode ? 'Attendance confirmed (Continuous Scan)' : 'Attendance confirmed',
        entityType: 'attendance',
        entityId: record.id,
        referenceText: `${stu.fullName} (Roll ${stu.rollNumber}) · ${dateParam}`,
        verificationMethod: isContinuousMode
          ? 'Continuous QR + Photo Capture'
          : 'QR + Visual Photo Verification',
        result: 'Present',
      });

      await createNotification({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        type: 'attendance_confirmed',
        title: 'Identity Verified & Checked In',
        message: `${stu.fullName} (Roll ${stu.rollNumber}) verified with photo and marked Present.`,
      });

      let smsDispatch: Awaited<ReturnType<typeof triggerAttendanceParentSms>> | null = null;
      try {
        smsDispatch = await triggerAttendanceParentSms({
          organizationId: authUser.organizationId,
          attendanceRecordId: record.id,
          studentId: stu.id,
          attendanceDate: dateParam,
          eventType: 'check_in',
          eventTimestamp: new Date(record.checkInTime || now),
          actorUserId: authUser.id,
          actorUserName: authUser.fullName,
        });
      } catch (smsErr) {
        console.error('Photo verify check-in SMS dispatch failed:', smsErr);
      }

      return res.json({
        status: 'present',
        photoRecordId: txOutcome.photoRecordId,
        record,
        smsNotification: smsDispatch?.notification
          ? {
              ...smsDispatch.notification,
              recipientPhone: smsDispatch.notification.recipientPhone
                ? maskParentPhoneNumber(smsDispatch.notification.recipientPhone)
                : '',
            }
          : null,
        smsOutcome: buildSmsOutcome(smsDispatch),
      });
    } else {
      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'Attendance rejected',
        entityType: 'photo_verification',
        entityId: stu.id,
        referenceText: `${stu.fullName} (Roll ${stu.rollNumber}) · ${dateParam}`,
        verificationMethod: 'QR + Visual Photo Verification',
        result: `Rejected${cleanRejectionReason ? `: ${cleanRejectionReason}` : ''}`,
      });

      await createNotification({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        type: 'verification_rejected',
        title: 'Identity Verification Rejected',
        message: `${stu.fullName} (Roll ${stu.rollNumber}) was NOT marked present (${rejectionNote}).`,
      });

      return res.json({ status: 'not_checked_in', record });
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Verify photo error:', err);
    res.status(500).json({ error: 'Failed to record photo verification' });
  }
});

// SECTION 9: Manual ID Card Verification (Fallback when no registered photo or camera broken)
router.post('/manual-id-verify', requireRole('admin', 'teacher'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { studentId, attendanceDate, idDocumentType, reason } = req.body || {};
    const parsedStudentId = parsePositiveInt(studentId, 'studentId');
    const cleanDocType = parseRequiredText(idDocumentType, 'ID document type', 100);
    const cleanReason = parseRequiredText(reason, 'Manual verification reason', 300);
    const dateParam = parseIsoDate(attendanceDate, todayIsoDate());

    if (authUser.role === 'teacher' && authUser.teacherId) {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(eq(teachers.id, authUser.teacherId))
        .limit(1);
      if (teacherRow && !teacherRow.canManualVerify) {
        return res.status(403).json({ error: 'Manual ID verification permission is disabled' });
      }
    }

    const [stu] = await db
      .select()
      .from(students)
      .where(
        and(eq(students.id, parsedStudentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });

    const allowed = await canTeacherAccessClassDivision(authUser, stu.classId, stu.divisionId);
    if (!allowed) {
      return res.status(403).json({ error: 'Unauthorized: Student is outside your assigned classes' });
    }

    await db.insert(manualIdVerifications).values({
      organizationId: authUser.organizationId,
      studentId: stu.id,
      attendanceDate: dateParam,
      idDocumentType: cleanDocType,
      reason: cleanReason,
      verifiedByUserId: authUser.id,
      teacherId: authUser.teacherId,
    });

    const session = await ensureAttendanceSession(
      authUser.organizationId,
      stu.classId,
      stu.divisionId,
      dateParam,
      authUser.id
    );

    const checkInTime = new Date();
    const [record] = await db
      .insert(attendanceRecords)
      .values({
        organizationId: authUser.organizationId,
        sessionId: session.id,
        studentId: stu.id,
        classId: stu.classId,
        divisionId: stu.divisionId,
        attendanceDate: dateParam,
        status: 'present',
        checkInTime,
        checkOutTime: null,
        checkOutMethod: '',
        checkOutByUserId: null,
        verificationMethod: 'manual_id_verification',
        verificationStatus: 'verified',
        markedByUserId: authUser.id,
        teacherId: authUser.teacherId,
        notes: `ID Card: ${cleanDocType} (${cleanReason})`,
        isDemo: stu.isDemo,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [attendanceRecords.studentId, attendanceRecords.attendanceDate],
        set: {
          status: 'present',
          checkInTime,
          checkOutTime: null,
          checkOutMethod: '',
          checkOutByUserId: null,
          verificationMethod: 'manual_id_verification',
          verificationStatus: 'verified',
          markedByUserId: authUser.id,
          teacherId: authUser.teacherId,
          notes: `ID Card: ${cleanDocType} (${cleanReason})`,
          updatedAt: new Date(),
        },
      })
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Manual ID verification',
      entityType: 'attendance',
      entityId: record.id,
      referenceText: `${stu.fullName} (Roll ${stu.rollNumber}) · ${cleanDocType}`,
      verificationMethod: 'Manual ID Verification',
      result: 'Present',
    });

    await createNotification({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      type: 'attendance_confirmed',
      title: 'Manual ID Verified & Checked In',
      message: `${stu.fullName} verified via ${cleanDocType} and marked Present.`,
    });

    let smsDispatch: Awaited<ReturnType<typeof triggerAttendanceParentSms>> | null = null;
    try {
      smsDispatch = await triggerAttendanceParentSms({
        organizationId: authUser.organizationId,
        attendanceRecordId: record.id,
        studentId: stu.id,
        attendanceDate: dateParam,
        eventType: 'check_in',
        eventTimestamp: new Date(record.checkInTime || checkInTime),
        actorUserId: authUser.id,
        actorUserName: authUser.fullName,
      });
    } catch (smsErr) {
      console.error('Manual ID check-in SMS dispatch failed:', smsErr);
    }

    res.json({
      status: 'present',
      record,
      smsNotification: smsDispatch?.notification
        ? {
            ...smsDispatch.notification,
            recipientPhone: smsDispatch.notification.recipientPhone
              ? maskParentPhoneNumber(smsDispatch.notification.recipientPhone)
              : '',
          }
        : null,
      smsOutcome: buildSmsOutcome(smsDispatch),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Manual ID verify error:', err);
    res.status(500).json({ error: 'Failed to complete manual ID verification' });
  }
});

// Student Check-out (requires prior check-in, prevents duplicate check-outs, sends parent Check-out SMS after DB save)
router.post('/checkout', requireRole('admin', 'teacher'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const { studentId, qrToken, attendanceDate, method } = req.body || {};
    const dateParam = parseIsoDate(attendanceDate, todayIsoDate());
    const checkOutMethod = method
      ? parseEnum(method, ['manual_register', 'qr_pass'] as const, 'check-out method')
      : qrToken
        ? 'qr_pass'
        : 'manual_register';

    if (authUser.role === 'teacher' && authUser.teacherId) {
      const [teacherRow] = await db
        .select()
        .from(teachers)
        .where(eq(teachers.id, authUser.teacherId))
        .limit(1);
      if (teacherRow) {
        if (checkOutMethod === 'qr_pass' && !teacherRow.canScanQr) {
          return res.status(403).json({ error: 'QR scanning permission is disabled for your account' });
        }
        if (checkOutMethod === 'manual_register' && !teacherRow.canMarkAttendance) {
          return res.status(403).json({ error: 'Your account does not have attendance marking permission' });
        }
      }
    }

    let resolvedStudentId: number;
    if (qrToken) {
      const rawToken = parseRequiredText(qrToken, 'QR pass token', 256);
      const tokenHash = sha256(rawToken);
      const [pass] = await db
        .select()
        .from(studentQrPasses)
        .where(
          and(
            eq(studentQrPasses.tokenHash, tokenHash),
            eq(studentQrPasses.organizationId, authUser.organizationId)
          )
        )
        .limit(1);
      if (!pass || pass.status !== 'active') {
        return res.status(404).json({ error: 'Invalid or revoked QR pass' });
      }
      await db
        .update(studentQrPasses)
        .set({ lastScannedAt: new Date() })
        .where(eq(studentQrPasses.id, pass.id));
      resolvedStudentId = pass.studentId;
    } else {
      resolvedStudentId = parsePositiveInt(studentId, 'studentId');
    }

    const [stu] = await db
      .select()
      .from(students)
      .where(
        and(eq(students.id, resolvedStudentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });
    if (!stu.isActive) {
      return res.status(400).json({ error: 'This student account is inactive.' });
    }

    const allowed = await canTeacherAccessClassDivision(authUser, stu.classId, stu.divisionId);
    if (!allowed) {
      return res.status(403).json({ error: 'You are not assigned to this student class' });
    }

    const [existingRecord] = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.studentId, stu.id),
          eq(attendanceRecords.attendanceDate, dateParam)
        )
      )
      .limit(1);

    if (!existingRecord || existingRecord.status !== 'present' || !existingRecord.checkInTime) {
      return res.status(400).json({
        error: `${stu.fullName} must be checked in on ${dateParam} before checking out.`,
      });
    }

    if (existingRecord.checkOutTime) {
      return res.status(409).json({
        error: `${stu.fullName} (Roll ${stu.rollNumber}) has already checked out on ${dateParam}.`,
        alreadyCheckedOut: true,
        checkOutTime: existingRecord.checkOutTime,
      });
    }

    const checkOutTime = new Date();
    const updatedRows = await db
      .update(attendanceRecords)
      .set({
        checkOutTime,
        checkOutMethod,
        checkOutByUserId: authUser.id,
        updatedAt: checkOutTime,
      })
      .where(
        and(
          eq(attendanceRecords.id, existingRecord.id),
          eq(attendanceRecords.status, 'present'),
          isNull(attendanceRecords.checkOutTime)
        )
      )
      .returning();

    if (updatedRows.length === 0) {
      return res.status(409).json({
        error: `${stu.fullName} has already checked out on ${dateParam}.`,
        alreadyCheckedOut: true,
      });
    }

    const updatedRecord = updatedRows[0];

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Student checked out',
      entityType: 'attendance',
      entityId: updatedRecord.id,
      referenceText: `${stu.fullName} (Roll ${stu.rollNumber}) · ${dateParam}`,
      verificationMethod: checkOutMethod === 'qr_pass' ? 'QR Check-out' : 'Manual Register Check-out',
      result: 'Checked Out',
    });

    await createNotification({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      type: 'attendance_checkout',
      title: 'Student Checked Out',
      message: `${stu.fullName} (Roll ${stu.rollNumber}) checked out for ${dateParam}.`,
    });

    let smsDispatch: Awaited<ReturnType<typeof triggerAttendanceParentSms>> | null = null;
    try {
      smsDispatch = await triggerAttendanceParentSms({
        organizationId: authUser.organizationId,
        attendanceRecordId: updatedRecord.id,
        studentId: stu.id,
        attendanceDate: dateParam,
        eventType: 'check_out',
        eventTimestamp: new Date(updatedRecord.checkOutTime || checkOutTime),
        actorUserId: authUser.id,
        actorUserName: authUser.fullName,
      });
    } catch (smsErr) {
      console.error('Check-out SMS dispatch failed:', smsErr);
    }

    res.json({
      status: 'checked_out',
      record: updatedRecord,
      smsNotification: smsDispatch?.notification
        ? {
            ...smsDispatch.notification,
            recipientPhone: smsDispatch.notification.recipientPhone
              ? maskParentPhoneNumber(smsDispatch.notification.recipientPhone)
              : '',
          }
        : null,
      smsOutcome: buildSmsOutcome(smsDispatch),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Check-out error:', err);
    res.status(500).json({ error: 'Failed to record check-out' });
  }
});

// Admin-only retention cleanup: removes expired verification photos older than photoRetentionDays while preserving attendance records
router.post('/photos/purge-expired', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authUser = req.authUser!;
    const [org] = await db
      .select({ settings: organizations.settings })
      .from(organizations)
      .where(eq(organizations.id, authUser.organizationId))
      .limit(1);

    const rawRetention = Number(org?.settings?.photoRetentionDays ?? 365);
    const retentionDays = Number.isFinite(rawRetention)
      ? Math.min(3650, Math.max(30, Math.floor(rawRetention)))
      : 365;
    const cutoffMs = Date.now() - retentionDays * 86_400_000;
    const cutoffSec = Math.floor(cutoffMs / 1000);
    const cutoffDate = new Date(cutoffMs).toISOString().slice(0, 10);

    const sqlite = getSqliteClient();
    const result = sqlite
      .prepare('DELETE FROM photo_verification_records WHERE organization_id = ? AND verified_at < ?')
      .run(authUser.organizationId, cutoffSec);
    const purgedCount = Number(result.changes || 0);

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Expired verification photos purged',
      entityType: 'photo_verification',
      referenceText: `${purgedCount} photo(s) older than ${retentionDays} days (before ${cutoffDate})`,
      verificationMethod: 'Retention Policy',
      result: purgedCount > 0 ? 'Purged' : 'None Expired',
    });

    return res.json({ purgedCount, retentionDays, cutoffDate });
  } catch (err) {
    console.error('Purge expired verification photos error:', err);
    return res.status(500).json({ error: 'Failed to purge expired verification photos' });
  }
});

export default router;
