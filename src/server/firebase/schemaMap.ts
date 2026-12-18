import { FIREBASE_CONFIG } from './config.ts';

/**
 * All 27 SQLite tables in strict parent-before-child topological order so
 * hydration inserts satisfy foreign keys cleanly.
 */
export const TRACKED_TABLES = [
  'organizations',
  'user_profiles',
  'organization_members',
  'classes',
  'divisions',
  'subjects',
  'teachers',
  'teacher_assignments',
  'class_schedules',
  'students',
  'student_photos',
  'student_qr_passes',
  'attendance_sessions',
  'attendance_records',
  'photo_verification_records',
  'manual_id_verifications',
  'google_connections',
  'connected_spreadsheets',
  'import_history',
  'sync_history',
  'reports',
  'activity_logs',
  'notifications',
  'auth_lockouts',
  'security_events',
  'sms_settings',
  'sms_notifications',
  'branding_settings',
  'message_conversations',
  'bulk_message_groups',
  'internal_messages',
] as const;

export type TrackedTable = (typeof TRACKED_TABLES)[number];

export const ORG_SUBCOLLECTIONS: Partial<Record<TrackedTable, string>> = {
  organization_members: 'members',
  classes: 'classes',
  divisions: 'divisions',
  subjects: 'subjects',
  teachers: 'teachers',
  teacher_assignments: 'teacherAssignments',
  class_schedules: 'classSchedules',
  students: 'students',
  student_photos: 'studentPhotos',
  student_qr_passes: 'studentQrPasses',
  attendance_sessions: 'attendanceSessions',
  attendance_records: 'attendanceRecords',
  photo_verification_records: 'photoVerifications',
  manual_id_verifications: 'manualIdVerifications',
  google_connections: 'googleConnections',
  connected_spreadsheets: 'connectedSpreadsheets',
  import_history: 'importHistory',
  sync_history: 'syncHistory',
  reports: 'reports',
  activity_logs: 'activityLogs',
  notifications: 'notifications',
  security_events: 'securityEvents',
  sms_settings: 'smsSettings',
  sms_notifications: 'smsNotifications',
  branding_settings: 'brandingSettings',
  message_conversations: 'messageConversations',
  bulk_message_groups: 'bulkMessageGroups',
  internal_messages: 'internalMessages',
};

const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export function clip(val: unknown, maxLen: number, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  const raw = String(val).replace(CONTROL_CHARS_RE, '');
  if (!raw && fallback) return fallback;
  if (raw.length <= maxLen) return raw;
  return Array.from(raw).slice(0, maxLen).join('');
}

