import { relations } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const organizations = sqliteTable('organizations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  academicYear: text('academic_year').notNull().default('2026-2027'),
  settings: text('settings', { mode: 'json' })
    .$type<{
      allowStudentHistory: boolean;
      requirePhotoConsent: boolean;
      photoRetentionDays: number;
      allowManualCheckInByTeacher: boolean;
      qrPassExpiryDays: number;
      defaultCheckInCutoff: string;
      registrationLocked?: boolean;
      registrationLockedAt?: string;
    }>()
    .notNull()
    .default({
      allowStudentHistory: true,
      requirePhotoConsent: true,
      photoRetentionDays: 365,
      allowManualCheckInByTeacher: true,
      qrPassExpiryDays: 365,
      defaultCheckInCutoff: '09:30',
    }),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const userProfiles = sqliteTable('user_profiles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull().default('student'), // 'admin' | 'teacher' | 'student'
  isSuperAdmin: integer('is_super_admin', { mode: 'boolean' }).notNull().default(false),
  passwordHash: text('password_hash'),
  passwordSalt: text('password_salt'),
  loginCodeHash: text('login_code_hash'),
  loginCodeSalt: text('login_code_salt'),
  loginCodeLookupHash: text('login_code_lookup_hash'),
  createdByUserId: integer('created_by_user_id'),
  passkeyCredentials: text('passkey_credentials', { mode: 'json' })
    .$type<
      Array<{
        id: string;
        label: string;
        publicKey: string;
        createdAt: string;
      }>
    >()
    .notNull()
    .default([]),
  resetTokenHash: text('reset_token_hash'),
  resetTokenExpiresAt: integer('reset_token_expires_at', { mode: 'timestamp' }),
  tokenVersion: integer('token_version').notNull().default(1),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const organizationMembers = sqliteTable(
  'organization_members',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => userProfiles.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('student'),
    status: text('status').notNull().default('active'),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('org_member_unique_idx').on(table.organizationId, table.userId),
  ]
);

export const classes = sqliteTable(
  'classes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    academicYear: text('academic_year').notNull().default('2026-2027'),
    capacity: integer('capacity').notNull().default(60),
    description: text('description').default(''),
    isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index('classes_org_idx').on(table.organizationId)]
);

export const divisions = sqliteTable(
  'divisions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    classId: integer('class_id')
      .references(() => classes.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    capacity: integer('capacity').notNull().default(40),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('division_class_name_idx').on(table.classId, table.name),
  ]
);

export const subjects = sqliteTable(
  'subjects',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    code: text('code').default(''),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('subjects_org_name_idx').on(table.organizationId, table.name),
  ]
);

export const teachers = sqliteTable(
  'teachers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
    teacherCode: text('teacher_code').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email').notNull(),
    phone: text('phone').default(''),
    subjectsList: text('subjects_list', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default([]),
    canMarkAttendance: integer('can_mark_attendance', { mode: 'boolean' })
      .notNull()
      .default(true),
    canScanQr: integer('can_scan_qr', { mode: 'boolean' }).notNull().default(true),
    canManualVerify: integer('can_manual_verify', { mode: 'boolean' })
      .notNull()
      .default(true),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('teachers_org_code_idx').on(table.organizationId, table.teacherCode),
    index('teachers_email_idx').on(table.email),
  ]
);

export const teacherAssignments = sqliteTable(
  'teacher_assignments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    teacherId: integer('teacher_id')
      .references(() => teachers.id, { onDelete: 'cascade' })
      .notNull(),
    classId: integer('class_id')
      .references(() => classes.id, { onDelete: 'cascade' })
      .notNull(),
    divisionId: integer('division_id').references(() => divisions.id, { onDelete: 'cascade' }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    subjectName: text('subject_name').default(''),
    isClassTeacher: integer('is_class_teacher', { mode: 'boolean' })
      .notNull()
      .default(false),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index('teacher_assignments_teacher_idx').on(table.teacherId),
    index('teacher_assignments_class_idx').on(table.classId, table.divisionId),
  ]
);

