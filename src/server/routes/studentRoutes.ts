import { Router } from 'express';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  attendanceRecords,
  classes,
  divisions,
  importHistory,
  organizations,
  studentPhotos,
  studentQrPasses,
  students,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  canTeacherAccessClassDivision,
  getTeacherAssignedScope,
  requireAuth,
  requireRole,
} from '../auth.ts';
import {
  createNotification,
  generateCode,
  generateOpaqueQrToken,
  logActivity,
} from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseBoundedInt,
  parseEmail,
  parseOptionalPositiveInt,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  validateImageDataUri,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

router.get('/', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const classIdFilter = parseOptionalPositiveInt(req.query.classId, 'classId');
    const divisionIdFilter = parseOptionalPositiveInt(req.query.divisionId, 'divisionId');
    const search = sanitizeText(req.query.search, 100).toLowerCase();
    const sortBy = req.query.sort === 'name' ? 'name' : 'roll';

    let rows = await db
      .select({
        id: students.id,
        studentCode: students.studentCode,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        classId: students.classId,
        className: classes.name,
        divisionId: students.divisionId,
        divisionName: divisions.name,
        email: students.email,
        phone: students.phone,
        guardianName: students.guardianName,
        guardianContact: students.guardianContact,
        address: students.address,
        dateOfBirth: students.dateOfBirth,
        admissionNumber: students.admissionNumber,
        notes: students.notes,
        photoConsent: students.photoConsent,
        photoConsentAt: students.photoConsentAt,
        isDemo: students.isDemo,
        isActive: students.isActive,
        createdAt: students.createdAt,
      })
      .from(students)
      .innerJoin(classes, eq(students.classId, classes.id))
      .innerJoin(divisions, eq(students.divisionId, divisions.id))
      .where(
        and(eq(students.organizationId, authUser.organizationId), eq(students.isActive, true))
      );

    if (authUser.role === 'teacher') {
      const scope = await getTeacherAssignedScope(authUser.teacherId);
      rows = rows.filter((s) =>
        scope.assignments.some(
          (a) => a.classId === s.classId && (a.divisionId === null || a.divisionId === s.divisionId)
        )
      );
    } else if (authUser.role === 'student') {
      rows = rows.filter((s) => s.id === authUser.studentId);
    }

    if (classIdFilter) rows = rows.filter((r) => r.classId === classIdFilter);
    if (divisionIdFilter) rows = rows.filter((r) => r.divisionId === divisionIdFilter);
    if (search) {
      rows = rows.filter(
        (r) =>
          r.fullName.toLowerCase().includes(search) ||
          r.rollNumber.toLowerCase().includes(search) ||
          r.studentCode.toLowerCase().includes(search) ||
          (r.email || '').toLowerCase().includes(search)
      );
    }

    if (sortBy === 'name') {
      rows.sort((a, b) => a.fullName.localeCompare(b.fullName));
    } else {
      rows.sort((a, b) =>
        a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true })
      );
    }

    const studentIds = rows.map((r) => r.id);
    const photoSet = new Set<number>();
    const activePassMap = new Map<number, { id: number; status: string; issuedAt: Date }>();

    if (studentIds.length > 0) {
      const photos = await db
        .select({ studentId: studentPhotos.studentId })
        .from(studentPhotos)
        .where(inArray(studentPhotos.studentId, studentIds));
      for (const p of photos) photoSet.add(p.studentId);

      const passes = await db
        .select({
          id: studentQrPasses.id,
          studentId: studentQrPasses.studentId,
          status: studentQrPasses.status,
          issuedAt: studentQrPasses.issuedAt,
        })
        .from(studentQrPasses)
        .where(inArray(studentQrPasses.studentId, studentIds))
        .orderBy(desc(studentQrPasses.issuedAt));
      for (const p of passes) {
        if (!activePassMap.has(p.studentId)) {
          activePassMap.set(p.studentId, { id: p.id, status: p.status, issuedAt: p.issuedAt });
        }
      }
    }

    const enriched = rows.map((r) => ({
      ...r,
      hasPhoto: photoSet.has(r.id),
      qrPassStatus: activePassMap.get(r.id)?.status || 'none',
    }));

    res.json({ students: enriched });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get students error:', err);
    res.status(500).json({ error: 'Failed to load students' });
  }
});

