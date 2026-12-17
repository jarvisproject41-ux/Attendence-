import crypto from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  attendanceRecords,
  classes,
  divisions,
  importHistory,
  organizationMembers,
  organizations,
  studentPhotos,
  studentQrPasses,
  students,
  userProfiles,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  canTeacherAccessClassDivision,
  generateStrongPassword,
  getTeacherAssignedScope,
  hashPassword,
  requireAuth,
  requireRole,
} from '../auth.ts';
import {
  createNotification,
  generateCode,
  generateOpaqueQrToken,
  logActivity,
} from '../helpers.ts';
import {
  extractVerifiedFirebaseCaller,
  type FirebaseRequest,
  resolvePhotoFromStorageIfMissing,
} from '../firebase/firestoreSync.ts';
import { deleteStorageObject } from '../firebase/storageRest.ts';
import { buildLockoutKey, clearLoginAttempts } from '../security/loginProtection.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import { recordSecurityEvent } from '../security/securityEvents.ts';
import {
  parseEmail,
  parseOptionalPositiveInt,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  validateImageDataUri,
  ValidationError,
} from '../security/validation.ts';
import { normalizeParentPhoneNumber } from '../services/smsService.ts';

const router = Router();
router.use(requireAuth);

type StudentAccountStatus = 'active' | 'deactivated' | 'none';