export function safeUid(val: unknown, fallbackId: number): string {
  const cleaned = clip(val, 128, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || `user_${fallbackId}`;
}

export function toInt(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

export function toOptInt(val: unknown): number | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  const n = Number(val);
  if (!Number.isFinite(n)) return undefined;
  return Math.trunc(n);
}

export function toBool(val: unknown, fallback = false): boolean {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  return val === '1' || val === 'true';
}

export function tsToMs(val: unknown, fallbackNow = false): number | undefined {
  if (val === null || val === undefined || val === '') {
    return fallbackNow ? Date.now() : undefined;
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallbackNow ? Date.now() : undefined;
  return n > 1e12 ? Math.trunc(n) : Math.trunc(n) * 1000;
}

export function msToSqliteSec(val: unknown, fallbackNow = false): number | null {
  if (val === null || val === undefined || val === '') {
    return fallbackNow ? Math.floor(Date.now() / 1000) : null;
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallbackNow ? Math.floor(Date.now() / 1000) : null;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function parseJsonObject(val: unknown, maxKeys: number): Record<string, unknown> {
  let parsed: unknown = val;
  if (typeof val === 'string') {
    try {
      parsed = JSON.parse(val);
    } catch {
      parsed = {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (count >= maxKeys) break;
    if (v === undefined) continue;
    out[k.slice(0, 100)] = sanitizeNestedValue(v, 0);
    count++;
  }
  return out;
}

function sanitizeNestedValue(val: unknown, depth: number): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'string') return clip(val, 2000);
  if (depth >= 4) return clip(String(val), 500);
  if (Array.isArray(val)) {
    return val.slice(0, 100).map((item) => sanitizeNestedValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (count >= 50) break;
      if (v === undefined) continue;
      out[k.slice(0, 100)] = sanitizeNestedValue(v, depth + 1);
      count++;
    }
    return out;
  }
  return clip(String(val), 500);
}

function parseJsonStringArray(val: unknown, maxItems: number, maxItemLen: number): string[] {
  let parsed: unknown = val;
  if (typeof val === 'string') {
    try {
      parsed = JSON.parse(val);
    } catch {
      parsed = [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, maxItems).map((item) => clip(item, maxItemLen));
}

function parseJsonMapArray(val: unknown, maxItems: number): Array<Record<string, unknown>> {
  let parsed: unknown = val;
  if (typeof val === 'string') {
    try {
      parsed = JSON.parse(val);
    } catch {
      parsed = [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .slice(0, maxItems)
    .map((item) => parseJsonObject(item, 20));
}

function oneOf<T extends string>(val: unknown, allowed: readonly T[], fallback: T): T {
  const s = typeof val === 'string' ? val.trim() : '';
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
}

function safeIsoDate(val: unknown, fallback = '1970-01-01'): string {
  const s = clip(val, 10, '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback;
}

function setOpt(target: Record<string, unknown>, key: string, value: unknown) {
  if (value !== undefined && value !== null) {
    target[key] = value;
  }
}

export interface MappedDocument {
  docPath: string;
  fields: Record<string, unknown>;
  mutableKeys: readonly string[];
}

export interface PhotoMetadataOverride {
  storagePath: string;
  storageBucket: string;
  storageStatus: 'uploaded' | 'pending_bucket' | 'pending_auth';
  sizeBytes: number;
  contentHash: string;
}

export function getFirestoreDocPath(
  table: TrackedTable,
  rowId: number,
  orgId = 1
): string {
  const safeOrg = orgId >= 1 ? orgId : 1;
  if (table === 'organizations') return `organizations/${rowId}`;
  if (table === 'user_profiles') return `userProfiles/${rowId}`;
  if (table === 'auth_lockouts') return `authLockouts/${rowId}`;
  const sub = ORG_SUBCOLLECTIONS[table];
  if (!sub) throw new Error(`Unknown table: ${table}`);
  return `organizations/${safeOrg}/${sub}/${rowId}`;
}

export function getOrgIdFromRow(table: TrackedTable, row: Record<string, unknown>): number {
  if (table === 'organizations') return Math.max(1, toInt(row.id, 1));
  if (table === 'user_profiles' || table === 'auth_lockouts') return 1;
  return Math.max(1, toInt(row.organization_id, 1));
}

export function mapSqliteRowToFirestore(
  table: TrackedTable,
  row: Record<string, unknown>,
  photoOverride?: PhotoMetadataOverride
): MappedDocument[] {
  const id = Math.max(1, toInt(row.id, 1));
  const orgId = getOrgIdFromRow(table, row);
  const nowMs = Date.now();
  const docPath = getFirestoreDocPath(table, id, orgId);

  switch (table) {
    case 'organizations':
      return [
        {
          docPath,
          fields: {
            id,
            name: clip(row.name, 140, 'Institute Portal') || 'Institute Portal',
            academicYear: clip(row.academic_year, 40, '2026-2027') || '2026-2027',
            settings: parseJsonObject(row.settings, 30),
            sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
            sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
          },
          mutableKeys: ['name', 'academicYear', 'settings', 'sourceUpdatedAtMs'],
        },
      ];

    case 'user_profiles': {
      const profile: MappedDocument = {
        docPath,
        fields: {
          id,
          uid: safeUid(row.uid, id),
          email: clip(row.email, 254, `user${id}@invalid.local`).toLowerCase(),
          fullName: clip(row.full_name, 160, 'User') || 'User',
          role: oneOf(row.role, ['admin', 'teacher', 'student'], 'student'),
          isSuperAdmin: toBool(row.is_super_admin, false),
          tokenVersion: Math.max(1, toInt(row.token_version, 1)),
          isActive: toBool(row.is_active, true),
          isDemo: toBool(row.is_demo, false),
          sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
          sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
        },
        mutableKeys: [
          'uid',
          'email',
          'fullName',
          'role',
          'isSuperAdmin',
          'createdByUserId',
          'tokenVersion',
          'isActive',
          'isDemo',
          'sourceUpdatedAtMs',
        ],
      };
      if (row.created_by_user_id !== null && row.created_by_user_id !== undefined) {
        setOpt(profile.fields, 'createdByUserId', toOptInt(row.created_by_user_id));
      }

      // Strictly isolated admin-only credential document (salted scrypt hashes only; never plaintext).
      const credFields: Record<string, unknown> = {
        userId: id,
        passkeyCredentials: parseJsonMapArray(row.passkey_credentials, 20),
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      if (row.password_hash) setOpt(credFields, 'passwordHash', clip(row.password_hash, 256));
      if (row.password_salt) setOpt(credFields, 'passwordSalt', clip(row.password_salt, 128));
      if (row.login_code_hash) setOpt(credFields, 'loginCodeHash', clip(row.login_code_hash, 256));
      if (row.login_code_salt) setOpt(credFields, 'loginCodeSalt', clip(row.login_code_salt, 128));
      if (row.login_code_lookup_hash) {
        setOpt(credFields, 'loginCodeLookupHash', clip(row.login_code_lookup_hash, 128));
      }
      if (row.reset_token_hash) setOpt(credFields, 'resetTokenHash', clip(row.reset_token_hash, 256));
      setOpt(credFields, 'resetTokenExpiresAtMs', tsToMs(row.reset_token_expires_at, false));

      const cred: MappedDocument = {
        docPath: `userProfiles/${id}/credentials/auth`,
        fields: credFields,
        mutableKeys: [
          'passwordHash',
          'passwordSalt',
          'loginCodeHash',
          'loginCodeSalt',
          'loginCodeLookupHash',
          'resetTokenHash',
          'resetTokenExpiresAtMs',
          'passkeyCredentials',
          'sourceUpdatedAtMs',
        ],
      };
      return [profile, cred];
    }

    case 'organization_members':
      return [
        {
          docPath,
          fields: {
            id,
            organizationId: orgId,
            userId: Math.max(1, toInt(row.user_id, 1)),
            role: oneOf(row.role, ['admin', 'teacher', 'student'], 'student'),
            status: oneOf(row.status, ['active', 'inactive', 'suspended'], 'active'),
            sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
          },
          mutableKeys: ['userId', 'role', 'status'],
        },
      ];

    case 'classes':
      return [
        {
          docPath,
          fields: {
            id,
            organizationId: orgId,
            name: clip(row.name, 120, `Class ${id}`) || `Class ${id}`,
            academicYear: clip(row.academic_year, 40, '2026-2027'),
            capacity: Math.max(0, toInt(row.capacity, 60)),
            description: clip(row.description, 500, ''),
            isDemo: toBool(row.is_demo, false),
            sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
            sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
          },
          mutableKeys: ['name', 'academicYear', 'capacity', 'description', 'isDemo', 'sourceUpdatedAtMs'],
        },
      ];

    case 'divisions':
      return [
        {
          docPath,
          fields: {
            id,
            organizationId: orgId,
            classId: Math.max(1, toInt(row.class_id, 1)),
            name: clip(row.name, 60, 'A') || 'A',
            capacity: Math.max(0, toInt(row.capacity, 40)),
            sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
          },
          mutableKeys: ['classId', 'name', 'capacity'],
        },
      ];

    case 'subjects':
      return [
        {
          docPath,
          fields: {
            id,
            organizationId: orgId,
            name: clip(row.name, 120, `Subject ${id}`) || `Subject ${id}`,
            code: clip(row.code, 40, ''),
            sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
          },
          mutableKeys: ['name', 'code'],
        },
      ];

    case 'teachers': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        teacherCode: clip(row.teacher_code, 60, `TCH-${id}`) || `TCH-${id}`,
        fullName: clip(row.full_name, 160, 'Teacher') || 'Teacher',
        email: clip(row.email, 254, '').toLowerCase(),
        phone: clip(row.phone, 40, ''),
        subjectsList: parseJsonStringArray(row.subjects_list, 50, 120),
        canMarkAttendance: toBool(row.can_mark_attendance, true),
        canScanQr: toBool(row.can_scan_qr, true),
        canManualVerify: toBool(row.can_manual_verify, true),
        isActive: toBool(row.is_active, true),
        isDemo: toBool(row.is_demo, false),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'userId',
            'teacherCode',
            'fullName',
            'email',
            'phone',
            'subjectsList',
            'canMarkAttendance',
            'canScanQr',
            'canManualVerify',
            'isActive',
            'isDemo',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'teacher_assignments': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        teacherId: Math.max(1, toInt(row.teacher_id, 1)),
        classId: Math.max(1, toInt(row.class_id, 1)),
        subjectName: clip(row.subject_name, 120, ''),
        isClassTeacher: toBool(row.is_class_teacher, false),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'divisionId', toOptInt(row.division_id));
      setOpt(fields, 'subjectId', toOptInt(row.subject_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['teacherId', 'classId', 'divisionId', 'subjectId', 'subjectName', 'isClassTeacher'],
        },
      ];
    }

    case 'class_schedules': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        classId: Math.max(1, toInt(row.class_id, 1)),
        divisionId: Math.max(1, toInt(row.division_id, 1)),
        subjectName: clip(row.subject_name, 120, 'Class') || 'Class',
        teacherId: Math.max(1, toInt(row.teacher_id, 1)),
        weekday: Math.max(0, Math.min(6, toInt(row.weekday, 1))),
        startTime: clip(row.start_time, 10, '09:00') || '09:00',
        endTime: clip(row.end_time, 10, '09:45') || '09:45',
        roomNumber: clip(row.room_number, 40, ''),
        isDemo: toBool(row.is_demo, false),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'subjectId', toOptInt(row.subject_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'classId',
            'divisionId',
            'subjectId',
            'subjectName',
            'teacherId',
            'weekday',
            'startTime',
            'endTime',
            'roomNumber',
            'isDemo',
          ],
        },
      ];
    }

    case 'students': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        studentCode: clip(row.student_code, 60, `STU-${id}`) || `STU-${id}`,
        fullName: clip(row.full_name, 180, 'Student') || 'Student',
        rollNumber: clip(row.roll_number, 40, String(id)) || String(id),
        classId: Math.max(1, toInt(row.class_id, 1)),
        divisionId: Math.max(1, toInt(row.division_id, 1)),
        email: clip(row.email, 254, '').toLowerCase(),
        phone: clip(row.phone, 40, ''),
        fatherName: clip(row.father_name, 160, ''),
        motherName: clip(row.mother_name, 160, ''),
        guardianName: clip(row.guardian_name, 160, ''),
        guardianContact: clip(row.guardian_contact, 40, ''),
        alternateMobile: clip(row.alternate_mobile, 40, ''),
        whatsappNumber: clip(row.whatsapp_number, 40, ''),
        emergencyContact: clip(row.emergency_contact, 40, ''),
        gender: clip(row.gender, 40, ''),
        bloodGroup: clip(row.blood_group, 16, ''),
        admissionDate: clip(row.admission_date, 20, ''),
        address: clip(row.address, 500, ''),
        city: clip(row.city, 100, ''),
        state: clip(row.state, 100, ''),
        pinCode: clip(row.pin_code, 20, ''),
        dateOfBirth: clip(row.date_of_birth, 20, ''),
        admissionNumber: clip(row.admission_number, 60, ''),
        notes: clip(row.notes, 1000, ''),
        photoConsent: toBool(row.photo_consent, false),
        isSampleRecord: toBool(row.is_sample_record, false),
        contactVerified: toBool(row.contact_verified, true),
        isDemo: toBool(row.is_demo, false),
        isActive: toBool(row.is_active, true),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'userId', toOptInt(row.user_id));
      setOpt(fields, 'photoConsentAtMs', tsToMs(row.photo_consent_at, false));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'studentCode',
            'userId',
            'fullName',
            'rollNumber',
            'classId',
            'divisionId',
            'email',
            'phone',
            'fatherName',
            'motherName',
            'guardianName',
            'guardianContact',
            'alternateMobile',
            'whatsappNumber',
            'emergencyContact',
            'gender',
            'bloodGroup',
            'admissionDate',
            'address',
            'city',
            'state',
            'pinCode',
            'dateOfBirth',
            'admissionNumber',
            'notes',
            'photoConsent',
            'photoConsentAtMs',
            'isSampleRecord',
            'contactVerified',
            'isDemo',
            'isActive',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'student_photos': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        studentId: Math.max(1, toInt(row.student_id, 1)),
        mimeType: clip(row.mime_type, 60, 'image/jpeg') || 'image/jpeg',
        storagePath: clip(photoOverride?.storagePath ?? row.storage_path, 512, ''),
        storageBucket: clip(photoOverride?.storageBucket ?? FIREBASE_CONFIG.storageBucket, 160, ''),
        storageStatus: oneOf(
          photoOverride?.storageStatus ?? row.storage_status,
          ['uploaded', 'pending_bucket', 'pending_auth'],
          'pending_auth'
        ),
        sizeBytes: Math.max(0, toInt(photoOverride?.sizeBytes ?? row.size_bytes, 0)),
        contentHash: clip(photoOverride?.contentHash ?? row.content_hash, 128, ''),
        consentGiven: toBool(row.consent_given, true),
        consentBy: clip(row.consent_by, 160, ''),
        retentionDays: Math.max(0, toInt(row.retention_days, 365)),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'capturedByUserId', toOptInt(row.captured_by_user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'studentId',
            'mimeType',
            'storagePath',
            'storageBucket',
            'storageStatus',
            'sizeBytes',
            'contentHash',
            'consentGiven',
            'consentBy',
            'retentionDays',
            'capturedByUserId',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'student_qr_passes': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        studentId: Math.max(1, toInt(row.student_id, 1)),
        tokenHash: clip(row.token_hash, 128, `hash_${id}`) || `hash_${id}`,
        tokenValue: clip(row.token_value, 128, `dp_qr_${id}`) || `dp_qr_${id}`,
        status: oneOf(row.status, ['active', 'revoked'], 'active'),
        issuedAtMs: tsToMs(row.issued_at, true) ?? nowMs,
      };
      setOpt(fields, 'revokedAtMs', tsToMs(row.revoked_at, false));
      setOpt(fields, 'lastScannedAtMs', tsToMs(row.last_scanned_at, false));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['studentId', 'tokenHash', 'tokenValue', 'status', 'issuedAtMs', 'revokedAtMs', 'lastScannedAtMs'],
        },
      ];
    }

    case 'attendance_sessions': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        classId: Math.max(1, toInt(row.class_id, 1)),
        divisionId: Math.max(1, toInt(row.division_id, 1)),
        attendanceDate: safeIsoDate(row.attendance_date),
        qrSessionToken: clip(row.qr_session_token, 200, `sess_${id}`) || `sess_${id}`,
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'createdByUserId', toOptInt(row.created_by_user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['qrSessionToken'],
        },
      ];
    }

    case 'attendance_records': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        sessionId: Math.max(1, toInt(row.session_id, 1)),
        studentId: Math.max(1, toInt(row.student_id, 1)),
        classId: Math.max(1, toInt(row.class_id, 1)),
        divisionId: Math.max(1, toInt(row.division_id, 1)),
        attendanceDate: safeIsoDate(row.attendance_date),
        status: oneOf(row.status, ['present', 'absent', 'not_checked_in'], 'not_checked_in'),
        checkOutMethod: clip(row.check_out_method, 64, ''),
        verificationMethod: clip(row.verification_method, 64, 'manual_register'),
        verificationStatus: clip(row.verification_status, 32, 'none'),
        notes: clip(row.notes, 1000, ''),
        isDemo: toBool(row.is_demo, false),
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'checkInTimeMs', tsToMs(row.check_in_time, false));
      setOpt(fields, 'checkOutTimeMs', tsToMs(row.check_out_time, false));
      setOpt(fields, 'checkOutByUserId', toOptInt(row.check_out_by_user_id));
      setOpt(fields, 'markedByUserId', toOptInt(row.marked_by_user_id));
      setOpt(fields, 'teacherId', toOptInt(row.teacher_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'sessionId',
            'studentId',
            'classId',
            'divisionId',
            'attendanceDate',
            'status',
            'checkInTimeMs',
            'checkOutTimeMs',
            'checkOutMethod',
            'checkOutByUserId',
            'verificationMethod',
            'verificationStatus',
            'markedByUserId',
            'teacherId',
            'notes',
            'isDemo',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'photo_verification_records': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        studentId: Math.max(1, toInt(row.student_id, 1)),
        attendanceDate: safeIsoDate(row.attendance_date),
        storagePath: clip(photoOverride?.storagePath ?? row.storage_path, 512, ''),
        storageBucket: clip(photoOverride?.storageBucket ?? FIREBASE_CONFIG.storageBucket, 160, ''),
        storageStatus: oneOf(
          photoOverride?.storageStatus ?? row.storage_status,
          ['uploaded', 'pending_bucket', 'pending_auth'],
          'pending_auth'
        ),
        sizeBytes: Math.max(0, toInt(photoOverride?.sizeBytes ?? row.size_bytes, 0)),
        contentHash: clip(photoOverride?.contentHash ?? row.content_hash, 128, ''),
        verificationResult: oneOf(row.verification_result, ['confirmed', 'rejected'], 'confirmed'),
        rejectionReason: clip(row.rejection_reason, 500, ''),
        verifiedAtMs: tsToMs(row.verified_at, true) ?? nowMs,
      };
      setOpt(fields, 'qrPassId', toOptInt(row.qr_pass_id));
      setOpt(fields, 'verifiedByUserId', toOptInt(row.verified_by_user_id));
      setOpt(fields, 'teacherId', toOptInt(row.teacher_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['storagePath', 'storageBucket', 'storageStatus', 'sizeBytes', 'contentHash'],
        },
      ];
    }

    case 'manual_id_verifications': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        studentId: Math.max(1, toInt(row.student_id, 1)),
        attendanceDate: safeIsoDate(row.attendance_date),
        idDocumentType: clip(row.id_document_type, 80, 'ID Card') || 'ID Card',
        reason: clip(row.reason, 500, 'Manual check') || 'Manual check',
        verifiedAtMs: tsToMs(row.verified_at, true) ?? nowMs,
      };
      setOpt(fields, 'verifiedByUserId', toOptInt(row.verified_by_user_id));
      setOpt(fields, 'teacherId', toOptInt(row.teacher_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['idDocumentType', 'reason'],
        },
      ];
    }

    case 'google_connections':
      return [
        {
          docPath,
          fields: {
            id,
            organizationId: orgId,
            userId: Math.max(1, toInt(row.user_id, 1)),
            googleEmail: clip(row.google_email, 254, 'user@gmail.com').toLowerCase(),
            status: oneOf(row.status, ['connected', 'disconnected'], 'connected'),
            connectedAtMs: tsToMs(row.connected_at, true) ?? nowMs,
            sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
          },
          mutableKeys: ['googleEmail', 'status', 'connectedAtMs', 'sourceUpdatedAtMs'],
        },
      ];

    case 'connected_spreadsheets': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        spreadsheetId: clip(row.spreadsheet_id, 128, `sheet_${id}`) || `sheet_${id}`,
        spreadsheetName: clip(row.spreadsheet_name, 250, 'Spreadsheet') || 'Spreadsheet',
        worksheetName: clip(row.worksheet_name, 160, 'Sheet1') || 'Sheet1',
        columnMapping: parseJsonObject(row.column_mapping, 100),
        status: clip(row.status, 32, 'active') || 'active',
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'connectionId', toOptInt(row.connection_id));
      setOpt(fields, 'lastSyncedAtMs', tsToMs(row.last_synced_at, false));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'connectionId',
            'spreadsheetId',
            'spreadsheetName',
            'worksheetName',
            'columnMapping',
            'lastSyncedAtMs',
            'status',
          ],
        },
      ];
    }

    case 'import_history': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        source: clip(row.source, 40, 'csv') || 'csv',
        fileName: clip(row.file_name, 255, 'import.csv') || 'import.csv',
        totalRows: Math.max(0, toInt(row.total_rows, 0)),
        importedCount: Math.max(0, toInt(row.imported_count, 0)),
        skippedCount: Math.max(0, toInt(row.skipped_count, 0)),
        errorCount: Math.max(0, toInt(row.error_count, 0)),
        errors: parseJsonStringArray(row.errors, 200, 300),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['importedCount', 'skippedCount', 'errorCount', 'errors'],
        },
      ];
    }

    case 'sync_history': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        rowsSynced: Math.max(0, toInt(row.rows_synced, 0)),
        duplicateCount: Math.max(0, toInt(row.duplicate_count, 0)),
        errorCount: Math.max(0, toInt(row.error_count, 0)),
        status: clip(row.status, 40, 'success') || 'success',
        errorLog: clip(row.error_log, 4000, ''),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'spreadsheetRecordId', toOptInt(row.spreadsheet_record_id));
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['rowsSynced', 'duplicateCount', 'errorCount', 'status', 'errorLog'],
        },
      ];
    }

    case 'reports': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        reportType: clip(row.report_type, 80, 'summary') || 'summary',
        title: clip(row.title, 240, 'Report') || 'Report',
        filters: parseJsonObject(row.filters, 50),
        format: clip(row.format, 24, 'view') || 'view',
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['title', 'filters', 'format'],
        },
      ];
    }

    case 'activity_logs': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        userName: clip(row.user_name, 160, 'System') || 'System',
        action: clip(row.action, 160, 'Action') || 'Action',
        entityType: clip(row.entity_type, 80, 'system') || 'system',
        entityId: clip(row.entity_id, 120, ''),
        referenceText: clip(row.reference_text, 500, ''),
        verificationMethod: clip(row.verification_method, 80, '—'),
        result: clip(row.result, 60, 'Success') || 'Success',
        details: parseJsonObject(row.details, 50),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [],
        },
      ];
    }

    case 'notifications': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        type: clip(row.type, 64, 'general') || 'general',
        title: clip(row.title, 240, 'Notification') || 'Notification',
        message: clip(row.message, 2000, ''),
        isRead: toBool(row.is_read, false),
        metadata: parseJsonObject(row.metadata, 50),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['isRead', 'title', 'message', 'metadata'],
        },
      ];
    }

    case 'auth_lockouts': {
      const fields: Record<string, unknown> = {
        id,
        identifierKey: clip(row.identifier_key, 256, `key_${id}`) || `key_${id}`,
        failedAttempts: Math.max(0, toInt(row.failed_attempts, 0)),
        lastIp: clip(row.last_ip, 80, ''),
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'lastFailedAtMs', tsToMs(row.last_failed_at, false));
      setOpt(fields, 'lockedUntilMs', tsToMs(row.locked_until, false));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['identifierKey', 'failedAttempts', 'lastFailedAtMs', 'lockedUntilMs', 'lastIp', 'sourceUpdatedAtMs'],
        },
      ];
    }

    case 'security_events': {
      const fields: Record<string, unknown> = {
        id,
        email: clip(row.email, 254, '').toLowerCase(),
        eventType: clip(row.event_type, 80, 'event') || 'event',
        severity: oneOf(row.severity, ['info', 'warning', 'error', 'critical'], 'info'),
        ipAddress: clip(row.ip_address, 80, ''),
        userAgent: clip(row.user_agent, 500, ''),
        path: clip(row.path, 300, ''),
        method: clip(row.method, 16, ''),
        details: parseJsonObject(row.details, 50),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      const rawOrg = toOptInt(row.organization_id);
      if (rawOrg !== undefined && rawOrg >= 1) fields.organizationId = rawOrg;
      setOpt(fields, 'userId', toOptInt(row.user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [],
        },
      ];
    }

    case 'sms_settings': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        enabled: toBool(row.enabled, false),
        gatewayProvider: oneOf(
          row.gateway_provider,
          ['android_sim', 'msg91', 'fast2sms', 'twilio', 'custom_dlt_webhook'],
          'android_sim'
        ),
        senderId: clip(row.sender_id, 64, 'Personal SIM'),
        countryCode: clip(row.country_code, 10, '+91'),
        adminMobileNumber: clip(row.admin_mobile_number, 40, ''),
        parentNotificationsEnabled: toBool(row.parent_notifications_enabled, true),
        adminNotificationsEnabled: toBool(row.admin_notifications_enabled, false),
        androidGatewayConnectionMode: oneOf(
          row.android_gateway_connection_mode,
          ['agent_polling', 'http_push'],
          'agent_polling'
        ),
        androidGatewayEndpointUrl: clip(row.android_gateway_endpoint_url, 500, ''),
        androidGatewayTokenHash: clip(row.android_gateway_token_hash, 128, ''),
        androidGatewayDeviceName: clip(row.android_gateway_device_name, 120, ''),
        androidGatewayLastError: clip(row.android_gateway_last_error, 500, ''),
        dltEntityId: clip(row.dlt_entity_id, 120, ''),
        dltCheckInTemplateId: clip(row.dlt_check_in_template_id, 120, ''),
        dltCheckOutTemplateId: clip(row.dlt_check_out_template_id, 120, ''),
        checkInMessageTemplate: clip(row.check_in_message_template, 1000, ''),
        checkOutMessageTemplate: clip(row.check_out_message_template, 1000, ''),
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'androidGatewayLastSeenAtMs', tsToMs(row.android_gateway_last_seen_at, false));
      setOpt(fields, 'androidGatewayBattery', toOptInt(row.android_gateway_battery));
      setOpt(fields, 'updatedByUserId', toOptInt(row.updated_by_user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'enabled',
            'gatewayProvider',
            'senderId',
            'countryCode',
            'adminMobileNumber',
            'parentNotificationsEnabled',
            'adminNotificationsEnabled',
            'androidGatewayConnectionMode',
            'androidGatewayEndpointUrl',
            'androidGatewayTokenHash',
            'androidGatewayDeviceName',
            'androidGatewayLastSeenAtMs',
            'androidGatewayLastError',
            'androidGatewayBattery',
            'dltEntityId',
            'dltCheckInTemplateId',
            'dltCheckOutTemplateId',
            'checkInMessageTemplate',
            'checkOutMessageTemplate',
            'updatedByUserId',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'sms_notifications': {
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        attendanceDate: clip(row.attendance_date, 10, ''),
        eventType: oneOf(row.event_type, ['check_in', 'check_out', 'test'], 'check_in'),
        recipientType: oneOf(row.recipient_type, ['parent', 'admin'], 'parent'),
        idempotencyKey: clip(row.idempotency_key, 200, `sms_${id}`) || `sms_${id}`,
        recipientPhone: clip(row.recipient_phone, 40, ''),
        senderIdentity: clip(row.sender_identity, 64, ''),
        messageBody: clip(row.message_body, 2000, ''),
        gatewayProvider: clip(row.gateway_provider, 40, 'android_sim'),
        dltTemplateId: clip(row.dlt_template_id, 120, ''),
        status: oneOf(row.status, ['pending', 'sending', 'sent', 'delivered', 'failed'], 'pending'),
        providerMessageId: clip(row.provider_message_id, 200, ''),
        providerResponse: clip(row.provider_response, 4000, ''),
        errorMessage: clip(row.error_message, 1000, ''),
        attemptCount: Math.max(0, toInt(row.attempt_count, 1)),
        eventTimestampMs: tsToMs(row.event_timestamp, true) ?? nowMs,
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'studentId', toOptInt(row.student_id));
      setOpt(fields, 'attendanceRecordId', toOptInt(row.attendance_record_id));
      setOpt(fields, 'claimedAtMs', tsToMs(row.claimed_at, false));
      setOpt(fields, 'sentAtMs', tsToMs(row.sent_at, false));
      setOpt(fields, 'deliveredAtMs', tsToMs(row.delivered_at, false));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'status',
            'providerMessageId',
            'providerResponse',
            'errorMessage',
            'attemptCount',
            'claimedAtMs',
            'sentAtMs',
            'deliveredAtMs',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'branding_settings': {
      // Sync tightly compressed PNG/JPEG/WEBP logo and favicon data URIs (well under Firestore's 1 MB limit)
      // so custom school branding persists permanently across container redeploys even without Firebase Storage.
      const primaryColorRaw = clip(row.primary_color, 7, '#5B8DEF').toUpperCase();
      const secondaryColorRaw = clip(row.secondary_color, 7, '#55BFA5').toUpperCase();
      const safeDataUri = (raw: unknown, maxLen: number): string => {
        if (typeof raw !== 'string') return '';
        const trimmed = raw.trim();
        if (!trimmed || trimmed.length > maxLen) return '';
        if (
          trimmed.startsWith('data:image/png;base64,') ||
          trimmed.startsWith('data:image/jpeg;base64,') ||
          trimmed.startsWith('data:image/webp;base64,')
        ) {
          return trimmed;
        }
        return '';
      };
      const fields: Record<string, unknown> = {
        id,
        organizationId: orgId,
        websiteName: clip(row.website_name, 100, 'Institute Portal') || 'Institute Portal',
        instituteName: clip(row.institute_name, 140, 'Institute Portal') || 'Institute Portal',
        shortName: clip(row.short_name, 30, 'Portal') || 'Portal',
        browserTabTitle: clip(row.browser_tab_title, 120, 'Institute Portal') || 'Institute Portal',
        logoData: safeDataUri(row.logo_data, 420000),
        logoMimeType: clip(row.logo_mime_type, 60, ''),
        logoStoragePath: clip(row.logo_storage_path, 512, ''),
        faviconData: safeDataUri(row.favicon_data, 100000),
        faviconMimeType: clip(row.favicon_mime_type, 60, ''),
        faviconStoragePath: clip(row.favicon_storage_path, 512, ''),
        primaryColor: /^#[0-9A-F]{6}$/.test(primaryColorRaw) ? primaryColorRaw : '#5B8DEF',
        secondaryColor: /^#[0-9A-F]{6}$/.test(secondaryColorRaw) ? secondaryColorRaw : '#55BFA5',
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'updatedByUserId', toOptInt(row.updated_by_user_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: [
            'websiteName',
            'instituteName',
            'shortName',
            'browserTabTitle',
            'logoData',
            'logoMimeType',
            'logoStoragePath',
            'faviconData',
            'faviconMimeType',
            'faviconStoragePath',
            'primaryColor',
            'secondaryColor',
            'updatedByUserId',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'message_conversations': {
      return [
        {
          docPath,
          fields: {
            id,
            organizationId: orgId,
            staffUserId: Math.max(1, toInt(row.staff_user_id, 1)),
            staffRole: oneOf(row.staff_role, ['admin', 'teacher'], 'teacher'),
            studentId: Math.max(1, toInt(row.student_id, 1)),
            lastMessagePreview: clip(row.last_message_preview, 200, ''),
            lastMessageAtMs: tsToMs(row.last_message_at, true) ?? nowMs,
            lastSenderRole: oneOf(row.last_sender_role, ['', 'admin', 'teacher', 'student'], ''),
            unreadForStaff: Math.max(0, toInt(row.unread_for_staff, 0)),
            unreadForStudent: Math.max(0, toInt(row.unread_for_student, 0)),
            sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
            sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
          },
          mutableKeys: [
            'lastMessagePreview',
            'lastMessageAtMs',
            'lastSenderRole',
            'unreadForStaff',
            'unreadForStudent',
            'sourceUpdatedAtMs',
          ],
        },
      ];
    }

    case 'bulk_message_groups': {
      const fields: Record<string, unknown> = {
        id,
        groupUid: safeUid(row.group_uid, id),
        organizationId: orgId,
        senderUserId: Math.max(1, toInt(row.sender_user_id, 1)),
        senderRole: oneOf(row.sender_role, ['admin', 'teacher'], 'teacher'),
        scopeType: oneOf(row.scope_type, ['class', 'all_students'], 'class'),
        targetLabel: clip(row.target_label, 180, ''),
        content: clip(row.content, 2000, ''),
        totalRecipients: Math.max(0, toInt(row.total_recipients, 0)),
        sentCount: Math.max(0, toInt(row.sent_count, 0)),
        failedCount: Math.max(0, toInt(row.failed_count, 0)),
        status: oneOf(row.status, ['pending', 'sending', 'completed', 'partial', 'failed'], 'pending'),
        idempotencyKey: clip(row.idempotency_key, 128, `blk_${id}`) || `blk_${id}`,
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
        sourceUpdatedAtMs: tsToMs(row.updated_at, true) ?? nowMs,
      };
      setOpt(fields, 'classId', toOptInt(row.class_id));
      setOpt(fields, 'divisionId', toOptInt(row.division_id));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['sentCount', 'failedCount', 'status', 'sourceUpdatedAtMs'],
        },
      ];
    }

    case 'internal_messages': {
      const fields: Record<string, unknown> = {
        id,
        messageUid: safeUid(row.message_uid, id),
        organizationId: orgId,
        conversationId: Math.max(1, toInt(row.conversation_id, 1)),
        senderUserId: Math.max(1, toInt(row.sender_user_id, 1)),
        senderRole: oneOf(row.sender_role, ['admin', 'teacher', 'student'], 'teacher'),
        recipientStudentId: Math.max(1, toInt(row.recipient_student_id, 1)),
        content: clip(row.content, 2000, ''),
        deliveryStatus: oneOf(row.delivery_status, ['sent', 'delivered', 'read', 'failed'], 'delivered'),
        sourceCreatedAtMs: tsToMs(row.created_at, true) ?? nowMs,
      };
      setOpt(fields, 'bulkGroupId', toOptInt(row.bulk_group_id));
      const clientReq = clip(row.client_request_id, 128, '');
      if (clientReq) fields.clientRequestId = clientReq;
      setOpt(fields, 'readAtMs', tsToMs(row.read_at, false));
      return [
        {
          docPath,
          fields,
          mutableKeys: ['deliveryStatus', 'readAtMs'],
        },
      ];
    }
  }
}

export function mapFirestoreDocToSqliteRow(
  table: TrackedTable,
  data: Record<string, unknown>,
  credentialData?: Record<string, unknown> | null,
  existingImageData = ''
): Record<string, unknown> {
  const nowSec = Math.floor(Date.now() / 1000);
  const boolInt = (v: unknown, fb = false) => (toBool(v, fb) ? 1 : 0);
  const jsonStr = (v: unknown, fb: string) => {
    try {
      return JSON.stringify(v ?? JSON.parse(fb));
    } catch {
      return fb;
    }
  };

  switch (table) {
    case 'organizations':
      return {
        id: toInt(data.id, 1),
        name: clip(data.name, 140, 'Institute Portal'),
        academic_year: clip(data.academicYear, 40, '2026-2027'),
        settings: jsonStr(data.settings, '{}'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'user_profiles':
      return {
        id: toInt(data.id, 1),
        uid: clip(data.uid, 128),
        email: clip(data.email, 254).toLowerCase(),
        full_name: clip(data.fullName, 160, 'User'),
        role: oneOf(data.role, ['admin', 'teacher', 'student'], 'student'),
        is_super_admin: boolInt(data.isSuperAdmin, false),
        password_hash: credentialData?.passwordHash ? clip(credentialData.passwordHash, 256) : null,
        password_salt: credentialData?.passwordSalt ? clip(credentialData.passwordSalt, 128) : null,
        login_code_hash: credentialData?.loginCodeHash ? clip(credentialData.loginCodeHash, 256) : null,
        login_code_salt: credentialData?.loginCodeSalt ? clip(credentialData.loginCodeSalt, 128) : null,
        login_code_lookup_hash: credentialData?.loginCodeLookupHash
          ? clip(credentialData.loginCodeLookupHash, 128)
          : null,
        created_by_user_id: toOptInt(data.createdByUserId) ?? null,
        passkey_credentials: jsonStr(credentialData?.passkeyCredentials, '[]'),
        reset_token_hash: credentialData?.resetTokenHash ? clip(credentialData.resetTokenHash, 256) : null,
        reset_token_expires_at: msToSqliteSec(credentialData?.resetTokenExpiresAtMs, false),
        token_version: Math.max(1, toInt(data.tokenVersion, 1)),
        is_active: boolInt(data.isActive, true),
        is_demo: boolInt(data.isDemo, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'organization_members':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toInt(data.userId, 1),
        role: oneOf(data.role, ['admin', 'teacher', 'student'], 'student'),
        status: oneOf(data.status, ['active', 'inactive', 'suspended'], 'active'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'classes':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        name: clip(data.name, 120),
        academic_year: clip(data.academicYear, 40, '2026-2027'),
        capacity: toInt(data.capacity, 60),
        description: clip(data.description, 500),
        is_demo: boolInt(data.isDemo, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'divisions':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        class_id: toInt(data.classId, 1),
        name: clip(data.name, 60),
        capacity: toInt(data.capacity, 40),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'subjects':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        name: clip(data.name, 120),
        code: clip(data.code, 40),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'teachers':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toOptInt(data.userId) ?? null,
        teacher_code: clip(data.teacherCode, 60),
        full_name: clip(data.fullName, 160),
        email: clip(data.email, 254).toLowerCase(),
        phone: clip(data.phone, 40),
        subjects_list: jsonStr(data.subjectsList, '[]'),
        can_mark_attendance: boolInt(data.canMarkAttendance, true),
        can_scan_qr: boolInt(data.canScanQr, true),
        can_manual_verify: boolInt(data.canManualVerify, true),
        is_active: boolInt(data.isActive, true),
        is_demo: boolInt(data.isDemo, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'teacher_assignments':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        teacher_id: toInt(data.teacherId, 1),
        class_id: toInt(data.classId, 1),
        division_id: toOptInt(data.divisionId) ?? null,
        subject_id: toOptInt(data.subjectId) ?? null,
        subject_name: clip(data.subjectName, 120),
        is_class_teacher: boolInt(data.isClassTeacher, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'class_schedules':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        class_id: toInt(data.classId, 1),
        division_id: toInt(data.divisionId, 1),
        subject_id: toOptInt(data.subjectId) ?? null,
        subject_name: clip(data.subjectName, 120),
        teacher_id: toInt(data.teacherId, 1),
        weekday: toInt(data.weekday, 1),
        start_time: clip(data.startTime, 10),
        end_time: clip(data.endTime, 10),
        room_number: clip(data.roomNumber, 40),
        is_demo: boolInt(data.isDemo, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'students':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        student_code: clip(data.studentCode, 60),
        user_id: toOptInt(data.userId) ?? null,
        full_name: clip(data.fullName, 180),
        roll_number: clip(data.rollNumber, 40),
        class_id: toInt(data.classId, 1),
        division_id: toInt(data.divisionId, 1),
        email: clip(data.email, 254).toLowerCase(),
        phone: clip(data.phone, 40),
        father_name: clip(data.fatherName, 160),
        mother_name: clip(data.motherName, 160),
        guardian_name: clip(data.guardianName, 160),
        guardian_contact: clip(data.guardianContact, 40),
        alternate_mobile: clip(data.alternateMobile, 40),
        whatsapp_number: clip(data.whatsappNumber, 40),
        emergency_contact: clip(data.emergencyContact, 40),
        gender: clip(data.gender, 40),
        blood_group: clip(data.bloodGroup, 16),
        admission_date: clip(data.admissionDate, 20),
        address: clip(data.address, 500),
        city: clip(data.city, 100),
        state: clip(data.state, 100),
        pin_code: clip(data.pinCode, 20),
        date_of_birth: clip(data.dateOfBirth, 20),
        admission_number: clip(data.admissionNumber, 60),
        notes: clip(data.notes, 1000),
        photo_consent: boolInt(data.photoConsent, false),
        photo_consent_at: msToSqliteSec(data.photoConsentAtMs, false),
        is_sample_record: boolInt(data.isSampleRecord, false),
        contact_verified: boolInt(data.contactVerified, true),
        is_demo: boolInt(data.isDemo, false),
        is_active: boolInt(data.isActive, true),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'student_photos':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        student_id: toInt(data.studentId, 1),
        mime_type: clip(data.mimeType, 60, 'image/jpeg'),
        image_data: existingImageData,
        storage_path: clip(data.storagePath, 512),
        storage_status: oneOf(data.storageStatus, ['uploaded', 'pending_bucket', 'pending_auth'], 'pending_auth'),
        size_bytes: toInt(data.sizeBytes, 0),
        content_hash: clip(data.contentHash, 128),
        consent_given: boolInt(data.consentGiven, true),
        consent_by: clip(data.consentBy, 160),
        retention_days: toInt(data.retentionDays, 365),
        captured_by_user_id: toOptInt(data.capturedByUserId) ?? null,
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'student_qr_passes':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        student_id: toInt(data.studentId, 1),
        token_hash: clip(data.tokenHash, 128),
        token_value: clip(data.tokenValue, 128),
        status: oneOf(data.status, ['active', 'revoked'], 'active'),
        issued_at: msToSqliteSec(data.issuedAtMs, true) ?? nowSec,
        revoked_at: msToSqliteSec(data.revokedAtMs, false),
        last_scanned_at: msToSqliteSec(data.lastScannedAtMs, false),
      };

    case 'attendance_sessions':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        class_id: toInt(data.classId, 1),
        division_id: toInt(data.divisionId, 1),
        attendance_date: safeIsoDate(data.attendanceDate),
        qr_session_token: clip(data.qrSessionToken, 200),
        created_by_user_id: toOptInt(data.createdByUserId) ?? null,
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'attendance_records':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        session_id: toInt(data.sessionId, 1),
        student_id: toInt(data.studentId, 1),
        class_id: toInt(data.classId, 1),
        division_id: toInt(data.divisionId, 1),
        attendance_date: safeIsoDate(data.attendanceDate),
        status: oneOf(data.status, ['present', 'absent', 'not_checked_in'], 'not_checked_in'),
        check_in_time: msToSqliteSec(data.checkInTimeMs, false),
        check_out_time: msToSqliteSec(data.checkOutTimeMs, false),
        check_out_method: clip(data.checkOutMethod, 64),
        check_out_by_user_id: toOptInt(data.checkOutByUserId) ?? null,
        verification_method: clip(data.verificationMethod, 64, 'manual_register'),
        verification_status: clip(data.verificationStatus, 32, 'none'),
        marked_by_user_id: toOptInt(data.markedByUserId) ?? null,
        teacher_id: toOptInt(data.teacherId) ?? null,
        notes: clip(data.notes, 1000),
        is_demo: boolInt(data.isDemo, false),
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'photo_verification_records':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        student_id: toInt(data.studentId, 1),
        attendance_date: safeIsoDate(data.attendanceDate),
        qr_pass_id: toOptInt(data.qrPassId) ?? null,
        live_photo_data: existingImageData,
        storage_path: clip(data.storagePath, 512),
        storage_status: oneOf(data.storageStatus, ['uploaded', 'pending_bucket', 'pending_auth'], 'pending_auth'),
        size_bytes: toInt(data.sizeBytes, 0),
        content_hash: clip(data.contentHash, 128),
        verification_result: oneOf(data.verificationResult, ['confirmed', 'rejected'], 'confirmed'),
        rejection_reason: clip(data.rejectionReason, 500),
        verified_by_user_id: toOptInt(data.verifiedByUserId) ?? null,
        teacher_id: toOptInt(data.teacherId) ?? null,
        verified_at: msToSqliteSec(data.verifiedAtMs, true) ?? nowSec,
      };

    case 'manual_id_verifications':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        student_id: toInt(data.studentId, 1),
        attendance_date: safeIsoDate(data.attendanceDate),
        id_document_type: clip(data.idDocumentType, 80),
        reason: clip(data.reason, 500),
        verified_by_user_id: toOptInt(data.verifiedByUserId) ?? null,
        teacher_id: toOptInt(data.teacherId) ?? null,
        verified_at: msToSqliteSec(data.verifiedAtMs, true) ?? nowSec,
      };

    case 'google_connections':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toInt(data.userId, 1),
        google_email: clip(data.googleEmail, 254).toLowerCase(),
        status: oneOf(data.status, ['connected', 'disconnected'], 'connected'),
        connected_at: msToSqliteSec(data.connectedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'connected_spreadsheets':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        connection_id: toOptInt(data.connectionId) ?? null,
        spreadsheet_id: clip(data.spreadsheetId, 128),
        spreadsheet_name: clip(data.spreadsheetName, 250),
        worksheet_name: clip(data.worksheetName, 160),
        column_mapping: jsonStr(data.columnMapping, '{}'),
        last_synced_at: msToSqliteSec(data.lastSyncedAtMs, false),
        status: clip(data.status, 32, 'active'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'import_history':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toOptInt(data.userId) ?? null,
        source: clip(data.source, 40),
        file_name: clip(data.fileName, 255),
        total_rows: toInt(data.totalRows, 0),
        imported_count: toInt(data.importedCount, 0),
        skipped_count: toInt(data.skippedCount, 0),
        error_count: toInt(data.errorCount, 0),
        errors: jsonStr(data.errors, '[]'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'sync_history':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        spreadsheet_record_id: toOptInt(data.spreadsheetRecordId) ?? null,
        user_id: toOptInt(data.userId) ?? null,
        rows_synced: toInt(data.rowsSynced, 0),
        duplicate_count: toInt(data.duplicateCount, 0),
        error_count: toInt(data.errorCount, 0),
        status: clip(data.status, 40, 'success'),
        error_log: clip(data.errorLog, 4000),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'reports':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toOptInt(data.userId) ?? null,
        report_type: clip(data.reportType, 80),
        title: clip(data.title, 240),
        filters: jsonStr(data.filters, '{}'),
        format: clip(data.format, 24, 'view'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'activity_logs':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toOptInt(data.userId) ?? null,
        user_name: clip(data.userName, 160, 'System'),
        action: clip(data.action, 160),
        entity_type: clip(data.entityType, 80),
        entity_id: clip(data.entityId, 120),
        reference_text: clip(data.referenceText, 500),
        verification_method: clip(data.verificationMethod, 80, '—'),
        result: clip(data.result, 60, 'Success'),
        details: jsonStr(data.details, '{}'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'notifications':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        user_id: toOptInt(data.userId) ?? null,
        type: clip(data.type, 64, 'general'),
        title: clip(data.title, 240),
        message: clip(data.message, 2000),
        is_read: boolInt(data.isRead, false),
        metadata: jsonStr(data.metadata, '{}'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'auth_lockouts':
      return {
        id: toInt(data.id, 1),
        identifier_key: clip(data.identifierKey, 256),
        failed_attempts: toInt(data.failedAttempts, 0),
        last_failed_at: msToSqliteSec(data.lastFailedAtMs, false),
        locked_until: msToSqliteSec(data.lockedUntilMs, false),
        last_ip: clip(data.lastIp, 80),
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'security_events':
      return {
        id: toInt(data.id, 1),
        organization_id: toOptInt(data.organizationId) ?? null,
        user_id: toOptInt(data.userId) ?? null,
        email: clip(data.email, 254).toLowerCase(),
        event_type: clip(data.eventType, 80),
        severity: oneOf(data.severity, ['info', 'warning', 'error', 'critical'], 'info'),
        ip_address: clip(data.ipAddress, 80),
        user_agent: clip(data.userAgent, 500),
        path: clip(data.path, 300),
        method: clip(data.method, 16),
        details: jsonStr(data.details, '{}'),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };

    case 'sms_settings':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        enabled: boolInt(data.enabled, false),
        gateway_provider: oneOf(
          data.gatewayProvider,
          ['android_sim', 'msg91', 'fast2sms', 'twilio', 'custom_dlt_webhook'],
          'android_sim'
        ),
        sender_id: clip(data.senderId, 64, 'Personal SIM'),
        country_code: clip(data.countryCode, 10, '+91'),
        admin_mobile_number: clip(data.adminMobileNumber, 40),
        parent_notifications_enabled: boolInt(data.parentNotificationsEnabled, true),
        admin_notifications_enabled: boolInt(data.adminNotificationsEnabled, false),
        android_gateway_connection_mode: oneOf(
          data.androidGatewayConnectionMode,
          ['agent_polling', 'http_push'],
          'agent_polling'
        ),
        android_gateway_endpoint_url: clip(data.androidGatewayEndpointUrl, 500),
        android_gateway_token_hash: clip(data.androidGatewayTokenHash, 128),
        android_gateway_device_name: clip(data.androidGatewayDeviceName, 120),
        android_gateway_last_seen_at: msToSqliteSec(data.androidGatewayLastSeenAtMs, false),
        android_gateway_last_error: clip(data.androidGatewayLastError, 500),
        android_gateway_battery: toOptInt(data.androidGatewayBattery) ?? null,
        dlt_entity_id: clip(data.dltEntityId, 120),
        dlt_check_in_template_id: clip(data.dltCheckInTemplateId, 120),
        dlt_check_out_template_id: clip(data.dltCheckOutTemplateId, 120),
        check_in_message_template: (() => {
          const val = clip(data.checkInMessageTemplate, 1000).trim();
          return !val ||
            ['check_in', 'check_out', 'checkin', 'checkout', 'check-in', 'check-out', 'test'].includes(
              val.toLowerCase()
            )
            ? 'Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration'
            : val;
        })(),
        check_out_message_template: (() => {
          const val = clip(data.checkOutMessageTemplate, 1000).trim();
          return !val ||
            ['check_in', 'check_out', 'checkin', 'checkout', 'check-in', 'check-out', 'test'].includes(
              val.toLowerCase()
            )
            ? 'Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration'
            : val;
        })(),
        updated_by_user_id: toOptInt(data.updatedByUserId) ?? null,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'sms_notifications':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        student_id: toOptInt(data.studentId) ?? null,
        attendance_record_id: toOptInt(data.attendanceRecordId) ?? null,
        attendance_date: clip(data.attendanceDate, 10),
        event_type: oneOf(data.eventType, ['check_in', 'check_out', 'test'], 'check_in'),
        recipient_type: oneOf(data.recipientType, ['parent', 'admin'], 'parent'),
        idempotency_key: clip(data.idempotencyKey, 200),
        recipient_phone: clip(data.recipientPhone, 40),
        sender_identity: clip(data.senderIdentity, 64),
        message_body: clip(data.messageBody, 2000),
        gateway_provider: clip(data.gatewayProvider, 40, 'android_sim'),
        dlt_template_id: clip(data.dltTemplateId, 120),
        status: oneOf(data.status, ['pending', 'sending', 'sent', 'delivered', 'failed'], 'pending'),
        provider_message_id: clip(data.providerMessageId, 200),
        provider_response: clip(data.providerResponse, 4000),
        error_message: clip(data.errorMessage, 1000),
        attempt_count: toInt(data.attemptCount, 1),
        claimed_at: msToSqliteSec(data.claimedAtMs, false),
        event_timestamp: msToSqliteSec(data.eventTimestampMs, true) ?? nowSec,
        sent_at: msToSqliteSec(data.sentAtMs, false),
        delivered_at: msToSqliteSec(data.deliveredAtMs, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'branding_settings': {
      const readSafeImageUri = (raw: unknown, maxLen: number): string => {
        if (typeof raw !== 'string') return '';
        const trimmed = raw.trim();
        if (!trimmed || trimmed.length > maxLen) return '';
        if (
          trimmed.startsWith('data:image/png;base64,') ||
          trimmed.startsWith('data:image/jpeg;base64,') ||
          trimmed.startsWith('data:image/webp;base64,')
        ) {
          return trimmed;
        }
        return '';
      };
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        website_name: clip(data.websiteName, 100, 'Institute Portal'),
        institute_name: clip(data.instituteName, 140, 'Institute Portal'),
        short_name: clip(data.shortName, 30, 'Portal'),
        browser_tab_title: clip(data.browserTabTitle, 120, 'Institute Portal'),
        logo_data: readSafeImageUri(data.logoData, 420000),
        logo_mime_type: clip(data.logoMimeType, 60, ''),
        logo_storage_path: clip(data.logoStoragePath, 512, ''),
        logo_local_file: '',
        favicon_data: readSafeImageUri(data.faviconData, 100000),
        favicon_mime_type: clip(data.faviconMimeType, 60, ''),
        favicon_storage_path: clip(data.faviconStoragePath, 512, ''),
        favicon_local_file: '',
        primary_color: clip(data.primaryColor, 7, '#5B8DEF'),
        secondary_color: clip(data.secondaryColor, 7, '#55BFA5'),
        updated_by_user_id: toOptInt(data.updatedByUserId) ?? null,
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };
    }

    case 'message_conversations':
      return {
        id: toInt(data.id, 1),
        organization_id: toInt(data.organizationId, 1),
        staff_user_id: toInt(data.staffUserId, 1),
        staff_role: oneOf(data.staffRole, ['admin', 'teacher'], 'teacher'),
        student_id: toInt(data.studentId, 1),
        last_message_preview: clip(data.lastMessagePreview, 200, ''),
        last_message_at: msToSqliteSec(data.lastMessageAtMs, true) ?? nowSec,
        last_sender_role: oneOf(data.lastSenderRole, ['', 'admin', 'teacher', 'student'], ''),
        unread_for_staff: Math.max(0, toInt(data.unreadForStaff, 0)),
        unread_for_student: Math.max(0, toInt(data.unreadForStudent, 0)),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'bulk_message_groups':
      return {
        id: toInt(data.id, 1),
        group_uid: clip(data.groupUid, 128, `blk_${toInt(data.id, 1)}`),
        organization_id: toInt(data.organizationId, 1),
        sender_user_id: toInt(data.senderUserId, 1),
        sender_role: oneOf(data.senderRole, ['admin', 'teacher'], 'teacher'),
        scope_type: oneOf(data.scopeType, ['class', 'all_students'], 'class'),
        class_id: toOptInt(data.classId) ?? null,
        division_id: toOptInt(data.divisionId) ?? null,
        target_label: clip(data.targetLabel, 180, ''),
        content: clip(data.content, 2000, ''),
        total_recipients: Math.max(0, toInt(data.totalRecipients, 0)),
        sent_count: Math.max(0, toInt(data.sentCount, 0)),
        failed_count: Math.max(0, toInt(data.failedCount, 0)),
        status: oneOf(data.status, ['pending', 'sending', 'completed', 'partial', 'failed'], 'pending'),
        idempotency_key: clip(data.idempotencyKey, 128, `blk_${toInt(data.id, 1)}`),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
        updated_at: msToSqliteSec(data.sourceUpdatedAtMs, true) ?? nowSec,
      };

    case 'internal_messages':
      return {
        id: toInt(data.id, 1),
        message_uid: clip(data.messageUid, 128, `msg_${toInt(data.id, 1)}`),
        organization_id: toInt(data.organizationId, 1),
        conversation_id: toInt(data.conversationId, 1),
        sender_user_id: toInt(data.senderUserId, 1),
        sender_role: oneOf(data.senderRole, ['admin', 'teacher', 'student'], 'teacher'),
        recipient_student_id: toInt(data.recipientStudentId, 1),
        content: clip(data.content, 2000, ''),
        delivery_status: oneOf(data.deliveryStatus, ['sent', 'delivered', 'read', 'failed'], 'delivered'),
        bulk_group_id: toOptInt(data.bulkGroupId) ?? null,
        client_request_id: data.clientRequestId ? clip(data.clientRequestId, 128) : null,
        read_at: msToSqliteSec(data.readAtMs, false),
        created_at: msToSqliteSec(data.sourceCreatedAtMs, true) ?? nowSec,
      };
  }
}

export const MEMBER_DIRECTORY_MUTABLE_KEYS = [
  'userId',
  'email',
  'organizationId',
  'role',
  'status',
  'teacherId',
  'studentId',
  'assignedClassIds',
  'assignedDivisionIds',
] as const;

export const ADMIN_GRANT_MUTABLE_KEYS = [
  'email',
  'organizationId',
  'userId',
  'grantedBy',
] as const;

export const SYSTEM_META_MUTABLE_KEYS = [
  'migratedAtMs',
  'migratedByUid',
  'migratedByEmail',
  'totalMigrated',
  'schemaVersion',
] as const;

export const PUBLIC_REGISTRATION_LOCK_MUTABLE_KEYS = [
  'lockedAtMs',
  'schemaVersion',
] as const;