router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [student] = await db
      .select({
        id: students.id,
        studentCode: students.studentCode,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        classId: students.classId,
        className: classes.name,
        divisionId: students.divisionId,
        divisionName: divisions.name,
        email: students.email,
        phone: students.phone,
        guardianName: students.guardianName,
        guardianContact: students.guardianContact,
        address: students.address,
        dateOfBirth: students.dateOfBirth,
        admissionNumber: students.admissionNumber,
        notes: students.notes,
        photoConsent: students.photoConsent,
        photoConsentAt: students.photoConsentAt,
        isDemo: students.isDemo,
        createdAt: students.createdAt,
      })
      .from(students)
      .innerJoin(classes, eq(students.classId, classes.id))
      .innerJoin(divisions, eq(students.divisionId, divisions.id))
      .where(
        and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);

    if (!student) return res.status(404).json({ error: 'Student not found' });

    if (authUser.role === 'student' && authUser.studentId !== student.id) {
      return res.status(403).json({ error: 'Unauthorized to view another student profile' });
    }
    if (authUser.role === 'teacher') {
      const allowed = await canTeacherAccessClassDivision(
        authUser,
        student.classId,
        student.divisionId
      );
      if (!allowed) {
        return res.status(403).json({ error: 'Unauthorized: Student is outside your assigned classes' });
      }
    }

    const [photo] = await db
      .select({
        id: studentPhotos.id,
        consentGiven: studentPhotos.consentGiven,
        consentBy: studentPhotos.consentBy,
        retentionDays: studentPhotos.retentionDays,
        updatedAt: studentPhotos.updatedAt,
      })
      .from(studentPhotos)
      .where(eq(studentPhotos.studentId, student.id))
      .limit(1);

    const [qrPass] = await db
      .select({
        id: studentQrPasses.id,
        tokenValue: studentQrPasses.tokenValue,
        status: studentQrPasses.status,
        issuedAt: studentQrPasses.issuedAt,
        revokedAt: studentQrPasses.revokedAt,
        lastScannedAt: studentQrPasses.lastScannedAt,
      })
      .from(studentQrPasses)
      .where(eq(studentQrPasses.studentId, student.id))
      .orderBy(desc(studentQrPasses.issuedAt))
      .limit(1);

    const [org] = await db
      .select({ settings: organizations.settings })
      .from(organizations)
      .where(eq(organizations.id, authUser.organizationId))
      .limit(1);

    let history: Array<{
      id: number;
      attendanceDate: string;
      status: string;
      checkInTime: Date | null;
      checkOutTime: Date | null;
      verificationMethod: string | null;
      verificationStatus: string | null;
    }> = [];

    if (authUser.role !== 'student' || org?.settings?.allowStudentHistory !== false) {
      history = await db
        .select({
          id: attendanceRecords.id,
          attendanceDate: attendanceRecords.attendanceDate,
          status: attendanceRecords.status,
          checkInTime: attendanceRecords.checkInTime,
          checkOutTime: attendanceRecords.checkOutTime,
          verificationMethod: attendanceRecords.verificationMethod,
          verificationStatus: attendanceRecords.verificationStatus,
        })
        .from(attendanceRecords)
        .where(eq(attendanceRecords.studentId, student.id))
        .orderBy(desc(attendanceRecords.attendanceDate))
        .limit(60);
    }

    res.json({
      student,
      photoMeta: photo || null,
      qrPass: qrPass || null,
      history,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get student detail error:', err);
    res.status(500).json({ error: 'Failed to load student profile' });
  }
});

router.get('/:id/photo', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [student] = await db
      .select()
      .from(students)
      .where(
        and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);

    if (!student) return res.status(404).json({ error: 'Student not found' });

    if (authUser.role === 'student' && authUser.studentId !== student.id) {
      return res.status(403).json({ error: 'Access to student photograph denied' });
    }
    if (authUser.role === 'teacher') {
      const allowed = await canTeacherAccessClassDivision(
        authUser,
        student.classId,
        student.divisionId
      );
      if (!allowed) {
        return res.status(403).json({ error: 'Access to student photograph denied' });
      }
    }

    const [photo] = await db
      .select()
      .from(studentPhotos)
      .where(eq(studentPhotos.studentId, studentId))
      .limit(1);

    if (!photo) return res.status(404).json({ error: 'No registered photograph on file' });

    res.json({
      imageData: photo.imageData,
      mimeType: photo.mimeType,
      consentGiven: photo.consentGiven,
      consentBy: photo.consentBy,
      retentionDays: photo.retentionDays,
      updatedAt: photo.updatedAt,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get student photo error:', err);
    res.status(500).json({ error: 'Failed to load photograph' });
  }
});

