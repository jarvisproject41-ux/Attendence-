import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.ts';

declare global {
  var _sqliteConnection: Database.Database | undefined;
  var _sqliteDrizzleDb: BetterSQLite3Database<typeof schema> | undefined;
  var _sqliteInitialized: boolean | undefined;
}

const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'datapilot.db');

export function getSqliteDbPath(): string {
  return process.env.SQLITE_DB_PATH
    ? path.resolve(process.env.SQLITE_DB_PATH)
    : DEFAULT_DB_PATH;
}

function initializeSchema(sqlite: Database.Database) {
  if (global._sqliteInitialized) return;

  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      academic_year TEXT NOT NULL DEFAULT '2026-2027',
      settings TEXT NOT NULL DEFAULT '{"allowStudentHistory":true,"requirePhotoConsent":true,"photoRetentionDays":365,"allowManualCheckInByTeacher":true,"qrPassExpiryDays":365,"defaultCheckInCutoff":"09:30"}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS user_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'student',
      is_super_admin INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT,
      password_salt TEXT,
      login_code_hash TEXT,
      login_code_salt TEXT,
      login_code_lookup_hash TEXT,
      created_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      passkey_credentials TEXT NOT NULL DEFAULT '[]',
      reset_token_hash TEXT,
      reset_token_expires_at INTEGER,
      token_version INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS organization_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'student',
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS org_member_unique_idx
      ON organization_members (organization_id, user_id);

    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      academic_year TEXT NOT NULL DEFAULT '2026-2027',
      capacity INTEGER NOT NULL DEFAULT 60,
      description TEXT DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS classes_org_idx ON classes (organization_id);

    CREATE TABLE IF NOT EXISTS divisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      capacity INTEGER NOT NULL DEFAULT 40,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS division_class_name_idx
      ON divisions (class_id, name);

    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS subjects_org_name_idx
      ON subjects (organization_id, name);

    CREATE TABLE IF NOT EXISTS teachers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      teacher_code TEXT NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT DEFAULT '',
      subjects_list TEXT NOT NULL DEFAULT '[]',
      can_mark_attendance INTEGER NOT NULL DEFAULT 1,
      can_scan_qr INTEGER NOT NULL DEFAULT 1,
      can_manual_verify INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS teachers_org_code_idx
      ON teachers (organization_id, teacher_code);
    CREATE INDEX IF NOT EXISTS teachers_email_idx ON teachers (email);

    CREATE TABLE IF NOT EXISTS teacher_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      division_id INTEGER REFERENCES divisions(id) ON DELETE CASCADE,
      subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
      subject_name TEXT DEFAULT '',
      is_class_teacher INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS teacher_assignments_teacher_idx
      ON teacher_assignments (teacher_id);
    CREATE INDEX IF NOT EXISTS teacher_assignments_class_idx
      ON teacher_assignments (class_id, division_id);

    CREATE TABLE IF NOT EXISTS class_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      division_id INTEGER NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
      subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
      subject_name TEXT NOT NULL,
      teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
      weekday INTEGER NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      room_number TEXT DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS schedules_class_day_idx
      ON class_schedules (class_id, division_id, weekday);
    CREATE INDEX IF NOT EXISTS schedules_teacher_day_idx
      ON class_schedules (teacher_id, weekday);

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      student_code TEXT NOT NULL,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      roll_number TEXT NOT NULL,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      division_id INTEGER NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      father_name TEXT DEFAULT '',
      mother_name TEXT DEFAULT '',
      guardian_name TEXT DEFAULT '',
      guardian_contact TEXT DEFAULT '',
      alternate_mobile TEXT DEFAULT '',
      whatsapp_number TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      gender TEXT DEFAULT '',
      blood_group TEXT DEFAULT '',
      admission_date TEXT DEFAULT '',
      address TEXT DEFAULT '',
      city TEXT DEFAULT '',
      state TEXT DEFAULT '',
      pin_code TEXT DEFAULT '',
      date_of_birth TEXT DEFAULT '',
      admission_number TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      photo_consent INTEGER NOT NULL DEFAULT 0,
      photo_consent_at INTEGER,
      is_sample_record INTEGER NOT NULL DEFAULT 0,
      contact_verified INTEGER NOT NULL DEFAULT 1,
      is_demo INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS students_org_code_idx
      ON students (organization_id, student_code);
    CREATE UNIQUE INDEX IF NOT EXISTS students_class_div_roll_idx
      ON students (class_id, division_id, roll_number);
    CREATE INDEX IF NOT EXISTS students_org_class_idx
      ON students (organization_id, class_id);
    CREATE INDEX IF NOT EXISTS students_admission_idx
      ON students (organization_id, admission_number);

    CREATE TABLE IF NOT EXISTS student_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL UNIQUE REFERENCES students(id) ON DELETE CASCADE,
      mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
      image_data TEXT NOT NULL,
      consent_given INTEGER NOT NULL DEFAULT 1,
      consent_by TEXT DEFAULT '',
      retention_days INTEGER NOT NULL DEFAULT 365,
      captured_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS student_photos_student_idx
      ON student_photos (student_id);

    CREATE TABLE IF NOT EXISTS student_qr_passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      token_value TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      issued_at INTEGER NOT NULL DEFAULT (unixepoch()),
      revoked_at INTEGER,
      last_scanned_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS qr_passes_student_idx
      ON student_qr_passes (student_id, status);

    CREATE TABLE IF NOT EXISTS attendance_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      division_id INTEGER NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      qr_session_token TEXT NOT NULL,
      created_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS attendance_session_unique_idx
      ON attendance_sessions (class_id, division_id, attendance_date);

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      session_id INTEGER NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      division_id INTEGER NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_checked_in',
      check_in_time INTEGER,
      check_out_time INTEGER,
      check_out_method TEXT DEFAULT '',
      check_out_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      verification_method TEXT DEFAULT 'manual_register',
      verification_status TEXT DEFAULT 'none',
      marked_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
      notes TEXT DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS attendance_student_date_idx
      ON attendance_records (student_id, attendance_date);
    CREATE INDEX IF NOT EXISTS attendance_class_date_idx
      ON attendance_records (class_id, division_id, attendance_date);

    CREATE TABLE IF NOT EXISTS photo_verification_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      qr_pass_id INTEGER REFERENCES student_qr_passes(id) ON DELETE SET NULL,
      live_photo_data TEXT NOT NULL,
      verification_result TEXT NOT NULL,
      rejection_reason TEXT DEFAULT '',
      verified_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
      verified_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS photo_verif_student_date_idx
      ON photo_verification_records (student_id, attendance_date);

    CREATE TABLE IF NOT EXISTS manual_id_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      id_document_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      verified_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
      verified_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS manual_id_verif_student_idx
      ON manual_id_verifications (student_id, attendance_date);

    CREATE TABLE IF NOT EXISTS google_connections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
      google_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'connected',
      connected_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS connected_spreadsheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      connection_id INTEGER REFERENCES google_connections(id) ON DELETE SET NULL,
      spreadsheet_id TEXT NOT NULL,
      spreadsheet_name TEXT NOT NULL,
      worksheet_name TEXT NOT NULL,
      column_mapping TEXT NOT NULL DEFAULT '{}',
      last_synced_at INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS import_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      file_name TEXT NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      imported_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      errors TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS sync_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      spreadsheet_record_id INTEGER REFERENCES connected_spreadsheets(id) ON DELETE SET NULL,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      rows_synced INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      error_log TEXT DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      report_type TEXT NOT NULL,
      title TEXT NOT NULL,
      filters TEXT NOT NULL DEFAULT '{}',
      format TEXT NOT NULL DEFAULT 'view',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      user_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      reference_text TEXT DEFAULT '',
      verification_method TEXT DEFAULT '—',
      result TEXT NOT NULL DEFAULT 'Success',
      details TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS activity_logs_org_created_idx
      ON activity_logs (organization_id, created_at);

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS notifications_org_user_idx
      ON notifications (organization_id, user_id);

    CREATE TABLE IF NOT EXISTS auth_lockouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identifier_key TEXT NOT NULL UNIQUE,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      last_failed_at INTEGER,
      locked_until INTEGER,
      last_ip TEXT DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      email TEXT DEFAULT '',
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      path TEXT DEFAULT '',
      method TEXT DEFAULT '',
      details TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS security_events_org_created_idx
      ON security_events (organization_id, created_at);
    CREATE INDEX IF NOT EXISTS security_events_type_idx
      ON security_events (event_type, created_at);

    CREATE TABLE IF NOT EXISTS sms_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      gateway_provider TEXT NOT NULL DEFAULT 'android_sim',
      sender_id TEXT NOT NULL DEFAULT 'Personal SIM',
      country_code TEXT NOT NULL DEFAULT '+91',
      admin_mobile_number TEXT NOT NULL DEFAULT '',
      parent_notifications_enabled INTEGER NOT NULL DEFAULT 1,
      admin_notifications_enabled INTEGER NOT NULL DEFAULT 0,
      android_gateway_connection_mode TEXT NOT NULL DEFAULT 'agent_polling',
      android_gateway_endpoint_url TEXT NOT NULL DEFAULT '',
      android_gateway_token_hash TEXT NOT NULL DEFAULT '',
      android_gateway_device_name TEXT NOT NULL DEFAULT '',
      android_gateway_last_seen_at INTEGER,
      android_gateway_last_error TEXT NOT NULL DEFAULT '',
      android_gateway_battery INTEGER,
      dlt_entity_id TEXT DEFAULT '',
      dlt_check_in_template_id TEXT DEFAULT '',
      dlt_check_out_template_id TEXT DEFAULT '',
      check_in_message_template TEXT NOT NULL DEFAULT 'Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration',
      check_out_message_template TEXT NOT NULL DEFAULT 'Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration',
      updated_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS sms_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      attendance_record_id INTEGER REFERENCES attendance_records(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      event_type TEXT NOT NULL,
      recipient_type TEXT NOT NULL DEFAULT 'parent',
      idempotency_key TEXT NOT NULL,
      recipient_phone TEXT NOT NULL DEFAULT '',
      sender_identity TEXT NOT NULL DEFAULT '',
      message_body TEXT NOT NULL DEFAULT '',
      gateway_provider TEXT NOT NULL DEFAULT 'android_sim',
      dlt_template_id TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      provider_message_id TEXT DEFAULT '',
      provider_response TEXT DEFAULT '',
      error_message TEXT DEFAULT '',
      attempt_count INTEGER NOT NULL DEFAULT 1,
      claimed_at INTEGER,
      event_timestamp INTEGER NOT NULL DEFAULT (unixepoch()),
      sent_at INTEGER,
      delivered_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);

  const userProfileCols = sqlite
    .prepare('PRAGMA table_info(user_profiles)')
    .all() as Array<{ name: string }>;
  if (!userProfileCols.some((c) => c.name === 'token_version')) {
    sqlite.exec('ALTER TABLE user_profiles ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');
  }
  if (!userProfileCols.some((c) => c.name === 'is_super_admin')) {
    sqlite.exec('ALTER TABLE user_profiles ADD COLUMN is_super_admin INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userProfileCols.some((c) => c.name === 'login_code_hash')) {
    sqlite.exec('ALTER TABLE user_profiles ADD COLUMN login_code_hash TEXT;');
  }
  if (!userProfileCols.some((c) => c.name === 'login_code_salt')) {
    sqlite.exec('ALTER TABLE user_profiles ADD COLUMN login_code_salt TEXT;');
  }
  if (!userProfileCols.some((c) => c.name === 'login_code_lookup_hash')) {
    sqlite.exec('ALTER TABLE user_profiles ADD COLUMN login_code_lookup_hash TEXT;');
  }
  if (!userProfileCols.some((c) => c.name === 'created_by_user_id')) {
    sqlite.exec(
      'ALTER TABLE user_profiles ADD COLUMN created_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL;'
    );
  }
  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS user_profiles_login_code_lookup_idx
      ON user_profiles (login_code_lookup_hash)
      WHERE login_code_lookup_hash IS NOT NULL;
  `);

  // One-time backfill: preserve the original (earliest) admin account as the permanent Super Admin
  const superAdminCountRow = sqlite
    .prepare('SELECT COUNT(*) as n FROM user_profiles WHERE is_super_admin = 1')
    .get() as { n: number };
  if (superAdminCountRow.n === 0) {
    const firstAdmin = sqlite
      .prepare("SELECT id FROM user_profiles WHERE role = 'admin' ORDER BY id ASC LIMIT 1")
      .get() as { id: number } | undefined;
    if (firstAdmin) {
      sqlite.prepare('UPDATE user_profiles SET is_super_admin = 1 WHERE id = ?').run(firstAdmin.id);
    }
  }

  const attendanceCols = sqlite
    .prepare('PRAGMA table_info(attendance_records)')
    .all() as Array<{ name: string }>;
  if (!attendanceCols.some((c) => c.name === 'check_out_time')) {
    sqlite.exec('ALTER TABLE attendance_records ADD COLUMN check_out_time INTEGER;');
  }
  if (!attendanceCols.some((c) => c.name === 'check_out_method')) {
    sqlite.exec("ALTER TABLE attendance_records ADD COLUMN check_out_method TEXT DEFAULT '';");
  }
  if (!attendanceCols.some((c) => c.name === 'check_out_by_user_id')) {
    sqlite.exec(
      'ALTER TABLE attendance_records ADD COLUMN check_out_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL;'
    );
  }

  const smsSettingsCols = sqlite
    .prepare('PRAGMA table_info(sms_settings)')
    .all() as Array<{ name: string }>;
  if (smsSettingsCols.some((c) => c.name === 'demo_mode')) {
    sqlite.exec('ALTER TABLE sms_settings DROP COLUMN demo_mode;');
  }
  if (smsSettingsCols.some((c) => c.name === 'demo_sender_number')) {
    sqlite.exec('ALTER TABLE sms_settings DROP COLUMN demo_sender_number;');
  }
  const addSmsSettingColIfMissing = (colName: string, ddl: string) => {
    if (!smsSettingsCols.some((c) => c.name === colName)) {
      sqlite.exec(`ALTER TABLE sms_settings ADD COLUMN ${ddl};`);
    }
  };
  addSmsSettingColIfMissing('admin_mobile_number', "admin_mobile_number TEXT NOT NULL DEFAULT ''");
  addSmsSettingColIfMissing(
    'parent_notifications_enabled',
    'parent_notifications_enabled INTEGER NOT NULL DEFAULT 1'
  );
  addSmsSettingColIfMissing(
    'admin_notifications_enabled',
    'admin_notifications_enabled INTEGER NOT NULL DEFAULT 0'
  );
  addSmsSettingColIfMissing(
    'android_gateway_connection_mode',
    "android_gateway_connection_mode TEXT NOT NULL DEFAULT 'agent_polling'"
  );
  addSmsSettingColIfMissing(
    'android_gateway_endpoint_url',
    "android_gateway_endpoint_url TEXT NOT NULL DEFAULT ''"
  );
  addSmsSettingColIfMissing(
    'android_gateway_token_hash',
    "android_gateway_token_hash TEXT NOT NULL DEFAULT ''"
  );
  addSmsSettingColIfMissing(
    'android_gateway_device_name',
    "android_gateway_device_name TEXT NOT NULL DEFAULT ''"
  );
  addSmsSettingColIfMissing('android_gateway_last_seen_at', 'android_gateway_last_seen_at INTEGER');
  addSmsSettingColIfMissing(
    'android_gateway_last_error',
    "android_gateway_last_error TEXT NOT NULL DEFAULT ''"
  );
  addSmsSettingColIfMissing('android_gateway_battery', 'android_gateway_battery INTEGER');

  const smsNotifCols = sqlite
    .prepare('PRAGMA table_info(sms_notifications)')
    .all() as Array<{ name: string; notnull: number }>;
  const hasRecipientType = smsNotifCols.some((c) => c.name === 'recipient_type');
  const hasClaimedAt = smsNotifCols.some((c) => c.name === 'claimed_at');
  const studentIdCol = smsNotifCols.find((c) => c.name === 'student_id');
  if (!hasRecipientType || !hasClaimedAt || (studentIdCol && studentIdCol.notnull === 1)) {
    sqlite.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE sms_notifications_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
        attendance_record_id INTEGER REFERENCES attendance_records(id) ON DELETE CASCADE,
        attendance_date TEXT NOT NULL,
        event_type TEXT NOT NULL,
        recipient_type TEXT NOT NULL DEFAULT 'parent',
        idempotency_key TEXT NOT NULL,
        recipient_phone TEXT NOT NULL DEFAULT '',
        sender_identity TEXT NOT NULL DEFAULT '',
        message_body TEXT NOT NULL DEFAULT '',
        gateway_provider TEXT NOT NULL DEFAULT 'android_sim',
        dlt_template_id TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        provider_message_id TEXT DEFAULT '',
        provider_response TEXT DEFAULT '',
        error_message TEXT DEFAULT '',
        attempt_count INTEGER NOT NULL DEFAULT 1,
        claimed_at INTEGER,
        event_timestamp INTEGER NOT NULL DEFAULT (unixepoch()),
        sent_at INTEGER,
        delivered_at INTEGER,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      INSERT INTO sms_notifications_migrated (
        id, organization_id, student_id, attendance_record_id, attendance_date, event_type,
        recipient_type, idempotency_key, recipient_phone, sender_identity, message_body,
        gateway_provider, dlt_template_id, status, provider_message_id, provider_response,
        error_message, attempt_count, claimed_at, event_timestamp, sent_at, delivered_at,
        created_at, updated_at
      )
      SELECT
        id, organization_id, student_id, attendance_record_id, attendance_date, event_type,
        'parent', idempotency_key, recipient_phone, sender_identity, message_body,
        gateway_provider, dlt_template_id, status, provider_message_id, provider_response,
        error_message, attempt_count, NULL, event_timestamp, sent_at, delivered_at,
        created_at, updated_at
      FROM sms_notifications;
      DROP TABLE sms_notifications;
      ALTER TABLE sms_notifications_migrated RENAME TO sms_notifications;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  sqlite.exec(`
    DROP INDEX IF EXISTS sms_notif_record_event_idx;
    DROP INDEX IF EXISTS sms_notif_student_date_event_idx;
    CREATE UNIQUE INDEX IF NOT EXISTS sms_notif_idempotency_idx
      ON sms_notifications (idempotency_key);
    CREATE UNIQUE INDEX IF NOT EXISTS sms_notif_record_event_idx
      ON sms_notifications (attendance_record_id, event_type, recipient_type);
    CREATE UNIQUE INDEX IF NOT EXISTS sms_notif_student_date_event_idx
      ON sms_notifications (organization_id, student_id, attendance_date, event_type, recipient_type);
    CREATE INDEX IF NOT EXISTS sms_notif_org_event_created_idx
      ON sms_notifications (organization_id, event_type, created_at);
    CREATE INDEX IF NOT EXISTS sms_notif_org_status_idx
      ON sms_notifications (organization_id, status, created_at);
  `);

  const studentCols = sqlite
    .prepare('PRAGMA table_info(students)')
    .all() as Array<{ name: string }>;
  const addStudentColIfMissing = (colName: string, ddl: string) => {
    if (!studentCols.some((c) => c.name === colName)) {
      sqlite.exec(`ALTER TABLE students ADD COLUMN ${ddl};`);
    }
  };
  addStudentColIfMissing('father_name', "father_name TEXT DEFAULT ''");
  addStudentColIfMissing('mother_name', "mother_name TEXT DEFAULT ''");
  addStudentColIfMissing('alternate_mobile', "alternate_mobile TEXT DEFAULT ''");
  addStudentColIfMissing('whatsapp_number', "whatsapp_number TEXT DEFAULT ''");
  addStudentColIfMissing('emergency_contact', "emergency_contact TEXT DEFAULT ''");
  addStudentColIfMissing('gender', "gender TEXT DEFAULT ''");
  addStudentColIfMissing('blood_group', "blood_group TEXT DEFAULT ''");
  addStudentColIfMissing('admission_date', "admission_date TEXT DEFAULT ''");
  addStudentColIfMissing('city', "city TEXT DEFAULT ''");
  addStudentColIfMissing('state', "state TEXT DEFAULT ''");
  addStudentColIfMissing('pin_code', "pin_code TEXT DEFAULT ''");
  addStudentColIfMissing('is_sample_record', 'is_sample_record INTEGER NOT NULL DEFAULT 0');
  addStudentColIfMissing('contact_verified', 'contact_verified INTEGER NOT NULL DEFAULT 1');
  sqlite.exec(
    'CREATE INDEX IF NOT EXISTS students_admission_idx ON students (organization_id, admission_number);'
  );

  sqlite.exec(`
    DELETE FROM sms_notifications
    WHERE status = 'demo_only' OR gateway_provider = 'demo_airtel';

    UPDATE sms_settings
    SET check_in_message_template = 'Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration'
    WHERE check_in_message_template IN (
      'Dear Parent, {{studentName}} checked in at school on {{date}} at {{time}}. - {{senderId}}',
      'Dear Parent, your student {{studentName}} has reached class on {{date}} at {{time}}. - {{senderId}}',
      'Dear Parent, Your child {{student_name}} has successfully checked in at {{time}}. Thank you.'
    );

    UPDATE sms_settings
    SET check_out_message_template = 'Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration'
    WHERE check_out_message_template IN (
      'Dear Parent, {{studentName}} checked out from school on {{date}} at {{time}}. - {{senderId}}',
      'Dear Parent, your student {{studentName}} is out from class on {{date}} at {{time}}. - {{senderId}}',
      'Dear Parent, Your child {{student_name}} has successfully checked out at {{time}}. Thank you.'
    );

    UPDATE sms_settings
    SET check_in_message_template = 'Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration'
    WHERE TRIM(COALESCE(check_in_message_template, '')) = ''
       OR LOWER(TRIM(check_in_message_template)) IN ('check_in', 'check_out', 'checkin', 'checkout', 'check-in', 'check-out', 'test');

    UPDATE sms_settings
    SET check_out_message_template = 'Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration'
    WHERE TRIM(COALESCE(check_out_message_template, '')) = ''
       OR LOWER(TRIM(check_out_message_template)) IN ('check_in', 'check_out', 'checkin', 'checkout', 'check-in', 'check-out', 'test');
  `);

  if (!process.env.MSG91_AUTH_KEY?.trim()) {
    sqlite.exec(`
      UPDATE sms_settings
      SET gateway_provider = 'android_sim',
          sender_id = CASE WHEN sender_id = 'DTPILT' THEN 'Personal SIM' ELSE sender_id END
      WHERE gateway_provider = 'msg91'
        AND COALESCE(dlt_entity_id, '') = ''
        AND COALESCE(dlt_check_in_template_id, '') = ''
        AND COALESCE(dlt_check_out_template_id, '') = '';
    `);
  }

  const studentPhotoCols = sqlite
    .prepare('PRAGMA table_info(student_photos)')
    .all() as Array<{ name: string }>;
  const addPhotoColIfMissing = (
    table: string,
    cols: Array<{ name: string }>,
    colName: string,
    ddl: string
  ) => {
    if (!cols.some((c) => c.name === colName)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl};`);
    }
  };
  addPhotoColIfMissing('student_photos', studentPhotoCols, 'storage_path', "storage_path TEXT NOT NULL DEFAULT ''");
  addPhotoColIfMissing('student_photos', studentPhotoCols, 'storage_status', "storage_status TEXT NOT NULL DEFAULT 'pending_auth'");
  addPhotoColIfMissing('student_photos', studentPhotoCols, 'size_bytes', 'size_bytes INTEGER NOT NULL DEFAULT 0');
  addPhotoColIfMissing('student_photos', studentPhotoCols, 'content_hash', "content_hash TEXT NOT NULL DEFAULT ''");

  const verifPhotoCols = sqlite
    .prepare('PRAGMA table_info(photo_verification_records)')
    .all() as Array<{ name: string }>;
  addPhotoColIfMissing('photo_verification_records', verifPhotoCols, 'storage_path', "storage_path TEXT NOT NULL DEFAULT ''");
  addPhotoColIfMissing('photo_verification_records', verifPhotoCols, 'storage_status', "storage_status TEXT NOT NULL DEFAULT 'pending_auth'");
  addPhotoColIfMissing('photo_verification_records', verifPhotoCols, 'size_bytes', 'size_bytes INTEGER NOT NULL DEFAULT 0');
  addPhotoColIfMissing('photo_verification_records', verifPhotoCols, 'content_hash', "content_hash TEXT NOT NULL DEFAULT ''");

  // Additive tables for admin-only website branding and internal messaging (no existing tables altered)
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS branding_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      website_name TEXT NOT NULL DEFAULT 'Institute Portal',
      institute_name TEXT NOT NULL DEFAULT 'Institute Portal',
      short_name TEXT NOT NULL DEFAULT 'Portal',
      browser_tab_title TEXT NOT NULL DEFAULT 'Institute Portal',
      logo_data TEXT NOT NULL DEFAULT '',
      logo_mime_type TEXT NOT NULL DEFAULT '',
      logo_storage_path TEXT NOT NULL DEFAULT '',
      logo_local_file TEXT NOT NULL DEFAULT '',
      favicon_data TEXT NOT NULL DEFAULT '',
      favicon_mime_type TEXT NOT NULL DEFAULT '',
      favicon_storage_path TEXT NOT NULL DEFAULT '',
      favicon_local_file TEXT NOT NULL DEFAULT '',
      primary_color TEXT NOT NULL DEFAULT '#5B8DEF',
      secondary_color TEXT NOT NULL DEFAULT '#55BFA5',
      updated_by_user_id INTEGER REFERENCES user_profiles(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS branding_settings_org_idx ON branding_settings (organization_id);

    CREATE TABLE IF NOT EXISTS message_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      staff_user_id INTEGER NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
      staff_role TEXT NOT NULL,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      last_message_preview TEXT NOT NULL DEFAULT '',
      last_message_at INTEGER NOT NULL DEFAULT (unixepoch()),
      last_sender_role TEXT NOT NULL DEFAULT '',
      unread_for_staff INTEGER NOT NULL DEFAULT 0,
      unread_for_student INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS msg_conv_org_staff_student_idx ON message_conversations (organization_id, staff_user_id, student_id);
    CREATE INDEX IF NOT EXISTS msg_conv_org_student_idx ON message_conversations (organization_id, student_id, last_message_at);
    CREATE INDEX IF NOT EXISTS msg_conv_org_staff_idx ON message_conversations (organization_id, staff_user_id, last_message_at);
    CREATE INDEX IF NOT EXISTS msg_conv_org_last_idx ON message_conversations (organization_id, last_message_at);

    CREATE TABLE IF NOT EXISTS bulk_message_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_uid TEXT NOT NULL,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      sender_user_id INTEGER NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
      sender_role TEXT NOT NULL,
      scope_type TEXT NOT NULL,
      class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
      division_id INTEGER REFERENCES divisions(id) ON DELETE SET NULL,
      target_label TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      idempotency_key TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS bulk_msg_group_uid_idx ON bulk_message_groups (group_uid);
    CREATE UNIQUE INDEX IF NOT EXISTS bulk_msg_org_sender_idem_idx ON bulk_message_groups (organization_id, sender_user_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS bulk_msg_org_created_idx ON bulk_message_groups (organization_id, created_at);

    CREATE TABLE IF NOT EXISTS internal_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_uid TEXT NOT NULL,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL REFERENCES message_conversations(id) ON DELETE CASCADE,
      sender_user_id INTEGER NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
      sender_role TEXT NOT NULL,
      recipient_student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'delivered',
      bulk_group_id INTEGER REFERENCES bulk_message_groups(id) ON DELETE SET NULL,
      client_request_id TEXT,
      read_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS internal_msg_uid_idx ON internal_messages (message_uid);
    CREATE INDEX IF NOT EXISTS internal_msg_conv_created_idx ON internal_messages (conversation_id, created_at, id);
    CREATE INDEX IF NOT EXISTS internal_msg_org_student_idx ON internal_messages (organization_id, recipient_student_id, created_at);
    CREATE INDEX IF NOT EXISTS internal_msg_bulk_idx ON internal_messages (bulk_group_id);
    CREATE UNIQUE INDEX IF NOT EXISTS internal_msg_bulk_student_idx ON internal_messages (bulk_group_id, recipient_student_id) WHERE bulk_group_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS internal_msg_client_req_idx ON internal_messages (organization_id, sender_user_id, client_request_id) WHERE client_request_id IS NOT NULL;
  `);

  // Internal Firebase Firestore synchronization metadata tables (excluded from domain exports)
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS _fs_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS _fs_changelog (
      table_name TEXT NOT NULL,
      row_id INTEGER NOT NULL,
      org_id INTEGER NOT NULL DEFAULT 1,
      op TEXT NOT NULL,
      changed_at INTEGER NOT NULL,
      PRIMARY KEY (table_name, row_id)
    );

    CREATE TABLE IF NOT EXISTS _fs_synced_docs (
      doc_path TEXT PRIMARY KEY,
      table_name TEXT NOT NULL,
      row_id INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const trackedTableSpecs: Array<{ name: string; orgExprNew: string; orgExprOld: string }> = [
    { name: 'organizations', orgExprNew: 'NEW.id', orgExprOld: 'OLD.id' },
    { name: 'user_profiles', orgExprNew: '1', orgExprOld: '1' },
    { name: 'organization_members', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'classes', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'divisions', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'subjects', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'teachers', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'teacher_assignments', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'class_schedules', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'students', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'student_photos', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'student_qr_passes', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'attendance_sessions', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'attendance_records', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'photo_verification_records', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'manual_id_verifications', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'google_connections', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'connected_spreadsheets', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'import_history', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'sync_history', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'reports', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'activity_logs', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'notifications', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'auth_lockouts', orgExprNew: '1', orgExprOld: '1' },
    { name: 'security_events', orgExprNew: 'COALESCE(NEW.organization_id, 1)', orgExprOld: 'COALESCE(OLD.organization_id, 1)' },
    { name: 'sms_settings', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'sms_notifications', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'branding_settings', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'message_conversations', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'bulk_message_groups', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
    { name: 'internal_messages', orgExprNew: 'NEW.organization_id', orgExprOld: 'OLD.organization_id' },
  ];

  const pauseGuard = "COALESCE((SELECT value FROM _fs_state WHERE key = 'triggers_paused'), '0') != '1'";
  for (const spec of trackedTableSpecs) {
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS _fs_trg_${spec.name}_ins
      AFTER INSERT ON "${spec.name}"
      WHEN ${pauseGuard}
      BEGIN
        INSERT INTO _fs_changelog (table_name, row_id, org_id, op, changed_at)
        VALUES ('${spec.name}', NEW.id, ${spec.orgExprNew}, 'insert', unixepoch())
        ON CONFLICT(table_name, row_id) DO UPDATE SET
          org_id = excluded.org_id,
          op = 'insert',
          changed_at = excluded.changed_at;
      END;

      CREATE TRIGGER IF NOT EXISTS _fs_trg_${spec.name}_upd
      AFTER UPDATE ON "${spec.name}"
      WHEN ${pauseGuard}
      BEGIN
        INSERT INTO _fs_changelog (table_name, row_id, org_id, op, changed_at)
        VALUES ('${spec.name}', NEW.id, ${spec.orgExprNew}, 'update', unixepoch())
        ON CONFLICT(table_name, row_id) DO UPDATE SET
          org_id = excluded.org_id,
          op = CASE WHEN _fs_changelog.op = 'insert' THEN 'insert' ELSE 'update' END,
          changed_at = excluded.changed_at;
      END;

      CREATE TRIGGER IF NOT EXISTS _fs_trg_${spec.name}_del
      AFTER DELETE ON "${spec.name}"
      WHEN ${pauseGuard}
      BEGIN
        INSERT INTO _fs_changelog (table_name, row_id, org_id, op, changed_at)
        VALUES ('${spec.name}', OLD.id, ${spec.orgExprOld}, 'delete', unixepoch())
        ON CONFLICT(table_name, row_id) DO UPDATE SET
          org_id = excluded.org_id,
          op = 'delete',
          changed_at = excluded.changed_at;
      END;
    `);
  }

  global._sqliteInitialized = true;
}

export function getSyncState(key: string): string | null {
  const client = getSqliteClient();
  const row = client
    .prepare('SELECT value FROM _fs_state WHERE key = ? LIMIT 1')
    .get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSyncState(key: string, value: string): void {
  const client = getSqliteClient();
  client
    .prepare(
      `INSERT INTO _fs_state (key, value, updated_at)
       VALUES (?, ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, value);
}

export function setSyncTriggersPaused(paused: boolean): void {
  setSyncState('triggers_paused', paused ? '1' : '0');
}

export function getSqliteClient(): Database.Database {
  if (!global._sqliteConnection) {
    const dbPath = getSqliteDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    global._sqliteConnection = new Database(dbPath);
    initializeSchema(global._sqliteConnection);
  }
  return global._sqliteConnection;
}

export function initDatabase() {
  const client = getSqliteClient();
  initializeSchema(client);
  return client;
}

const sqlite = getSqliteClient();

export const db =
  global._sqliteDrizzleDb ||
  (global._sqliteDrizzleDb = drizzle(sqlite, { schema }));