export const classSchedules = sqliteTable(
  'class_schedules',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    classId: integer('class_id')
      .references(() => classes.id, { onDelete: 'cascade' })
      .notNull(),
    divisionId: integer('division_id')
      .references(() => divisions.id, { onDelete: 'cascade' })
      .notNull(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    subjectName: text('subject_name').notNull(),
    teacherId: integer('teacher_id')
      .references(() => teachers.id, { onDelete: 'cascade' })
      .notNull(),
    weekday: integer('weekday').notNull(), // 0=Sun, 1=Mon ... 6=Sat
    startTime: text('start_time').notNull(), // HH:MM
    endTime: text('end_time').notNull(), // HH:MM
    roomNumber: text('room_number').default(''),
    isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index('schedules_class_day_idx').on(table.classId, table.divisionId, table.weekday),
    index('schedules_teacher_day_idx').on(table.teacherId, table.weekday),
  ]
);

export const students = sqliteTable(
  'students',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    studentCode: text('student_code').notNull(),
    userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
    fullName: text('full_name').notNull(),
    rollNumber: text('roll_number').notNull(),
    classId: integer('class_id')
      .references(() => classes.id, { onDelete: 'cascade' })
      .notNull(),
    divisionId: integer('division_id')
      .references(() => divisions.id, { onDelete: 'cascade' })
      .notNull(),
    email: text('email').default(''),
    phone: text('phone').default(''),
    fatherName: text('father_name').default(''),
    motherName: text('mother_name').default(''),
    guardianName: text('guardian_name').default(''),
    guardianContact: text('guardian_contact').default(''),
    alternateMobile: text('alternate_mobile').default(''),
    whatsappNumber: text('whatsapp_number').default(''),
    emergencyContact: text('emergency_contact').default(''),
    gender: text('gender').default(''),
    bloodGroup: text('blood_group').default(''),
    admissionDate: text('admission_date').default(''),
    address: text('address').default(''),
    city: text('city').default(''),
    state: text('state').default(''),
    pinCode: text('pin_code').default(''),
    dateOfBirth: text('date_of_birth').default(''),
    admissionNumber: text('admission_number').default(''),
    notes: text('notes').default(''),
    photoConsent: integer('photo_consent', { mode: 'boolean' }).notNull().default(false),
    photoConsentAt: integer('photo_consent_at', { mode: 'timestamp' }),
    isSampleRecord: integer('is_sample_record', { mode: 'boolean' }).notNull().default(false),
    contactVerified: integer('contact_verified', { mode: 'boolean' }).notNull().default(true),
    isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('students_org_code_idx').on(table.organizationId, table.studentCode),
    uniqueIndex('students_class_div_roll_idx').on(
      table.classId,
      table.divisionId,
      table.rollNumber
    ),
    index('students_org_class_idx').on(table.organizationId, table.classId),
    index('students_admission_idx').on(table.organizationId, table.admissionNumber),
  ]
);