router.post('/', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const {
      fullName,
      rollNumber,
      classId,
      divisionId,
      photoData,
      photoConsent,
      consentBy,
      email,
      phone,
      guardianName,
      guardianContact,
      address,
      dateOfBirth,
      admissionNumber,
      notes,
    } = req.body || {};

    const cleanFullName = parseRequiredText(fullName, 'Student full name', 120);
    const cleanRollNumber = parseRequiredText(rollNumber, 'Roll number', 40);
    const parsedClassId = parsePositiveInt(classId, 'class ID');
    const parsedDivisionId = parsePositiveInt(divisionId, 'division ID');
    const validPhoto = validateImageDataUri(photoData);

    if (photoConsent !== true) {
      return res.status(400).json({
        error: 'Student or parent/guardian consent is required before storing a photograph.',
      });
    }

    const [cls] = await db
      .select({ id: classes.id })
      .from(classes)
      .where(and(eq(classes.id, parsedClassId), eq(classes.organizationId, authUser.organizationId)))
      .limit(1);
    if (!cls) {
      return res.status(404).json({ error: 'Selected class not found' });
    }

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
    if (!div) {
      return res.status(400).json({ error: 'Selected division does not belong to the chosen class' });
    }

    const cleanEmail = parseEmail(email, false);
    const cleanGuardianName = sanitizeText(guardianName, 120);
    const cleanConsentBy = sanitizeText(consentBy, 120) || cleanGuardianName || cleanFullName;

    const [org] = await db
      .select({ settings: organizations.settings })
      .from(organizations)
      .where(eq(organizations.id, authUser.organizationId))
      .limit(1);

    const studentCode = generateCode('STU');
    const [created] = await db
      .insert(students)
      .values({
        organizationId: authUser.organizationId,
        studentCode,
        fullName: cleanFullName,
        rollNumber: cleanRollNumber,
        classId: parsedClassId,
        divisionId: parsedDivisionId,
        email: cleanEmail,
        phone: sanitizeText(phone, 40),
        guardianName: cleanGuardianName,
        guardianContact: sanitizeText(guardianContact, 80),
        address: sanitizeText(address, 300),
        dateOfBirth: sanitizeText(dateOfBirth, 20),
        admissionNumber: sanitizeText(admissionNumber, 60),
        notes: sanitizeText(notes, 500),
        photoConsent: true,
        photoConsentAt: new Date(),
        isDemo: false,
      })
      .returning();

    await db.insert(studentPhotos).values({
      organizationId: authUser.organizationId,
      studentId: created.id,
      mimeType: validPhoto.mimeType,
      imageData: validPhoto.dataUri,
      consentGiven: true,
      consentBy: cleanConsentBy,
      retentionDays: org?.settings?.photoRetentionDays || 365,
      capturedByUserId: authUser.id,
    });

    const qr = generateOpaqueQrToken();
    const [qrPass] = await db
      .insert(studentQrPasses)
      .values({
        organizationId: authUser.organizationId,
        studentId: created.id,
        tokenHash: qr.tokenHash,
        tokenValue: qr.tokenValue,
        status: 'active',
      })
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Student added',
      entityType: 'student',
      entityId: created.id,
      referenceText: `${created.fullName} (Roll ${created.rollNumber})`,
      result: 'Success',
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Photo uploaded',
      entityType: 'student_photo',
      entityId: created.id,
      referenceText: `${created.fullName} (Consent recorded)`,
      result: 'Success',
    });

    res.status(201).json({ student: created, qrPass });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Create student error:', err);
    res.status(400).json({
      error: 'Failed to register student. Check for duplicate roll number in this class and division.',
    });
  }
});