function resolveAccountStatus(
  profile?: { isActive: boolean } | null,
  memberStatus?: string | null
): StudentAccountStatus {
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

async function assertUniqueStudentEmail(
  email: string,
  organizationId: number,
  options: { excludeUserId?: number | null; excludeStudentId?: number | null } = {}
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

  const stuCond = options.excludeStudentId
    ? and(
        eq(students.organizationId, organizationId),
        sql`lower(${students.email}) = ${normalized}`,
        ne(students.id, options.excludeStudentId)
      )
    : and(
        eq(students.organizationId, organizationId),
        sql`lower(${students.email}) = ${normalized}`
      );
  const [dupStudent] = await db
    .select({ id: students.id })
    .from(students)
    .where(stuCond)
    .limit(1);
  if (dupStudent) {
    throw new ValidationError(
      `Gmail/email "${normalized}" is already registered to another student.`,
      409
    );
  }
}

async function getLinkedStudentAccount(organizationId: number, userId: number | null) {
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

function normalizeOptionalPhone(value: unknown, fieldLabel: string): string {
  const raw = sanitizeText(value, 40);
  if (!raw) return '';
  const check = normalizeParentPhoneNumber(raw);
  if (!check.valid) {
    throw new ValidationError(check.reason ? `${fieldLabel}: ${check.reason}` : `Invalid ${fieldLabel}`);
  }
  return check.e164;
}

const VALID_GENDERS = new Set(['Male', 'Female', 'Other', '']);

function parseOptionalGender(value: unknown): string {
  const clean = sanitizeText(value, 20);
  if (!clean) return '';
  const normalized =
    clean.toLowerCase() === 'male' || clean.toLowerCase() === 'm'
      ? 'Male'
      : clean.toLowerCase() === 'female' || clean.toLowerCase() === 'f'
        ? 'Female'
        : clean.toLowerCase() === 'other'
          ? 'Other'
          : '';
  if (!normalized || !VALID_GENDERS.has(normalized)) {
    throw new ValidationError('Gender must be Male, Female, or Other');
  }
  return normalized;
}

function parseOptionalIsoDateField(value: unknown, label: string): string {
  const clean = sanitizeText(value, 20);
  if (!clean) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw new ValidationError(`${label} must be in YYYY-MM-DD format`);
  }
  return clean;
}

router.get('/', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const classIdFilter = parseOptionalPositiveInt(req.query.classId, 'classId');
    const divisionIdFilter = parseOptionalPositiveInt(req.query.divisionId, 'divisionId');
    const statusFilter =
      req.query.status === 'all' || req.query.status === 'inactive'
        ? req.query.status
        : 'active';
    const search = sanitizeText(req.query.search, 100).toLowerCase();
    const sortBy = req.query.sort === 'name' ? 'name' : 'roll';

    const whereClause =
      statusFilter === 'all'
        ? eq(students.organizationId, authUser.organizationId)
        : and(
            eq(students.organizationId, authUser.organizationId),
            eq(students.isActive, statusFilter === 'active')
          );

    let rows = await db
      .select({
        id: students.id,
        studentCode: students.studentCode,
        userId: students.userId,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        classId: students.classId,
        className: classes.name,
        divisionId: students.divisionId,
        divisionName: divisions.name,
        email: students.email,
        phone: students.phone,
        fatherName: students.fatherName,
        motherName: students.motherName,
        guardianName: students.guardianName,
        guardianContact: students.guardianContact,
        alternateMobile: students.alternateMobile,
        whatsappNumber: students.whatsappNumber,
        emergencyContact: students.emergencyContact,
        gender: students.gender,
        bloodGroup: students.bloodGroup,
        admissionDate: students.admissionDate,
        address: students.address,
        city: students.city,
        state: students.state,
        pinCode: students.pinCode,
        dateOfBirth: students.dateOfBirth,
        admissionNumber: students.admissionNumber,
        notes: students.notes,
        photoConsent: students.photoConsent,
        photoConsentAt: students.photoConsentAt,
        isSampleRecord: students.isSampleRecord,
        contactVerified: students.contactVerified,
        isDemo: students.isDemo,
        isActive: students.isActive,
        createdAt: students.createdAt,
      })
      .from(students)
      .innerJoin(classes, eq(students.classId, classes.id))
      .innerJoin(divisions, eq(students.divisionId, divisions.id))
      .where(whereClause);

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
          (r.admissionNumber || '').toLowerCase().includes(search) ||
          (r.email || '').toLowerCase().includes(search) ||
          (r.guardianName || '').toLowerCase().includes(search) ||
          (r.fatherName || '').toLowerCase().includes(search) ||
          (r.motherName || '').toLowerCase().includes(search) ||
          (r.guardianContact || '').toLowerCase().includes(search) ||
          (r.whatsappNumber || '').toLowerCase().includes(search)
      );
    }

    if (sortBy === 'name') {
      rows.sort((a, b) => a.fullName.localeCompare(b.fullName));
    } else {
      rows.sort((a, b) => {
        const clsCmp = a.className.localeCompare(b.className, undefined, { numeric: true });
        if (clsCmp !== 0) return clsCmp;
        return a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true });
      });
    }

    const studentIds = rows.map((r) => r.id);
    const linkedUserIds = Array.from(
      new Set(rows.map((r) => r.userId).filter((id): id is number => typeof id === 'number'))
    );
    const photoMap = new Map<number, string>();
    const activePassMap = new Map<number, { id: number; status: string; issuedAt: Date }>();
    const accountMap = new Map<number, { email: string; status: StudentAccountStatus }>();

    if (studentIds.length > 0) {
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

    if (linkedUserIds.length > 0) {
      const profiles = await db
        .select({
          id: userProfiles.id,
          email: userProfiles.email,
          isActive: userProfiles.isActive,
        })
        .from(userProfiles)
        .where(inArray(userProfiles.id, linkedUserIds));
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
      const memberStatusByUser = new Map<number, string>();
      for (const m of memberships) memberStatusByUser.set(m.userId, m.status);
      for (const u of profiles) {
        accountMap.set(u.id, {
          email: u.email,
          status: resolveAccountStatus(u, memberStatusByUser.get(u.id)),
        });
      }
    }

    const enriched = rows.map((r) => {
      const account = r.userId ? accountMap.get(r.userId) : undefined;
      return {
        ...r,
        accountStatus: account ? account.status : ('none' as StudentAccountStatus),
        loginEmail: account?.email || '',
        hasPhoto: photoMap.has(r.id),
        photoPreview: photoMap.get(r.id) || null,
        qrPassStatus: activePassMap.get(r.id)?.status || 'none',
      };
    });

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
        userId: students.userId,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        classId: students.classId,
        className: classes.name,
        divisionId: students.divisionId,
        divisionName: divisions.name,
        email: students.email,
        phone: students.phone,
        fatherName: students.fatherName,
        motherName: students.motherName,
        guardianName: students.guardianName,
        guardianContact: students.guardianContact,
        alternateMobile: students.alternateMobile,
        whatsappNumber: students.whatsappNumber,
        emergencyContact: students.emergencyContact,
        gender: students.gender,
        bloodGroup: students.bloodGroup,
        admissionDate: students.admissionDate,
        address: students.address,
        city: students.city,
        state: students.state,
        pinCode: students.pinCode,
        dateOfBirth: students.dateOfBirth,
        admissionNumber: students.admissionNumber,
        notes: students.notes,
        photoConsent: students.photoConsent,
        photoConsentAt: students.photoConsentAt,
        isSampleRecord: students.isSampleRecord,
        contactVerified: students.contactVerified,
        isDemo: students.isDemo,
        isActive: students.isActive,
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

    const linkedAccount = await getLinkedStudentAccount(authUser.organizationId, student.userId);
    const accountStatus = resolveAccountStatus(
      linkedAccount?.profile,
      linkedAccount?.membership?.status
    );

    res.json({
      student: {
        ...student,
        accountStatus,
        loginEmail: linkedAccount?.profile.email || '',
      },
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

    const resolvedImage =
      photo.imageData || photo.storageStatus !== 'uploaded'
        ? photo.imageData
        : (await resolvePhotoFromStorageIfMissing(
            req as FirebaseRequest,
            'student_photos',
            photo.id,
            photo.imageData,
            photo.storagePath,
            photo.mimeType
          )) ?? photo.imageData;

    res.json({
      imageData: resolvedImage,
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
      fatherName,
      motherName,
      guardianName,
      guardianContact,
      alternateMobile,
      whatsappNumber,
      emergencyContact,
      gender,
      bloodGroup,
      admissionDate,
      address,
      city,
      state,
      pinCode,
      dateOfBirth,
      admissionNumber,
      notes,
      isActive,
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

    const rawEmail = sanitizeText(email, 254);
    if (!rawEmail) {
      throw new ValidationError(
        'Student Gmail / email address is required to automatically create a student login account.'
      );
    }
    const cleanEmail = parseEmail(rawEmail, true);
    await assertUniqueStudentEmail(cleanEmail, authUser.organizationId);

    const [dupRoll] = await db
      .select({ id: students.id })
      .from(students)
      .where(
        and(
          eq(students.organizationId, authUser.organizationId),
          eq(students.classId, parsedClassId),
          eq(students.divisionId, parsedDivisionId),
          eq(students.rollNumber, cleanRollNumber)
        )
      )
      .limit(1);
    if (dupRoll) {
      return res.status(409).json({
        error: `Roll number "${cleanRollNumber}" is already assigned in the selected class and section.`,
      });
    }

    const cleanFatherName = sanitizeText(fatherName, 120);
    const cleanMotherName = sanitizeText(motherName, 120);
    const cleanGuardianName = sanitizeText(guardianName, 120) || cleanFatherName || cleanMotherName;
    const rawGuardianContact = sanitizeText(guardianContact, 40);
    const parentPhoneCheck = normalizeParentPhoneNumber(rawGuardianContact);
    if (!parentPhoneCheck.valid) {
      throw new ValidationError(
        rawGuardianContact
          ? parentPhoneCheck.reason || 'Invalid parent/guardian mobile number'
          : 'Parent / Guardian mobile number is required for each student'
      );
    }

    const cleanAlternateMobile = normalizeOptionalPhone(alternateMobile, 'Alternate mobile number');
    const cleanWhatsapp = normalizeOptionalPhone(whatsappNumber, 'WhatsApp number') || parentPhoneCheck.e164;
    const cleanEmergency = normalizeOptionalPhone(emergencyContact, 'Emergency contact number');
    const cleanGender = parseOptionalGender(gender);
    const cleanBloodGroup = sanitizeText(bloodGroup, 10).toUpperCase();
    const cleanDob = parseOptionalIsoDateField(dateOfBirth, 'Date of Birth');
    const cleanAdmDate = parseOptionalIsoDateField(admissionDate, 'Admission Date');
    const cleanAdmNo = sanitizeText(admissionNumber, 60);

    if (cleanAdmNo) {
      const [dupAdm] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(
            eq(students.organizationId, authUser.organizationId),
            eq(students.admissionNumber, cleanAdmNo)
          )
        )
        .limit(1);
      if (dupAdm) {
        return res.status(409).json({
          error: `Admission Number "${cleanAdmNo}" is already assigned to another student.`,
        });
      }
    }

    const cleanConsentBy = sanitizeText(consentBy, 120) || cleanGuardianName || cleanFullName;
    const studentIsActive = isActive === undefined ? true : Boolean(isActive);

    const [org] = await db
      .select({ settings: organizations.settings })
      .from(organizations)
      .where(eq(organizations.id, authUser.organizationId))
      .limit(1);

    // Always generate a strong cryptographically random password server-side; never accept client-supplied passwords.
    const generatedPassword = generateStrongPassword(12);
    const { hash: passwordHash, salt: passwordSalt } = hashPassword(generatedPassword);
    const accountUid = `local_${crypto.randomBytes(12).toString('hex')}`;
    const studentCode = generateCode('STU');
    const qr = generateOpaqueQrToken();
    const now = new Date();
    const finalAdmNo = cleanAdmNo || `ADM-${now.getFullYear()}-${studentCode.slice(-6)}`;

    // Atomic creation: auth account + org membership + student record + photo + QR pass
    const { createdUser, created, qrPass } = db.transaction((tx) => {
      const concurrentUser = tx
        .select({ id: userProfiles.id })
        .from(userProfiles)
        .where(sql`lower(${userProfiles.email}) = ${cleanEmail}`)
        .limit(1)
        .get();
      if (concurrentUser) {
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
          fullName: cleanFullName,
          role: 'student',
          passwordHash,
          passwordSalt,
          tokenVersion: 1,
          isActive: studentIsActive,
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: userProfiles.id,
          email: userProfiles.email,
          isActive: userProfiles.isActive,
        })
        .get();

      tx.insert(organizationMembers)
        .values({
          organizationId: authUser.organizationId,
          userId: txUser.id,
          role: 'student',
          status: studentIsActive ? 'active' : 'inactive',
          createdAt: now,
        })
        .run();

      const txStudent = tx
        .insert(students)
        .values({
          organizationId: authUser.organizationId,
          studentCode,
          userId: txUser.id,
          fullName: cleanFullName,
          rollNumber: cleanRollNumber,
          classId: parsedClassId,
          divisionId: parsedDivisionId,
          email: cleanEmail,
          phone: sanitizeText(phone, 40),
          fatherName: cleanFatherName,
          motherName: cleanMotherName,
          guardianName: cleanGuardianName,
          guardianContact: parentPhoneCheck.e164,
          alternateMobile: cleanAlternateMobile,
          whatsappNumber: cleanWhatsapp,
          emergencyContact: cleanEmergency,
          gender: cleanGender,
          bloodGroup: cleanBloodGroup,
          admissionDate: cleanAdmDate,
          address: sanitizeText(address, 300),
          city: sanitizeText(city, 80),
          state: sanitizeText(state, 80),
          pinCode: sanitizeText(pinCode, 16),
          dateOfBirth: cleanDob,
          admissionNumber: finalAdmNo,
          notes: sanitizeText(notes, 500),
          photoConsent: true,
          photoConsentAt: now,
          isSampleRecord: false,
          contactVerified: true,
          isDemo: false,
          isActive: studentIsActive,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      tx.insert(studentPhotos)
        .values({
          organizationId: authUser.organizationId,
          studentId: txStudent.id,
          mimeType: validPhoto.mimeType,
          imageData: validPhoto.dataUri,
          consentGiven: true,
          consentBy: cleanConsentBy,
          retentionDays: org?.settings?.photoRetentionDays || 365,
          capturedByUserId: authUser.id,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const txQr = tx
        .insert(studentQrPasses)
        .values({
          organizationId: authUser.organizationId,
          studentId: txStudent.id,
          tokenHash: qr.tokenHash,
          tokenValue: qr.tokenValue,
          status: 'active',
          issuedAt: now,
        })
        .returning()
        .get();

      return { createdUser: txUser, created: txStudent, qrPass: txQr };
    });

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
      action: 'Student login account created',
      entityType: 'user',
      entityId: createdUser.id,
      referenceText: `${created.fullName} (${createdUser.email})`,
      result: studentIsActive ? 'Active' : 'Deactivated',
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

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: createdUser.email,
      eventType: 'student_account_created',
      severity: 'info',
      req,
      details: {
        studentId: created.id,
        studentUserId: createdUser.id,
        provisionedBy: 'admin_registration',
      },
    });

    res.status(201).json({
      student: {
        ...created,
        accountStatus: (studentIsActive ? 'active' : 'deactivated') as StudentAccountStatus,
        loginEmail: createdUser.email,
      },
      qrPass,
      // Returned once immediately after creation; plaintext password is never persisted.
      credentials: {
        studentId: created.id,
        studentName: created.fullName,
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
      if (constraintMsg.includes('user_profiles.email')) {
        return res.status(409).json({
          error: 'An account with this Gmail/email address already exists.',
        });
      }
      if (constraintMsg.includes('roll_number') || constraintMsg.includes('students_class_div_roll_idx')) {
        return res.status(409).json({
          error: 'A student with this roll number already exists in the selected class and section.',
        });
      }
      return res.status(409).json({
        error: 'A duplicate student record already exists. Please verify email, roll number, and admission number.',
      });
    }
    console.error('Create student error:', err);
    res.status(400).json({
      error: 'Failed to register student. Please verify all fields and try again.',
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

    const nextAdmNo =
      body.admissionNumber !== undefined
        ? sanitizeText(body.admissionNumber, 60)
        : existing.admissionNumber;
    if (nextAdmNo && nextAdmNo !== existing.admissionNumber) {
      const [dupAdm] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(
            eq(students.organizationId, authUser.organizationId),
            eq(students.admissionNumber, nextAdmNo)
          )
        )
        .limit(1);
      if (dupAdm && dupAdm.id !== existing.id) {
        return res.status(409).json({
          error: `Admission Number "${nextAdmNo}" is already assigned to another student.`,
        });
      }
    }

    let nextGuardianContact = existing.guardianContact;
    let contactChanged = false;
    if (body.guardianContact !== undefined) {
      const raw = sanitizeText(body.guardianContact, 40);
      if (!raw) {
        if (existing.guardianContact) {
          throw new ValidationError(
            'Parent / Guardian mobile number cannot be cleared once assigned'
          );
        }
        nextGuardianContact = '';
      } else {
        const phoneCheck = normalizeParentPhoneNumber(raw);
        if (!phoneCheck.valid) {
          throw new ValidationError(
            phoneCheck.reason || 'Invalid parent/guardian mobile number'
          );
        }
        nextGuardianContact = phoneCheck.e164;
        if (nextGuardianContact !== existing.guardianContact) {
          contactChanged = true;
        }
      }
    }

    const explicitVerify =
      body.contactVerified !== undefined ? Boolean(body.contactVerified) : undefined;
    const nextContactVerified =
      contactChanged || explicitVerify === true
        ? true
        : explicitVerify === false
          ? false
          : existing.contactVerified;
    const nextIsSampleRecord =
      contactChanged || explicitVerify === true ? false : existing.isSampleRecord;

    const nextFullName =
      body.fullName !== undefined
        ? parseRequiredText(body.fullName, 'Student full name', 120)
        : existing.fullName;

    let nextEmail = (existing.email || '').trim().toLowerCase();
    let emailChanged = false;
    if (body.email !== undefined) {
      const rawUpdatedEmail = sanitizeText(body.email, 254);
      if (!rawUpdatedEmail) {
        if (existing.userId) {
          throw new ValidationError(
            'Cannot remove the Gmail/email address while a student login account is linked.'
          );
        }
        nextEmail = '';
      } else {
        nextEmail = parseEmail(rawUpdatedEmail, true);
      }
      if (nextEmail !== (existing.email || '').trim().toLowerCase()) {
        emailChanged = true;
        if (nextEmail) {
          await assertUniqueStudentEmail(nextEmail, authUser.organizationId, {
            excludeUserId: existing.userId,
            excludeStudentId: existing.id,
          });
        }
      }
    }

    const parsedUpdateValues = {
      ...(body.fullName !== undefined ? { fullName: nextFullName } : {}),
      ...(body.rollNumber !== undefined
        ? { rollNumber: parseRequiredText(body.rollNumber, 'Roll number', 40) }
        : {}),
      classId: nextClassId,
      divisionId: nextDivisionId,
      ...(body.email !== undefined ? { email: nextEmail } : {}),
      ...(body.phone !== undefined ? { phone: sanitizeText(body.phone, 40) } : {}),
      ...(body.fatherName !== undefined
        ? { fatherName: sanitizeText(body.fatherName, 120) }
        : {}),
      ...(body.motherName !== undefined
        ? { motherName: sanitizeText(body.motherName, 120) }
        : {}),
      ...(body.guardianName !== undefined
        ? { guardianName: sanitizeText(body.guardianName, 120) }
        : {}),
      guardianContact: nextGuardianContact,
      ...(body.alternateMobile !== undefined
        ? {
            alternateMobile: normalizeOptionalPhone(
              body.alternateMobile,
              'Alternate mobile number'
            ),
          }
        : {}),
      ...(body.whatsappNumber !== undefined
        ? { whatsappNumber: normalizeOptionalPhone(body.whatsappNumber, 'WhatsApp number') }
        : {}),
      ...(body.emergencyContact !== undefined
        ? {
            emergencyContact: normalizeOptionalPhone(
              body.emergencyContact,
              'Emergency contact number'
            ),
          }
        : {}),
      ...(body.gender !== undefined ? { gender: parseOptionalGender(body.gender) } : {}),
      ...(body.bloodGroup !== undefined
        ? { bloodGroup: sanitizeText(body.bloodGroup, 10).toUpperCase() }
        : {}),
      ...(body.admissionDate !== undefined
        ? {
            admissionDate: parseOptionalIsoDateField(body.admissionDate, 'Admission Date'),
          }
        : {}),
      ...(body.address !== undefined ? { address: sanitizeText(body.address, 300) } : {}),
      ...(body.city !== undefined ? { city: sanitizeText(body.city, 80) } : {}),
      ...(body.state !== undefined ? { state: sanitizeText(body.state, 80) } : {}),
      ...(body.pinCode !== undefined ? { pinCode: sanitizeText(body.pinCode, 16) } : {}),
      ...(body.dateOfBirth !== undefined
        ? { dateOfBirth: parseOptionalIsoDateField(body.dateOfBirth, 'Date of Birth') }
        : {}),
      ...(body.admissionNumber !== undefined ? { admissionNumber: nextAdmNo } : {}),
      ...(body.notes !== undefined ? { notes: sanitizeText(body.notes, 500) } : {}),
      ...(body.isActive !== undefined ? { isActive: Boolean(body.isActive) } : {}),
      contactVerified: nextContactVerified,
      isSampleRecord: nextIsSampleRecord,
      updatedAt: new Date(),
    };

    const linkedBefore = existing.userId
      ? await getLinkedStudentAccount(authUser.organizationId, existing.userId)
      : null;

    const updated = db.transaction((tx) => {
      const txUpdated = tx
        .update(students)
        .set(parsedUpdateValues)
        .where(
          and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
        )
        .returning()
        .get();

      if (
        existing.userId &&
        linkedBefore?.membership &&
        linkedBefore.profile.role === 'student' &&
        (emailChanged || nextFullName !== existing.fullName)
      ) {
        tx.update(userProfiles)
          .set({
            ...(emailChanged && nextEmail ? { email: nextEmail } : {}),
            ...(nextFullName !== existing.fullName ? { fullName: nextFullName } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(userProfiles.id, existing.userId), eq(userProfiles.role, 'student')))
          .run();
      }

      return txUpdated;
    });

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

    const linkedAfter = await getLinkedStudentAccount(authUser.organizationId, updated.userId);
    res.json({
      student: {
        ...updated,
        accountStatus: resolveAccountStatus(linkedAfter?.profile, linkedAfter?.membership?.status),
        loginEmail: linkedAfter?.profile.email || '',
      },
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    const constraintMsg = getSqliteConstraintMessage(err);
    if (constraintMsg.includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        error: 'Update conflicts with an existing email or roll number.',
      });
    }
    console.error('Update student error:', err);
    res.status(400).json({ error: 'Failed to update student record' });
  }
});

// Admin: Provision a login account for an existing student without a linked account
router.post('/:id/account', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [existing] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Student not found' });

    if (existing.userId) {
      return res.status(409).json({
        error: 'This student already has a login account. Use Reset Password to generate new credentials.',
      });
    }

    const suppliedEmail =
      req.body && req.body.email !== undefined ? sanitizeText(req.body.email, 254) : '';
    const candidateEmail = suppliedEmail || sanitizeText(existing.email, 254);
    if (!candidateEmail) {
      return res.status(400).json({
        error: 'Please enter a valid Gmail/email address to create this student login account.',
      });
    }
    const cleanEmail = parseEmail(candidateEmail, true);
    await assertUniqueStudentEmail(cleanEmail, authUser.organizationId, {
      excludeStudentId: existing.id,
    });

    const generatedPassword = generateStrongPassword(12);
    const { hash: passwordHash, salt: passwordSalt } = hashPassword(generatedPassword);
    const accountUid = `local_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date();

    const createdUser = db.transaction((tx) => {
      const txStudentCheck = tx
        .select({ userId: students.userId })
        .from(students)
        .where(
          and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
        )
        .limit(1)
        .get();
      if (txStudentCheck?.userId) {
        throw new ValidationError('This student already has a login account.', 409);
      }

      const txUser = tx
        .insert(userProfiles)
        .values({
          uid: accountUid,
          email: cleanEmail,
          fullName: existing.fullName,
          role: 'student',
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
          role: 'student',
          status: 'active',
          createdAt: now,
        })
        .run();

      tx.update(students)
        .set({ userId: txUser.id, email: cleanEmail, updatedAt: now })
        .where(
          and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
        )
        .run();

      return txUser;
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Student login account created',
      entityType: 'user',
      entityId: createdUser.id,
      referenceText: `${existing.fullName} (${createdUser.email})`,
      result: 'Active',
    });

    await recordSecurityEvent({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      email: createdUser.email,
      eventType: 'student_account_created',
      severity: 'info',
      req,
      details: {
        studentId: existing.id,
        studentUserId: createdUser.id,
        provisionedBy: 'admin_manual_provision',
      },
    });

    res.status(201).json({
      accountStatus: 'active' as StudentAccountStatus,
      loginEmail: createdUser.email,
      userId: createdUser.id,
      credentials: {
        studentId: existing.id,
        studentName: existing.fullName,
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
    console.error('Create student account error:', err);
    res.status(500).json({ error: 'Failed to create student login account' });
  }
});

// Admin: Reset a student's password and immediately revoke older active sessions
router.post(
  '/:id/account/reset-password',
  requireRole('admin'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const authUser = req.authUser!;
      const studentId = parsePositiveInt(req.params.id, 'student ID');

      const [existing] = await db
        .select()
        .from(students)
        .where(
          and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
        )
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Student not found' });

      if (!existing.userId) {
        return res.status(400).json({
          error: 'This student does not have a login account yet. Create a login account first.',
        });
      }

      const linked = await getLinkedStudentAccount(authUser.organizationId, existing.userId);
      if (!linked || !linked.membership || linked.profile.role !== 'student') {
        return res.status(404).json({ error: 'Linked student login account not found' });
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
        .where(and(eq(userProfiles.id, linked.profile.id), eq(userProfiles.role, 'student')));

      await clearLoginAttempts(buildLockoutKey(linked.profile.email));

      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'Student password reset',
        entityType: 'user',
        entityId: linked.profile.id,
        referenceText: `${existing.fullName} (${linked.profile.email})`,
        result: 'Success',
      });

      await recordSecurityEvent({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        email: linked.profile.email,
        eventType: 'student_password_reset',
        severity: 'info',
        req,
        details: {
          studentId: existing.id,
          studentUserId: linked.profile.id,
          sessionsRevoked: true,
        },
      });

      res.json({
        accountStatus: resolveAccountStatus(linked.profile, linked.membership.status),
        loginEmail: linked.profile.email,
        credentials: {
          studentId: existing.id,
          studentName: existing.fullName,
          loginId: linked.profile.email,
          password: generatedPassword,
          mode: 'reset' as const,
        },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Reset student password error:', err);
      res.status(500).json({ error: 'Failed to reset student password' });
    }
  }
);

// Admin: Activate or deactivate a student's login access without deleting attendance/academic records
router.patch(
  '/:id/account/status',
  requireRole('admin'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const authUser = req.authUser!;
      const studentId = parsePositiveInt(req.params.id, 'student ID');
      if (typeof req.body?.isActive !== 'boolean') {
        return res.status(400).json({ error: 'isActive boolean value is required' });
      }
      const nextActive = req.body.isActive;

      const [existing] = await db
        .select()
        .from(students)
        .where(
          and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
        )
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Student not found' });

      if (!existing.userId) {
        return res.status(400).json({
          error: 'This student does not have a login account yet.',
        });
      }

      const linked = await getLinkedStudentAccount(authUser.organizationId, existing.userId);
      if (!linked || !linked.membership || linked.profile.role !== 'student') {
        return res.status(404).json({ error: 'Linked student login account not found' });
      }

      const now = new Date();
      db.transaction((tx) => {
        tx.update(userProfiles)
          .set({
            isActive: nextActive,
            ...(nextActive ? {} : { tokenVersion: (linked.profile.tokenVersion ?? 1) + 1 }),
            updatedAt: now,
          })
          .where(and(eq(userProfiles.id, linked.profile.id), eq(userProfiles.role, 'student')))
          .run();

        tx.update(organizationMembers)
          .set({ status: nextActive ? 'active' : 'inactive' })
          .where(
            and(
              eq(organizationMembers.userId, linked.profile.id),
              eq(organizationMembers.organizationId, authUser.organizationId)
            )
          )
          .run();
      });

      if (nextActive) {
        await clearLoginAttempts(buildLockoutKey(linked.profile.email));
      }

      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: nextActive ? 'Student login activated' : 'Student login deactivated',
        entityType: 'user',
        entityId: linked.profile.id,
        referenceText: `${existing.fullName} (${linked.profile.email})`,
        result: nextActive ? 'Active' : 'Deactivated',
      });

      await recordSecurityEvent({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        email: linked.profile.email,
        eventType: nextActive ? 'student_account_activated' : 'student_account_deactivated',
        severity: nextActive ? 'info' : 'warning',
        req,
        details: {
          studentId: existing.id,
          studentUserId: linked.profile.id,
        },
      });

      res.json({
        accountStatus: (nextActive ? 'active' : 'deactivated') as StudentAccountStatus,
        loginEmail: linked.profile.email,
        userId: linked.profile.id,
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Update student account status error:', err);
      res.status(500).json({ error: 'Failed to update student login access' });
    }
  }
);

router.delete('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const studentId = parsePositiveInt(req.params.id, 'student ID');

    const [existing] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Student not found' });

    const linked = existing.userId
      ? await getLinkedStudentAccount(authUser.organizationId, existing.userId)
      : null;

    const deleted = db.transaction((tx) => {
      const txDeleted = tx
        .delete(students)
        .where(
          and(eq(students.id, studentId), eq(students.organizationId, authUser.organizationId))
        )
        .returning()
        .get();

      if (txDeleted && linked?.membership && linked.profile.role === 'student') {
        tx.update(userProfiles)
          .set({
            isActive: false,
            tokenVersion: (linked.profile.tokenVersion ?? 1) + 1,
            resetTokenHash: null,
            resetTokenExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(and(eq(userProfiles.id, linked.profile.id), eq(userProfiles.role, 'student')))
          .run();

        tx.update(organizationMembers)
          .set({ status: 'inactive' })
          .where(
            and(
              eq(organizationMembers.userId, linked.profile.id),
              eq(organizationMembers.organizationId, authUser.organizationId)
            )
          )
          .run();
      }
      return txDeleted;
    });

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

    const [existingPhoto] = await db
      .select({
        storagePath: studentPhotos.storagePath,
        storageStatus: studentPhotos.storageStatus,
      })
      .from(studentPhotos)
      .where(eq(studentPhotos.studentId, studentId))
      .limit(1);

    await db.delete(studentPhotos).where(eq(studentPhotos.studentId, studentId));
    await db
      .update(students)
      .set({ photoConsent: false, updatedAt: new Date() })
      .where(eq(students.id, studentId));

    if (existingPhoto?.storagePath && existingPhoto.storageStatus === 'uploaded') {
      const caller = await extractVerifiedFirebaseCaller(req as FirebaseRequest);
      if (caller) {
        await deleteStorageObject(caller.idToken, existingPhoto.storagePath);
      }
    }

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

      let normalizedParentPhone = '';
      const rawRowParentPhone = sanitizeText(r.guardianContact, 40);
      if (rawRowParentPhone) {
        const phoneCheck = normalizeParentPhoneNumber(rawRowParentPhone);
        if (!phoneCheck.valid) {
          errors.push(`Row ${i + 1}: Invalid parent mobile number for ${fullName}`);
          continue;
        }
        normalizedParentPhone = phoneCheck.e164;
      }

      const safeOptPhone = (val: unknown) => {
        const raw = sanitizeText(val, 40);
        if (!raw) return '';
        const chk = normalizeParentPhoneNumber(raw);
        return chk.valid ? chk.e164 : '';
      };

      const rowStudentCode = generateCode('STU');
      const [created] = await db
        .insert(students)
        .values({
          organizationId: authUser.organizationId,
          studentCode: rowStudentCode,
          fullName,
          rollNumber,
          classId: targetClassId,
          divisionId: targetDivId,
          email: cleanRowEmail,
          phone: sanitizeText(r.phone, 40),
          fatherName: sanitizeText(r.fatherName, 120),
          motherName: sanitizeText(r.motherName, 120),
          guardianName:
            sanitizeText(r.guardianName, 120) ||
            sanitizeText(r.fatherName, 120) ||
            sanitizeText(r.motherName, 120),
          guardianContact: normalizedParentPhone,
          alternateMobile: safeOptPhone(r.alternateMobile),
          whatsappNumber: safeOptPhone(r.whatsappNumber) || normalizedParentPhone,
          emergencyContact: safeOptPhone(r.emergencyContact),
          gender: sanitizeText(r.gender, 20),
          bloodGroup: sanitizeText(r.bloodGroup, 10).toUpperCase(),
          admissionDate: sanitizeText(r.admissionDate, 20),
          address: sanitizeText(r.address, 300),
          city: sanitizeText(r.city, 80),
          state: sanitizeText(r.state, 80),
          pinCode: sanitizeText(r.pinCode, 16),
          dateOfBirth: sanitizeText(r.dateOfBirth, 20),
          admissionNumber:
            sanitizeText(r.admissionNumber, 60) ||
            `ADM-${new Date().getFullYear()}-${rowStudentCode.slice(-6)}`,
          photoConsent: false,
          isSampleRecord: false,
          contactVerified: true,
          isDemo: false,
          isActive: String(r.status || 'active').toLowerCase() !== 'inactive',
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