export const studentPhotos = sqliteTable(
  'student_photos',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    studentId: integer('student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    mimeType: text('mime_type').notNull().default('image/jpeg'),
    imageData: text('image_data').notNull(),
    storagePath: text('storage_path').notNull().default(''),
    storageStatus: text('storage_status').notNull().default('pending_auth'),
    sizeBytes: integer('size_bytes').notNull().default(0),
    contentHash: text('content_hash').notNull().default(''),
    consentGiven: integer('consent_given', { mode: 'boolean' }).notNull().default(true),
    consentBy: text('consent_by').default(''),
    retentionDays: integer('retention_days').notNull().default(365),
    capturedByUserId: integer('captured_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index('student_photos_student_idx').on(table.studentId)]
);

export const studentQrPasses = sqliteTable(
  'student_qr_passes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    studentId: integer('student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenValue: text('token_value').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'revoked'
    issuedAt: integer('issued_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    revokedAt: integer('revoked_at', { mode: 'timestamp' }),
    lastScannedAt: integer('last_scanned_at', { mode: 'timestamp' }),
  },
  (table) => [index('qr_passes_student_idx').on(table.studentId, table.status)]
);

export const attendanceSessions = sqliteTable(
  'attendance_sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    classId: integer('class_id')
      .references(() => classes.id, { onDelete: 'cascade' })
      .notNull(),
    divisionId: integer('division_id')
      .references(() => divisions.id, { onDelete: 'cascade' })
      .notNull(),
    attendanceDate: text('attendance_date').notNull(), // YYYY-MM-DD
    qrSessionToken: text('qr_session_token').notNull(),
    createdByUserId: integer('created_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('attendance_session_unique_idx').on(
      table.classId,
      table.divisionId,
      table.attendanceDate
    ),
  ]
);

export const attendanceRecords = sqliteTable(
  'attendance_records',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    sessionId: integer('session_id')
      .references(() => attendanceSessions.id, { onDelete: 'cascade' })
      .notNull(),
    studentId: integer('student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull(),
    classId: integer('class_id')
      .references(() => classes.id, { onDelete: 'cascade' })
      .notNull(),
    divisionId: integer('division_id')
      .references(() => divisions.id, { onDelete: 'cascade' })
      .notNull(),
    attendanceDate: text('attendance_date').notNull(), // YYYY-MM-DD
    status: text('status').notNull().default('not_checked_in'), // 'present' | 'absent' | 'not_checked_in'
    checkInTime: integer('check_in_time', { mode: 'timestamp' }),
    checkOutTime: integer('check_out_time', { mode: 'timestamp' }),
    checkOutMethod: text('check_out_method').default(''),
    checkOutByUserId: integer('check_out_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    verificationMethod: text('verification_method').default('manual_register'),
    verificationStatus: text('verification_status').default('none'),
    markedByUserId: integer('marked_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'set null' }),
    notes: text('notes').default(''),
    isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('attendance_student_date_idx').on(table.studentId, table.attendanceDate),
    index('attendance_class_date_idx').on(
      table.classId,
      table.divisionId,
      table.attendanceDate
    ),
  ]
);

export const photoVerificationRecords = sqliteTable(
  'photo_verification_records',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    studentId: integer('student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull(),
    attendanceDate: text('attendance_date').notNull(),
    qrPassId: integer('qr_pass_id').references(() => studentQrPasses.id, {
      onDelete: 'set null',
    }),
    livePhotoData: text('live_photo_data').notNull(),
    storagePath: text('storage_path').notNull().default(''),
    storageStatus: text('storage_status').notNull().default('pending_auth'),
    sizeBytes: integer('size_bytes').notNull().default(0),
    contentHash: text('content_hash').notNull().default(''),
    verificationResult: text('verification_result').notNull(), // 'confirmed' | 'rejected'
    rejectionReason: text('rejection_reason').default(''),
    verifiedByUserId: integer('verified_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'set null' }),
    verifiedAt: integer('verified_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index('photo_verif_student_date_idx').on(table.studentId, table.attendanceDate)]
);

export const manualIdVerifications = sqliteTable(
  'manual_id_verifications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    studentId: integer('student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull(),
    attendanceDate: text('attendance_date').notNull(),
    idDocumentType: text('id_document_type').notNull(),
    reason: text('reason').notNull(),
    verifiedByUserId: integer('verified_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'set null' }),
    verifiedAt: integer('verified_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index('manual_id_verif_student_idx').on(table.studentId, table.attendanceDate)]
);

export const googleConnections = sqliteTable('google_connections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => userProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  googleEmail: text('google_email').notNull(),
  status: text('status').notNull().default('connected'), // 'connected' | 'disconnected'
  connectedAt: integer('connected_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const connectedSpreadsheets = sqliteTable('connected_spreadsheets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull(),
  connectionId: integer('connection_id').references(() => googleConnections.id, {
    onDelete: 'set null',
  }),
  spreadsheetId: text('spreadsheet_id').notNull(),
  spreadsheetName: text('spreadsheet_name').notNull(),
  worksheetName: text('worksheet_name').notNull(),
  columnMapping: text('column_mapping', { mode: 'json' })
    .$type<Record<string, string>>()
    .notNull()
    .default({}),
  lastSyncedAt: integer('last_synced_at', { mode: 'timestamp' }),
  status: text('status').notNull().default('active'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const importHistory = sqliteTable('import_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
  source: text('source').notNull(), // 'csv' | 'google_sheets'
  fileName: text('file_name').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  importedCount: integer('imported_count').notNull().default(0),
  skippedCount: integer('skipped_count').notNull().default(0),
  errorCount: integer('error_count').notNull().default(0),
  errors: text('errors', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const syncHistory = sqliteTable('sync_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull(),
  spreadsheetRecordId: integer('spreadsheet_record_id').references(
    () => connectedSpreadsheets.id,
    { onDelete: 'set null' }
  ),
  userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
  rowsSynced: integer('rows_synced').notNull().default(0),
  duplicateCount: integer('duplicate_count').notNull().default(0),
  errorCount: integer('error_count').notNull().default(0),
  status: text('status').notNull().default('success'),
  errorLog: text('error_log').default(''),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const reports = sqliteTable('reports', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
  reportType: text('report_type').notNull(),
  title: text('title').notNull(),
  filters: text('filters', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  format: text('format').notNull().default('view'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const activityLogs = sqliteTable(
  'activity_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
    userName: text('user_name').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').default(''),
    referenceText: text('reference_text').default(''),
    verificationMethod: text('verification_method').default('—'),
    result: text('result').notNull().default('Success'),
    details: text('details', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index('activity_logs_org_created_idx').on(table.organizationId, table.createdAt)]
);

export const notifications = sqliteTable(
  'notifications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    isRead: integer('is_read', { mode: 'boolean' }).notNull().default(false),
    metadata: text('metadata', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index('notifications_org_user_idx').on(table.organizationId, table.userId)]
);

export const authLockouts = sqliteTable('auth_lockouts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  identifierKey: text('identifier_key').notNull().unique(),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lastFailedAt: integer('last_failed_at', { mode: 'timestamp' }),
  lockedUntil: integer('locked_until', { mode: 'timestamp' }),
  lastIp: text('last_ip').default(''),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const securityEvents = sqliteTable(
  'security_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    userId: integer('user_id').references(() => userProfiles.id, { onDelete: 'set null' }),
    email: text('email').default(''),
    eventType: text('event_type').notNull(),
    severity: text('severity').notNull().default('info'),
    ipAddress: text('ip_address').default(''),
    userAgent: text('user_agent').default(''),
    path: text('path').default(''),
    method: text('method').default(''),
    details: text('details', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index('security_events_org_created_idx').on(table.organizationId, table.createdAt),
    index('security_events_type_idx').on(table.eventType, table.createdAt),
  ]
);

export const smsSettings = sqliteTable('sms_settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  gatewayProvider: text('gateway_provider').notNull().default('android_sim'), // 'android_sim' | 'msg91' | 'fast2sms' | 'twilio' | 'custom_dlt_webhook'
  senderId: text('sender_id').notNull().default('Personal SIM'),
  countryCode: text('country_code').notNull().default('+91'),
  adminMobileNumber: text('admin_mobile_number').notNull().default(''),
  parentNotificationsEnabled: integer('parent_notifications_enabled', { mode: 'boolean' })
    .notNull()
    .default(true),
  adminNotificationsEnabled: integer('admin_notifications_enabled', { mode: 'boolean' })
    .notNull()
    .default(false),
  androidGatewayConnectionMode: text('android_gateway_connection_mode')
    .notNull()
    .default('agent_polling'), // 'agent_polling' | 'http_push'
  androidGatewayEndpointUrl: text('android_gateway_endpoint_url').notNull().default(''),
  androidGatewayTokenHash: text('android_gateway_token_hash').notNull().default(''),
  androidGatewayDeviceName: text('android_gateway_device_name').notNull().default(''),
  androidGatewayLastSeenAt: integer('android_gateway_last_seen_at', { mode: 'timestamp' }),
  androidGatewayLastError: text('android_gateway_last_error').notNull().default(''),
  androidGatewayBattery: integer('android_gateway_battery'),
  dltEntityId: text('dlt_entity_id').default(''),
  dltCheckInTemplateId: text('dlt_check_in_template_id').default(''),
  dltCheckOutTemplateId: text('dlt_check_out_template_id').default(''),
  checkInMessageTemplate: text('check_in_message_template')
    .notNull()
    .default(
      'Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration'
    ),
  checkOutMessageTemplate: text('check_out_message_template')
    .notNull()
    .default(
      'Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration'
    ),
  updatedByUserId: integer('updated_by_user_id').references(() => userProfiles.id, {
    onDelete: 'set null',
  }),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const smsNotifications = sqliteTable(
  'sms_notifications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }),
    attendanceRecordId: integer('attendance_record_id').references(
      () => attendanceRecords.id,
      { onDelete: 'cascade' }
    ),
    attendanceDate: text('attendance_date').notNull(), // YYYY-MM-DD
    eventType: text('event_type').notNull(), // 'check_in' | 'check_out' | 'test'
    recipientType: text('recipient_type').notNull().default('parent'), // 'parent' | 'admin'
    idempotencyKey: text('idempotency_key').notNull(),
    recipientPhone: text('recipient_phone').notNull().default(''),
    senderIdentity: text('sender_identity').notNull().default(''),
    messageBody: text('message_body').notNull().default(''),
    gatewayProvider: text('gateway_provider').notNull().default('android_sim'),
    dltTemplateId: text('dlt_template_id').default(''),
    status: text('status').notNull().default('pending'), // 'pending' | 'sending' | 'sent' | 'delivered' | 'failed'
    providerMessageId: text('provider_message_id').default(''),
    providerResponse: text('provider_response').default(''),
    errorMessage: text('error_message').default(''),
    attemptCount: integer('attempt_count').notNull().default(1),
    claimedAt: integer('claimed_at', { mode: 'timestamp' }),
    eventTimestamp: integer('event_timestamp', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    sentAt: integer('sent_at', { mode: 'timestamp' }),
    deliveredAt: integer('delivered_at', { mode: 'timestamp' }),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('sms_notif_idempotency_idx').on(table.idempotencyKey),
    uniqueIndex('sms_notif_record_event_idx').on(
      table.attendanceRecordId,
      table.eventType,
      table.recipientType
    ),
    uniqueIndex('sms_notif_student_date_event_idx').on(
      table.organizationId,
      table.studentId,
      table.attendanceDate,
      table.eventType,
      table.recipientType
    ),
    index('sms_notif_org_event_created_idx').on(
      table.organizationId,
      table.eventType,
      table.createdAt
    ),
    index('sms_notif_org_status_idx').on(table.organizationId, table.status, table.createdAt),
  ]
);

export const brandingSettings = sqliteTable(
  'branding_settings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteName: text('website_name').notNull().default('Institute Portal'),
    instituteName: text('institute_name').notNull().default('Institute Portal'),
    shortName: text('short_name').notNull().default('Portal'),
    browserTabTitle: text('browser_tab_title').notNull().default('Institute Portal'),
    logoData: text('logo_data').notNull().default(''),
    logoMimeType: text('logo_mime_type').notNull().default(''),
    logoStoragePath: text('logo_storage_path').notNull().default(''),
    logoLocalFile: text('logo_local_file').notNull().default(''),
    faviconData: text('favicon_data').notNull().default(''),
    faviconMimeType: text('favicon_mime_type').notNull().default(''),
    faviconStoragePath: text('favicon_storage_path').notNull().default(''),
    faviconLocalFile: text('favicon_local_file').notNull().default(''),
    primaryColor: text('primary_color').notNull().default('#5B8DEF'),
    secondaryColor: text('secondary_color').notNull().default('#55BFA5'),
    updatedByUserId: integer('updated_by_user_id').references(() => userProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex('branding_settings_org_idx').on(table.organizationId)]
);

export const messageConversations = sqliteTable(
  'message_conversations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    staffUserId: integer('staff_user_id')
      .references(() => userProfiles.id, { onDelete: 'cascade' })
      .notNull(),
    staffRole: text('staff_role').notNull(), // 'admin' | 'teacher'
    studentId: integer('student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull(),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    lastMessageAt: integer('last_message_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    lastSenderRole: text('last_sender_role').notNull().default(''), // 'admin' | 'teacher' | 'student'
    unreadForStaff: integer('unread_for_staff').notNull().default(0),
    unreadForStudent: integer('unread_for_student').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('msg_conv_org_staff_student_idx').on(
      table.organizationId,
      table.staffUserId,
      table.studentId
    ),
    index('msg_conv_org_student_idx').on(
      table.organizationId,
      table.studentId,
      table.lastMessageAt
    ),
    index('msg_conv_org_staff_idx').on(
      table.organizationId,
      table.staffUserId,
      table.lastMessageAt
    ),
    index('msg_conv_org_last_idx').on(table.organizationId, table.lastMessageAt),
  ]
);

export const bulkMessageGroups = sqliteTable(
  'bulk_message_groups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    groupUid: text('group_uid').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    senderUserId: integer('sender_user_id')
      .references(() => userProfiles.id, { onDelete: 'cascade' })
      .notNull(),
    senderRole: text('sender_role').notNull(), // 'admin' | 'teacher'
    scopeType: text('scope_type').notNull(), // 'class' | 'all_students'
    classId: integer('class_id').references(() => classes.id, { onDelete: 'set null' }),
    divisionId: integer('division_id').references(() => divisions.id, { onDelete: 'set null' }),
    targetLabel: text('target_label').notNull().default(''),
    content: text('content').notNull(),
    totalRecipients: integer('total_recipients').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    status: text('status').notNull().default('pending'), // 'pending' | 'sending' | 'completed' | 'partial' | 'failed'
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('bulk_msg_group_uid_idx').on(table.groupUid),
    uniqueIndex('bulk_msg_org_sender_idem_idx').on(
      table.organizationId,
      table.senderUserId,
      table.idempotencyKey
    ),
    index('bulk_msg_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);

export const internalMessages = sqliteTable(
  'internal_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    messageUid: text('message_uid').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    conversationId: integer('conversation_id')
      .references(() => messageConversations.id, { onDelete: 'cascade' })
      .notNull(),
    senderUserId: integer('sender_user_id')
      .references(() => userProfiles.id, { onDelete: 'cascade' })
      .notNull(),
    senderRole: text('sender_role').notNull(), // 'admin' | 'teacher' | 'student'
    recipientStudentId: integer('recipient_student_id')
      .references(() => students.id, { onDelete: 'cascade' })
      .notNull(),
    content: text('content').notNull(),
    deliveryStatus: text('delivery_status').notNull().default('delivered'), // 'sent' | 'delivered' | 'read' | 'failed'
    bulkGroupId: integer('bulk_group_id').references(() => bulkMessageGroups.id, {
      onDelete: 'set null',
    }),
    clientRequestId: text('client_request_id'),
    readAt: integer('read_at', { mode: 'timestamp' }),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex('internal_msg_uid_idx').on(table.messageUid),
    index('internal_msg_conv_created_idx').on(table.conversationId, table.createdAt, table.id),
    index('internal_msg_org_student_idx').on(
      table.organizationId,
      table.recipientStudentId,
      table.createdAt
    ),
    index('internal_msg_bulk_idx').on(table.bulkGroupId),
  ]
);

export const classesRelations = relations(classes, ({ many }) => ({
  divisions: many(divisions),
  students: many(students),
}));

export const divisionsRelations = relations(divisions, ({ one }) => ({
  parentClass: one(classes, {
    fields: [divisions.classId],
    references: [classes.id],
  }),
}));

export const studentsRelations = relations(students, ({ one }) => ({
  studentClass: one(classes, {
    fields: [students.classId],
    references: [classes.id],
  }),
  division: one(divisions, {
    fields: [students.divisionId],
    references: [divisions.id],
  }),
  photo: one(studentPhotos, {
    fields: [students.id],
    references: [studentPhotos.studentId],
  }),
}));