router.patch('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');
    const body = req.body || {};

    const [existing] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Student not found' });

    const nextClassId =
      body.classId !== undefined ? parsePositiveInt(body.classId, 'class ID') : existing.classId;
    const nextDivisionId =
      body.divisionId !== undefined
        ? parsePositiveInt(body.divisionId, 'division ID')
        : existing.divisionId;

    if (body.classId !== undefined || body.divisionId !== undefined) {
      const [div] = await db
        .select({ id: divisions.id })
        .from(divisions)
        .where(
          and(
            eq(divisions.id, nextDivisionId),
            eq(divisions.classId, nextClassId),
            eq(divisions.organizationId, authUser.organizationId)
          )
        )
        .limit(1);
      if (!div) {
        return res.status(400).json({ error: 'Selected division does not belong to the chosen class' });
      }
    }

    const [updated] = await db
      .update(students)
      .set({
        ...(body.fullName !== undefined
          ? { fullName: parseRequiredText(body.fullName, 'Student full name', 120) }
          : {}),
        ...(body.rollNumber !== undefined
          ? { rollNumber: parseRequiredText(body.rollNumber, 'Roll number', 40) }
          : {}),
        classId: nextClassId,
        divisionId: nextDivisionId,
        ...(body.email !== undefined ? { email: parseEmail(body.email, false) } : {}),
        ...(body.phone !== undefined ? { phone: sanitizeText(body.phone, 40) } : {}),
        ...(body.guardianName !== undefined
          ? { guardianName: sanitizeText(body.guardianName, 120) }
          : {}),
        ...(body.guardianContact !== undefined
          ? { guardianContact: sanitizeText(body.guardianContact, 80) }
          : {}),
        ...(body.address !== undefined ? { address: sanitizeText(body.address, 300) } : {}),
        ...(body.dateOfBirth !== undefined
          ? { dateOfBirth: sanitizeText(body.dateOfBirth, 20) }
          : {}),
        ...(body.admissionNumber !== undefined
          ? { admissionNumber: sanitizeText(body.admissionNumber, 60) }
          : {}),
        ...(body.notes !== undefined ? { notes: sanitizeText(body.notes, 500) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Student updated',
      entityType: 'student',
      entityId: updated.id,
      referenceText: `${updated.fullName} (Roll ${updated.rollNumber})`,
      result: 'Success',
    });

    res.json({ student: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update student error:', err);
    res.status(400).json({ error: 'Failed to update student record' });
  }
});

router.delete('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [deleted] = await db
      .delete(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .returning();

    if (!deleted) return res.status(404).json({ error: 'Student not found' });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Student deleted',
      entityType: 'student',
      entityId: studentId,
      referenceText: `${deleted.fullName} (Roll ${deleted.rollNumber})`,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete student error:', err);
    res.status(500).json({ error: 'Failed to delete student' });
  }
});

router.put('/:id/photo', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');
    const { photoData, consentGiven, consentBy } = req.body || {};

    const validPhoto = validateImageDataUri(photoData);
    if (consentGiven !== true) {
      return res.status(400).json({ error: 'Photo storage consent is required' });
    }

    const [stu] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });

    const cleanConsentBy = sanitizeText(consentBy, 120) || stu.guardianName || stu.fullName;

    await db
      .insert(studentPhotos)
      .values({
        organizationId: authUser.organizationId,
        studentId,
        mimeType: validPhoto.mimeType,
        imageData: validPhoto.dataUri,
        consentGiven: true,
        consentBy: cleanConsentBy,
        capturedByUserId: authUser.id,
      })
      .onConflictDoUpdate({
        target: studentPhotos.studentId,
        set: {
          mimeType: validPhoto.mimeType,
          imageData: validPhoto.dataUri,
          consentGiven: true,
          consentBy: cleanConsentBy,
          capturedByUserId: authUser.id,
          updatedAt: new Date(),
        },
      });

    await db
      .update(students)
      .set({ photoConsent: true, photoConsentAt: new Date(), updatedAt: new Date() })
      .where(eq(students.id, studentId));

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Photo uploaded',
      entityType: 'student_photo',
      entityId: studentId,
      referenceText: stu.fullName,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Upload photo error:', err);
    res.status(500).json({ error: 'Failed to save student photograph' });
  }
});

router.delete('/:id/photo', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [stu] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });

    await db.delete(studentPhotos).where(eq(studentPhotos.studentId, studentId));
    await db
      .update(students)
      .set({ photoConsent: false, updatedAt: new Date() })
      .where(eq(students.id, studentId));

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Photo deleted',
      entityType: 'student_photo',
      entityId: studentId,
      referenceText: stu.fullName,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete photo error:', err);
    res.status(500).json({ error: 'Failed to delete photograph' });
  }
});

router.get('/:id/qr-pass', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [student] = await db
      .select()
      .from(students)
      .where(
        and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
      )
      .limit(1);
    if (!student) return res.status(404).json({ error: 'Student not found' });

    if (authUser.role === 'student' && authUser.studentId !== studentId) {
      return res.status(403).json({ error: 'Unauthorized QR pass access' });
    }
    if (authUser.role === 'teacher') {
      const allowed = await canTeacherAccessClassDivision(
        authUser,
        student.classId,
        student.divisionId
      );
      if (!allowed) return res.status(403).json({ error: 'Unauthorized QR pass access' });
    }

    let [pass] = await db
      .select()
      .from(studentQrPasses)
      .where(and(eq(studentQrPasses.studentId, studentId), eq(studentQrPasses.status, 'active')))
      .orderBy(desc(studentQrPasses.issuedAt))
      .limit(1);

    if (!pass && authUser.role === 'admin') {
      const qr = generateOpaqueQrToken();
      [pass] = await db
        .insert(studentQrPasses)
        .values({
          organizationId: authUser.organizationId,
          studentId,
          tokenHash: qr.tokenHash,
          tokenValue: qr.tokenValue,
          status: 'active',
        })
        .returning();
    }

    res.json({ qrPass: pass || null });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get QR pass error:', err);
    res.status(500).json({ error: 'Failed to fetch QR pass' });
  }
});

router.post('/:id/qr-pass/regenerate', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [stu] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });

    await db
      .update(studentQrPasses)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(and(eq(studentQrPasses.studentId, studentId), eq(studentQrPasses.status, 'active')));

    const qr = generateOpaqueQrToken();
    const [created] = await db
      .insert(studentQrPasses)
      .values({
        organizationId: authUser.organizationId,
        studentId,
        tokenHash: qr.tokenHash,
        tokenValue: qr.tokenValue,
        status: 'active',
      })
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'QR pass regenerated',
      entityType: 'qr_pass',
      entityId: created.id,
      referenceText: `${stu.fullName} (Roll ${stu.rollNumber})`,
      result: 'Success',
    });

    res.json({ qrPass: created });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Regenerate QR pass error:', err);
    res.status(500).json({ error: 'Failed to regenerate QR pass' });
  }
});

router.post('/:id/qr-pass/revoke', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [stu] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found' });

    await db
      .update(studentQrPasses)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(and(eq(studentQrPasses.studentId, studentId), eq(studentQrPasses.status, 'active')));

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'QR pass revoked',
      entityType: 'qr_pass',
      entityId: studentId,
      referenceText: stu.fullName,
      result: 'Revoked',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Revoke QR pass error:', err);
    res.status(500).json({ error: 'Failed to revoke QR pass' });
  }
});

router.post('/import-csv', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { rows, defaultClassId, defaultDivisionId, fileName } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No CSV rows provided' });
    }
    if (rows.length > 1000) {
      return res.status(400).json({ error: 'CSV import is limited to 1,000 rows per upload' });
    }

    const parsedDefaultClassId = parseOptionalPositiveInt(defaultClassId, 'defaultClassId');
    const parsedDefaultDivisionId = parseOptionalPositiveInt(defaultDivisionId, 'defaultDivisionId');
    const cleanFileName = sanitizeText(fileName, 160) || 'students.csv';

    const orgClasses = await db
      .select()
      .from(classes)
      .where(eq(classes.organizationId, authUser.organizationId));
    const orgDivs = await db
      .select()
      .from(divisions)
      .where(eq(divisions.organizationId, authUser.organizationId));

    const validDefaultClassId =
      parsedDefaultClassId && orgClasses.some((c) => c.id === parsedDefaultClassId)
        ? parsedDefaultClassId
        : null;
    const validDefaultDivId =
      parsedDefaultDivisionId && orgDivs.some((d) => d.id === parsedDefaultDivisionId)
        ? parsedDefaultDivisionId
        : null;

    const existingStudents = await db
      .select({
        rollNumber: students.rollNumber,
        classId: students.classId,
        divisionId: students.divisionId,
      })
      .from(students)
      .where(eq(students.organizationId, authUser.organizationId));

    const existingKeys = new Set(
      existingStudents.map((s) => `${s.classId}:${s.divisionId}:${s.rollNumber}`)
    );

    let importedCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      const fullName = sanitizeText(r.fullName ?? r.name, 120);
      const rollNumber = sanitizeText(r.rollNumber ?? r.roll, 40);

      if (!fullName || !rollNumber) {
        errors.push(`Row ${i + 1}: Missing student name or roll number`);
        continue;
      }

      let targetClassId = validDefaultClassId;
      if (r.className) {
        const cleanClassName = sanitizeText(r.className, 80).toLowerCase();
        const matchedCls = orgClasses.find(
          (c) => c.name.toLowerCase() === cleanClassName
        );
        if (matchedCls) targetClassId = matchedCls.id;
      }
      if (!targetClassId && orgClasses.length > 0) {
        targetClassId = orgClasses[0].id;
      }
      if (!targetClassId) {
        errors.push(`Row ${i + 1}: No matching class found for ${fullName}`);
        continue;
      }

      let targetDivId = validDefaultDivId;
      if (r.divisionName) {
        const cleanDivName = sanitizeText(r.divisionName, 40).toLowerCase();
        const matchedDiv = orgDivs.find(
          (d) =>
            d.classId === targetClassId &&
            d.name.toLowerCase() === cleanDivName
        );
        if (matchedDiv) targetDivId = matchedDiv.id;
      }
      if (!targetDivId) {
        const firstDiv = orgDivs.find((d) => d.classId === targetClassId);
        if (firstDiv) targetDivId = firstDiv.id;
      }
      if (!targetDivId) {
        errors.push(`Row ${i + 1}: No division found for ${fullName}`);
        continue;
      }

      const dupKey = `${targetClassId}:${targetDivId}:${rollNumber}`;
      if (existingKeys.has(dupKey)) {
        skippedCount++;
        errors.push(`Row ${i + 1}: Duplicate roll number ${rollNumber} skipped`);
        continue;
      }
      existingKeys.add(dupKey);

      let cleanRowEmail = '';
      if (r.email) {
        try {
          cleanRowEmail = parseEmail(r.email, false);
        } catch {
          cleanRowEmail = '';
        }
      }

      const [created] = await db
        .insert(students)
        .values({
          organizationId: authUser.organizationId,
          studentCode: generateCode('STU'),
          fullName,
          rollNumber,
          classId: targetClassId,
          divisionId: targetDivId,
          email: cleanRowEmail,
          phone: sanitizeText(r.phone, 40),
          guardianName: sanitizeText(r.guardianName, 120),
          guardianContact: sanitizeText(r.guardianContact, 80),
          photoConsent: false,
          isDemo: false,
        })
        .returning();

      const qr = generateOpaqueQrToken();
      await db.insert(studentQrPasses).values({
        organizationId: authUser.organizationId,
        studentId: created.id,
        tokenHash: qr.tokenHash,
        tokenValue: qr.tokenValue,
        status: 'active',
      });

      importedCount++;
    }

    await db.insert(importHistory).values({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      source: 'csv',
      fileName: cleanFileName,
      totalRows: rows.length,
      importedCount,
      skippedCount,
      errorCount: errors.length,
      errors,
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'CSV imported',
      entityType: 'import',
      referenceText: `${importedCount} imported, ${skippedCount} skipped`,
      result: importedCount > 0 ? 'Success' : 'Failed',
    });

    await createNotification({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      type: importedCount > 0 ? 'import_success' : 'import_failed',
      title: 'CSV Student Import Complete',
      message: `Imported ${importedCount} student(s). ${skippedCount} duplicate(s) skipped. Note: Students imported via CSV require photo registration or manual ID verification.`,
    });

    res.json({
      totalRows: rows.length,
      importedCount,
      skippedCount,
      errors,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('CSV import error:', err);
    res.status(500).json({ error: 'CSV import failed' });
  }
});

export default router;
