import type Database from 'better-sqlite3';
import type { NextFunction, Request, Response } from 'express';
import {
  getSqliteClient,
  getSyncState,
  setSyncState,
  setSyncTriggersPaused,
} from '../../db/index.ts';
import { verifyFirebaseTokenSafely } from '../security/firebaseGuard.ts';
import { FIREBASE_CONFIG } from './config.ts';
import {
  buildCreateWrite,
  buildDeleteWrite,
  buildUpdateWrite,
  commitWrites,
  type FirestoreWrite,
  getDocument,
  getPublicDocument,
  listDocuments,
  runStructuredQuery,
} from './firestoreRest.ts';
import {
  ADMIN_GRANT_MUTABLE_KEYS,
  clip,
  getFirestoreDocPath,
  mapFirestoreDocToSqliteRow,
  type MappedDocument,
  mapSqliteRowToFirestore,
  MEMBER_DIRECTORY_MUTABLE_KEYS,
  ORG_SUBCOLLECTIONS,
  type PhotoMetadataOverride,
  PUBLIC_REGISTRATION_LOCK_MUTABLE_KEYS,
  safeUid,
  SYSTEM_META_MUTABLE_KEYS,
  toBool,
  toInt,
  toOptInt,
  TRACKED_TABLES,
  type TrackedTable,
} from './schemaMap.ts';
import {
  buildStudentPhotoPath,
  buildVerificationPhotoPath,
  deleteStorageObject,
  downloadDataUriFromStorage,
  parseImageDataUri,
  probeStorageBucket,
  type StorageBucketState,
  uploadDataUriToStorage,
} from './storageRest.ts';

export interface FirebaseCallerContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  idToken: string;
}

export interface FirebaseRequest extends Request {
  firebaseCaller?: FirebaseCallerContext;
  firebaseIdToken?: string;
}

interface ChangelogRow {
  table_name: string;
  row_id: number;
  org_id: number;
  op: 'insert' | 'update' | 'delete';
  changed_at: number;
}

interface QueuedDocOp {
  docPath: string;
  tableName: string;
  rowId: number;
  op: 'upsert' | 'delete';
  rowOp?: 'insert' | 'update';
  mapped?: MappedDocument;
  roleMutableOverride?: readonly string[];
  migrationOnly?: boolean;
}

export interface SyncSummary {
  synced: number;
  skipped: number;
  deleted: number;
  failed: number;
  photosUploaded: number;
  photosPending: number;
  quotaExceeded: boolean;
  storageBucketStatus: StorageBucketState;
  error?: string;
}

export interface HydrationSummary {
  hydrated: boolean;
  totalRestored: number;
  tablesRestored: Record<string, number>;
  error?: string;
}

export interface FirebaseStatusReport {
  configured: boolean;
  projectId: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  hydrated: boolean;
  migratedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  pendingChanges: number;
  pendingPhotos: number;
  uploadedPhotos: number;
  syncedDocsCount: number;
  storageBucketStatus: StorageBucketState;
  hasActiveFirebaseSession: boolean;
  firebaseEmail: string | null;
  localRowTotal: number;
  localCounts: Record<string, number>;
  quotaExceeded: boolean;
}

const TRACKED_SET = new Set<string>(TRACKED_TABLES);

const TEACHER_WRITABLE_TABLES = new Set<string>([
  'attendance_sessions',
  'attendance_records',
  'photo_verification_records',
  'manual_id_verifications',
  'student_qr_passes',
  'notifications',
  'activity_logs',
  'reports',
  'sms_notifications',
  'message_conversations',
  'bulk_message_groups',
  'internal_messages',
  'user_profiles',
]);

const STUDENT_WRITABLE_TABLES = new Set<string>([
  'notifications',
  'message_conversations',
  'internal_messages',
  'user_profiles',
]);

const TABLE_ORDER_INDEX = new Map<string, number>(
  TRACKED_TABLES.map((t, i) => [t, i])
);

let syncMutex: Promise<unknown> = Promise.resolve();

function withSyncLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = syncMutex.then(fn, fn);
  syncMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function isBootstrappedAdminEmail(email: string): boolean {
  return email.trim().toLowerCase() === FIREBASE_CONFIG.bootstrappedAdminEmail;
}

function isThreePartJwt(token: string): boolean {
  const parts = token.split('.');
  return parts.length === 3 && parts.every((p) => p.length > 0);
}

export async function extractVerifiedFirebaseCaller(
  req: FirebaseRequest
): Promise<FirebaseCallerContext | null> {
  if (req.firebaseCaller) return req.firebaseCaller;
  if (!FIREBASE_CONFIG.isConfigured) return null;

  const headerToken =
    typeof req.headers['x-firebase-id-token'] === 'string'
      ? req.headers['x-firebase-id-token'].trim()
      : '';
  const authHeader =
    typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  const bearerToken =
    authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';

  const candidate = headerToken || (isThreePartJwt(bearerToken) ? bearerToken : '');
  if (!candidate) return null;

  try {
    const verified = await verifyFirebaseTokenSafely(candidate, {
      requireVerifiedEmail: true,
      checkRevoked: false,
    });
    if (!verified.email) return null;
    const caller: FirebaseCallerContext = {
      uid: verified.uid,
      email: verified.email.toLowerCase(),
      emailVerified: verified.emailVerified,
      idToken: candidate,
    };
    req.firebaseCaller = caller;
    req.firebaseIdToken = candidate;
    return caller;
  } catch {
    return null;
  }
}

function resolveCallerRoleLocally(
  sqlite: Database.Database,
  caller: FirebaseCallerContext
): { role: 'admin' | 'teacher' | 'student' | 'unknown'; userId: number | null } {
  if (isBootstrappedAdminEmail(caller.email)) {
    const row = sqlite
      .prepare('SELECT id FROM user_profiles WHERE lower(email) = ? OR uid = ? LIMIT 1')
      .get(caller.email, caller.uid) as { id: number } | undefined;
    return { role: 'admin', userId: row?.id ?? null };
  }
  const row = sqlite
    .prepare('SELECT id, role, is_active FROM user_profiles WHERE uid = ? OR lower(email) = ? LIMIT 1')
    .get(caller.uid, caller.email) as { id: number; role: string; is_active: number } | undefined;
  if (!row || !row.is_active) return { role: 'unknown', userId: null };
  if (row.role === 'admin' || row.role === 'teacher' || row.role === 'student') {
    return { role: row.role, userId: row.id };
  }
  return { role: 'student', userId: row.id };
}

function formatQuotaErrorMessage(): string {
  const upgradeUrl = `https://console.firebase.google.com/project/${FIREBASE_CONFIG.projectId}/firestore/databases/${FIREBASE_CONFIG.firestoreDatabaseId}/data?openUpgradeDialog=true`;
  return `Firestore daily free-tier quota exceeded. Quota resets at midnight Pacific, or upgrade at ${upgradeUrl}`;
}

function getSyncedDocSet(sqlite: Database.Database): Set<string> {
  const rows = sqlite.prepare('SELECT doc_path FROM _fs_synced_docs').all() as Array<{
    doc_path: string;
  }>;
  return new Set(rows.map((r) => r.doc_path));
}

function markDocSynced(
  sqlite: Database.Database,
  docPath: string,
  tableName: string,
  rowId: number
) {
  sqlite
    .prepare(
      `INSERT INTO _fs_synced_docs (doc_path, table_name, row_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(doc_path) DO UPDATE SET updated_at = excluded.updated_at`
    )
    .run(docPath, tableName, rowId, Date.now());
}

function unmarkDocSynced(sqlite: Database.Database, docPath: string) {
  sqlite.prepare('DELETE FROM _fs_synced_docs WHERE doc_path = ?').run(docPath);
}

function buildWriteForOp(op: QueuedDocOp, syncedDocs: Set<string>): FirestoreWrite {
  if (op.op === 'delete') {
    return buildDeleteWrite(op.docPath);
  }
  const mapped = op.mapped!;
  if (op.migrationOnly || !syncedDocs.has(op.docPath)) {
    return buildCreateWrite(op.docPath, mapped.fields);
  }
  const mutableKeys = op.roleMutableOverride ?? mapped.mutableKeys;
  return buildUpdateWrite(op.docPath, mapped.fields, mutableKeys);
}

function buildMemberDirectoryAndAdminOps(
  sqlite: Database.Database,
  userIds: number[],
  grantedByUid: string,
  migrationOnly = false
): QueuedDocOp[] {
  if (userIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(userIds.filter((id) => id >= 1)));
  const ops: QueuedDocOp[] = [];

  for (const userId of uniqueIds) {
    const profile = sqlite
      .prepare('SELECT id, uid, email, role, is_super_admin, is_active FROM user_profiles WHERE id = ? LIMIT 1')
      .get(userId) as
      | { id: number; uid: string; email: string; role: string; is_super_admin: number; is_active: number }
      | undefined;
    if (!profile) continue;

    const uid = safeUid(profile.uid, profile.id);
    const membership = sqlite
      .prepare(
        'SELECT organization_id, role, status FROM organization_members WHERE user_id = ? LIMIT 1'
      )
      .get(userId) as { organization_id: number; role: string; status: string } | undefined;

    const orgId = Math.max(1, toInt(membership?.organization_id, 1));
    const role = (['admin', 'teacher', 'student'].includes(profile.role)
      ? profile.role
      : 'student') as 'admin' | 'teacher' | 'student';
    const status = !toBool(profile.is_active, true)
      ? 'inactive'
      : (['active', 'inactive', 'suspended'].includes(membership?.status || '')
          ? (membership!.status as 'active' | 'inactive' | 'suspended')
          : 'active');

    let teacherId: number | undefined;
    let studentId: number | undefined;
    let assignedClassIds: number[] = [];
    let assignedDivisionIds: number[] = [];

    if (role === 'teacher') {
      const teacher = sqlite
        .prepare('SELECT id FROM teachers WHERE user_id = ? AND organization_id = ? LIMIT 1')
        .get(userId, orgId) as { id: number } | undefined;
      if (teacher) {
        teacherId = teacher.id;
        const assigns = sqlite
          .prepare('SELECT class_id, division_id FROM teacher_assignments WHERE teacher_id = ?')
          .all(teacher.id) as Array<{ class_id: number; division_id: number | null }>;
        assignedClassIds = Array.from(new Set(assigns.map((a) => toInt(a.class_id)).filter((n) => n >= 1))).slice(0, 100);
        assignedDivisionIds = Array.from(
          new Set(assigns.map((a) => toOptInt(a.division_id)).filter((n): n is number => !!n && n >= 1))
        ).slice(0, 300);
      }
    } else if (role === 'student') {
      const student = sqlite
        .prepare('SELECT id FROM students WHERE user_id = ? AND organization_id = ? LIMIT 1')
        .get(userId, orgId) as { id: number } | undefined;
      if (student) studentId = student.id;
    }

    const dirFields: Record<string, unknown> = {
      uid,
      userId: profile.id,
      email: clip(profile.email, 254, `user${profile.id}@invalid.local`).toLowerCase(),
      organizationId: orgId,
      role,
      status,
      assignedClassIds,
      assignedDivisionIds,
    };
    if (teacherId !== undefined) dirFields.teacherId = teacherId;
    if (studentId !== undefined) dirFields.studentId = studentId;

    ops.push({
      docPath: `memberDirectory/${uid}`,
      tableName: '_member_directory',
      rowId: profile.id,
      op: 'upsert',
      mapped: {
        docPath: `memberDirectory/${uid}`,
        fields: dirFields,
        mutableKeys: MEMBER_DIRECTORY_MUTABLE_KEYS,
      },
      migrationOnly,
    });

    // Only write /admins/{uid} for real Firebase UIDs (not synthetic local_ placeholders)
    // and only when the user is an active Super Admin.
    if (!uid.startsWith('local_')) {
      if (role === 'admin' && toBool(profile.is_super_admin, false) && status === 'active') {
        ops.push({
          docPath: `admins/${uid}`,
          tableName: '_admins',
          rowId: profile.id,
          op: 'upsert',
          mapped: {
            docPath: `admins/${uid}`,
            fields: {
              uid,
              email: clip(profile.email, 254).toLowerCase(),
              organizationId: orgId,
              userId: profile.id,
              grantedBy: clip(grantedByUid, 128, 'system'),
            },
            mutableKeys: ADMIN_GRANT_MUTABLE_KEYS,
          },
          migrationOnly,
        });
      }
    }
  }

  return ops;
}

async function processPhotoUpload(
  sqlite: Database.Database,
  caller: FirebaseCallerContext,
  table: 'student_photos' | 'photo_verification_records',
  row: Record<string, unknown>,
  bucketKnownDisabled: { value: boolean },
  summary: SyncSummary
): Promise<PhotoMetadataOverride | undefined> {
  const isStudentPhoto = table === 'student_photos';
  const rawUri = String(isStudentPhoto ? row.image_data || '' : row.live_photo_data || '');
  const parsed = parseImageDataUri(rawUri, { allowSvg: isStudentPhoto });
  if (!parsed) {
    // Already metadata-only (e.g., hydrated from Firestore before image downloaded)
    if (row.storage_path) {
      return {
        storagePath: String(row.storage_path),
        storageBucket: FIREBASE_CONFIG.storageBucket,
        storageStatus:
          row.storage_status === 'uploaded'
            ? 'uploaded'
            : row.storage_status === 'pending_bucket'
              ? 'pending_bucket'
              : 'pending_auth',
        sizeBytes: toInt(row.size_bytes, 0),
        contentHash: String(row.content_hash || ''),
      };
    }
    return undefined;
  }

  const orgId = Math.max(1, toInt(row.organization_id, 1));
  const id = Math.max(1, toInt(row.id, 1));
  const studentId = Math.max(1, toInt(row.student_id, 1));
  const existingPath = String(row.storage_path || '');
  const existingHash = String(row.content_hash || '');
  const existingStatus = String(row.storage_status || '');

  const targetPath = isStudentPhoto
    ? buildStudentPhotoPath(orgId, studentId, parsed.contentHash, parsed.mimeType)
    : buildVerificationPhotoPath(orgId, id, parsed.contentHash, parsed.mimeType);

  if (existingStatus === 'uploaded' && existingHash === parsed.contentHash && existingPath) {
    return {
      storagePath: existingPath,
      storageBucket: FIREBASE_CONFIG.storageBucket,
      storageStatus: 'uploaded',
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
    };
  }

  if (bucketKnownDisabled.value) {
    summary.photosPending++;
    summary.storageBucketStatus = 'not_enabled';
    updatePhotoStorageMeta(sqlite, table, id, targetPath, 'pending_bucket', parsed.sizeBytes, parsed.contentHash);
    return {
      storagePath: targetPath,
      storageBucket: FIREBASE_CONFIG.storageBucket,
      storageStatus: 'pending_bucket',
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
    };
  }

  const uploadRes = await uploadDataUriToStorage(caller.idToken, targetPath, parsed);
  if (uploadRes.status === 'uploaded') {
    summary.photosUploaded++;
    summary.storageBucketStatus = 'enabled';
    setSyncState('storage_bucket_status', 'enabled');
    updatePhotoStorageMeta(sqlite, table, id, targetPath, 'uploaded', parsed.sizeBytes, parsed.contentHash);
    // Clean up replaced storage object if path changed
    if (existingPath && existingPath !== targetPath && existingStatus === 'uploaded') {
      void deleteStorageObject(caller.idToken, existingPath);
    }
    return {
      storagePath: targetPath,
      storageBucket: FIREBASE_CONFIG.storageBucket,
      storageStatus: 'uploaded',
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
    };
  }

  if (uploadRes.status === 'bucket_not_enabled') {
    bucketKnownDisabled.value = true;
    summary.photosPending++;
    summary.storageBucketStatus = 'not_enabled';
    setSyncState('storage_bucket_status', 'not_enabled');
    updatePhotoStorageMeta(sqlite, table, id, targetPath, 'pending_bucket', parsed.sizeBytes, parsed.contentHash);
    return {
      storagePath: targetPath,
      storageBucket: FIREBASE_CONFIG.storageBucket,
      storageStatus: 'pending_bucket',
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
    };
  }

  summary.photosPending++;
  updatePhotoStorageMeta(sqlite, table, id, targetPath, 'pending_auth', parsed.sizeBytes, parsed.contentHash);
  return {
    storagePath: targetPath,
    storageBucket: FIREBASE_CONFIG.storageBucket,
    storageStatus: 'pending_auth',
    sizeBytes: parsed.sizeBytes,
    contentHash: parsed.contentHash,
  };
}

function updatePhotoStorageMeta(
  sqlite: Database.Database,
  table: 'student_photos' | 'photo_verification_records',
  id: number,
  storagePath: string,
  storageStatus: string,
  sizeBytes: number,
  contentHash: string
) {
  setSyncTriggersPaused(true);
  try {
    sqlite
      .prepare(
        `UPDATE ${table}
         SET storage_path = ?, storage_status = ?, size_bytes = ?, content_hash = ?
         WHERE id = ?`
      )
      .run(storagePath, storageStatus, sizeBytes, contentHash, id);
  } finally {
    setSyncTriggersPaused(false);
  }
}

async function executeQueuedOps(
  sqlite: Database.Database,
  caller: FirebaseCallerContext,
  ops: QueuedDocOp[],
  summary: SyncSummary
): Promise<Set<string>> {
  const succeededDocPaths = new Set<string>();
  if (ops.length === 0) return succeededDocPaths;

  // Deduplicate by docPath preserving last operation
  const dedupMap = new Map<string, QueuedDocOp>();
  for (const op of ops) {
    dedupMap.set(op.docPath, op);
  }
  const orderedOps = Array.from(dedupMap.values());
  const syncedDocs = getSyncedDocSet(sqlite);

  const BATCH_SIZE = 150;
  for (let i = 0; i < orderedOps.length; i += BATCH_SIZE) {
    const chunk = orderedOps.slice(i, i + BATCH_SIZE);
    const writes = chunk.map((op) => buildWriteForOp(op, syncedDocs));
    const batchRes = await commitWrites(caller.idToken, writes);

    if (batchRes.ok) {
      for (const op of chunk) {
        succeededDocPaths.add(op.docPath);
        if (op.op === 'delete') {
          unmarkDocSynced(sqlite, op.docPath);
          syncedDocs.delete(op.docPath);
          summary.deleted++;
        } else {
          markDocSynced(sqlite, op.docPath, op.tableName, op.rowId);
          syncedDocs.add(op.docPath);
          summary.synced++;
        }
      }
      continue;
    }

    if (batchRes.isQuotaExceeded) {
      summary.quotaExceeded = true;
      summary.error = formatQuotaErrorMessage();
      setSyncState('quota_exceeded', '1');
      setSyncState('last_error', summary.error);
      return succeededDocPaths;
    }

    // Batch failed (e.g., 1 doc ALREADY_EXISTS, NOT_FOUND, or PERMISSION_DENIED) -> retry individually
    for (const op of chunk) {
      const res =
        chunk.length === 1
          ? batchRes
          : await commitWrites(caller.idToken, [buildWriteForOp(op, syncedDocs)]);
      if (res.ok) {
        succeededDocPaths.add(op.docPath);
        if (op.op === 'delete') {
          unmarkDocSynced(sqlite, op.docPath);
          syncedDocs.delete(op.docPath);
          summary.deleted++;
        } else {
          markDocSynced(sqlite, op.docPath, op.tableName, op.rowId);
          syncedDocs.add(op.docPath);
          summary.synced++;
        }
        continue;
      }

      if (res.isQuotaExceeded) {
        summary.quotaExceeded = true;
        summary.error = formatQuotaErrorMessage();
        setSyncState('quota_exceeded', '1');
        setSyncState('last_error', summary.error);
        return succeededDocPaths;
      }

      if (op.op === 'delete' && res.isNotFound) {
        succeededDocPaths.add(op.docPath);
        unmarkDocSynced(sqlite, op.docPath);
        syncedDocs.delete(op.docPath);
        summary.deleted++;
        continue;
      }

      if (op.op === 'upsert' && res.isAlreadyExists) {
        markDocSynced(sqlite, op.docPath, op.tableName, op.rowId);
        syncedDocs.add(op.docPath);
        if (op.migrationOnly) {
          // Non-destructive migration: never overwrite existing Firestore docs!
          succeededDocPaths.add(op.docPath);
          summary.skipped++;
          continue;
        }
        // Live update: retry as update preserving immutable createdAt
        const updateWrite = buildUpdateWrite(
          op.docPath,
          op.mapped!.fields,
          op.roleMutableOverride ?? op.mapped!.mutableKeys
        );
        const retryRes = await commitWrites(caller.idToken, [updateWrite]);
        if (retryRes.ok) {
          succeededDocPaths.add(op.docPath);
          summary.synced++;
          continue;
        }
        summary.failed++;
        if (!summary.error) {
          summary.error = `${op.docPath}: ${retryRes.errorMessage || retryRes.status}`;
        }
        continue;
      }

      if (op.op === 'upsert' && res.isNotFound && !op.migrationOnly) {
        // Doc wasn't in cloud yet despite _fs_synced_docs entry -> retry as create
        const createWrite = buildCreateWrite(op.docPath, op.mapped!.fields);
        const retryRes = await commitWrites(caller.idToken, [createWrite]);
        if (retryRes.ok) {
          succeededDocPaths.add(op.docPath);
          markDocSynced(sqlite, op.docPath, op.tableName, op.rowId);
          syncedDocs.add(op.docPath);
          summary.synced++;
          continue;
        }
        summary.failed++;
        if (!summary.error) {
          summary.error = `${op.docPath}: ${retryRes.errorMessage || retryRes.status}`;
        }
        continue;
      }

      if (
        op.op === 'upsert' &&
        res.isPermissionDenied &&
        !op.migrationOnly &&
        op.rowOp === 'update' &&
        !syncedDocs.has(op.docPath)
      ) {
        // Non-admin updating an existing cloud doc not yet tracked in _fs_synced_docs:
        // create was denied by security rules, so retry once as a scoped update.
        const updateWrite = buildUpdateWrite(
          op.docPath,
          op.mapped!.fields,
          op.roleMutableOverride ?? op.mapped!.mutableKeys
        );
        const retryRes = await commitWrites(caller.idToken, [updateWrite]);
        if (retryRes.ok) {
          succeededDocPaths.add(op.docPath);
          markDocSynced(sqlite, op.docPath, op.tableName, op.rowId);
          syncedDocs.add(op.docPath);
          summary.synced++;
          continue;
        }
        summary.failed++;
        if (!summary.error) {
          summary.error = `${op.docPath}: ${retryRes.errorMessage || retryRes.status}`;
        }
        continue;
      }

      summary.failed++;
      if (!summary.error) {
        summary.error = `${op.docPath}: ${res.errorMessage || res.status}`;
      }
    }
  }

  return succeededDocPaths;
}

export async function syncPendingChangesToFirestore(
  caller: FirebaseCallerContext
): Promise<SyncSummary> {
  return withSyncLock(async () => {
    const storedBucketState = (getSyncState('storage_bucket_status') || 'unknown') as StorageBucketState;
    const summary: SyncSummary = {
      synced: 0,
      skipped: 0,
      deleted: 0,
      failed: 0,
      photosUploaded: 0,
      photosPending: 0,
      quotaExceeded: false,
      storageBucketStatus: storedBucketState,
    };

    if (!FIREBASE_CONFIG.isConfigured) {
      return summary;
    }

    const sqlite = getSqliteClient();
    const { role, userId: callerUserId } = resolveCallerRoleLocally(sqlite, caller);
    if (role === 'unknown') return summary;

    const pending = sqlite
      .prepare('SELECT table_name, row_id, org_id, op, changed_at FROM _fs_changelog')
      .all() as ChangelogRow[];
    if (pending.length === 0) {
      if (role === 'admin' && getSyncState('registration_lock_synced') !== '1') {
        await writeCloudRegistrationLockIfNeeded(sqlite, caller, summary);
      }
      return summary;
    }

    // Sort parent-before-child for upserts, child-before-parent for deletes
    pending.sort((a, b) => {
      if (a.op === 'delete' && b.op !== 'delete') return 1;
      if (a.op !== 'delete' && b.op === 'delete') return -1;
      const ia = TABLE_ORDER_INDEX.get(a.table_name) ?? 999;
      const ib = TABLE_ORDER_INDEX.get(b.table_name) ?? 999;
      return a.op === 'delete' ? ib - ia : ia - ib;
    });

    const ops: QueuedDocOp[] = [];
    const changelogToDocs = new Map<string, string[]>();
    const affectedUserIds = new Set<number>();
    const bucketKnownDisabled = { value: storedBucketState === 'not_enabled' };

    for (const item of pending) {
      if (!TRACKED_SET.has(item.table_name)) continue;
      const table = item.table_name as TrackedTable;
      const key = `${table}:${item.row_id}`;

      if (role === 'teacher' && !TEACHER_WRITABLE_TABLES.has(table)) continue;
      if (role === 'student' && !STUDENT_WRITABLE_TABLES.has(table)) continue;

      if (item.op === 'delete') {
        if (role !== 'admin') continue;
        const docPath = getFirestoreDocPath(table, item.row_id, item.org_id || 1);
        const paths = [docPath];
        ops.push({ docPath, tableName: table, rowId: item.row_id, op: 'delete' });
        if (table === 'user_profiles') {
          const credPath = `userProfiles/${item.row_id}/credentials/auth`;
          ops.push({ docPath: credPath, tableName: table, rowId: item.row_id, op: 'delete' });
          paths.push(credPath);
        }
        changelogToDocs.set(key, paths);
        continue;
      }

      const row = sqlite
        .prepare(`SELECT * FROM "${table}" WHERE id = ? LIMIT 1`)
        .get(item.row_id) as Record<string, unknown> | undefined;
      if (!row) {
        // Row was inserted then deleted between trigger runs
        sqlite
          .prepare('DELETE FROM _fs_changelog WHERE table_name = ? AND row_id = ?')
          .run(table, item.row_id);
        continue;
      }

      // Skip other users' profiles and messaging rows for non-admins (admin flush syncs remaining rows)
      if (table === 'user_profiles' && role !== 'admin' && toInt(row.id) !== callerUserId) {
        continue;
      }
      if (role === 'teacher') {
        if (table === 'message_conversations' && toInt(row.staff_user_id) !== callerUserId) {
          continue;
        }
        if (table === 'bulk_message_groups' && toInt(row.sender_user_id) !== callerUserId) {
          continue;
        }
        if (table === 'internal_messages' && toInt(row.sender_user_id) !== callerUserId && item.op === 'insert') {
          continue;
        }
      }
      if (role === 'student') {
        const callerStudent = sqlite
          .prepare('SELECT id FROM students WHERE user_id = ? LIMIT 1')
          .get(callerUserId) as { id: number } | undefined;
        const callerStudentId = callerStudent?.id ?? -1;
        if (table === 'message_conversations' && toInt(row.student_id) !== callerStudentId) {
          continue;
        }
        if (table === 'internal_messages' && toInt(row.recipient_student_id) !== callerStudentId) {
          continue;
        }
      }

      let photoOverride: PhotoMetadataOverride | undefined;
      if (table === 'student_photos' || table === 'photo_verification_records') {
        photoOverride = await processPhotoUpload(
          sqlite,
          caller,
          table,
          row,
          bucketKnownDisabled,
          summary
        );
      }

      const mappedList = mapSqliteRowToFirestore(table, row, photoOverride);
      const paths: string[] = [];
      for (const mapped of mappedList) {
        // Non-admins must never write credentials subcollection
        if (role !== 'admin' && mapped.docPath.includes('/credentials/')) continue;

        let roleMutableOverride: readonly string[] | undefined;
        if (role !== 'admin') {
          if (table === 'user_profiles') {
            roleMutableOverride = ['fullName', 'sourceUpdatedAtMs'];
          } else if (table === 'notifications') {
            roleMutableOverride = ['isRead'];
          } else if (table === 'student_qr_passes') {
            roleMutableOverride = ['lastScannedAtMs'];
          } else if (table === 'attendance_records') {
            roleMutableOverride = [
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
              'sourceUpdatedAtMs',
            ];
          }
        }

        ops.push({
          docPath: mapped.docPath,
          tableName: table,
          rowId: item.row_id,
          op: 'upsert',
          rowOp: item.op === 'insert' ? 'insert' : 'update',
          mapped,
          roleMutableOverride,
        });
        paths.push(mapped.docPath);
      }
      if (paths.length > 0) changelogToDocs.set(key, paths);

      if (role === 'admin') {
        if (table === 'user_profiles') affectedUserIds.add(toInt(row.id));
        if (table === 'organization_members' || table === 'teachers' || table === 'students') {
          const uidInt = toOptInt(row.user_id);
          if (uidInt) affectedUserIds.add(uidInt);
        }
        if (table === 'teacher_assignments') {
          const tRow = sqlite
            .prepare('SELECT user_id FROM teachers WHERE id = ? LIMIT 1')
            .get(toInt(row.teacher_id)) as { user_id: number | null } | undefined;
          if (tRow?.user_id) affectedUserIds.add(tRow.user_id);
        }
      }
    }

    if (role === 'admin' && affectedUserIds.size > 0) {
      ops.push(...buildMemberDirectoryAndAdminOps(sqlite, Array.from(affectedUserIds), caller.uid));
    }

    const succeeded = await executeQueuedOps(sqlite, caller, ops, summary);
    if (role === 'admin' && !summary.quotaExceeded && getSyncState('registration_lock_synced') !== '1') {
      await writeCloudRegistrationLockIfNeeded(sqlite, caller, summary);
    }

    // Clear _fs_changelog entries ONLY when every doc belonging to that row succeeded
    for (const [key, docPaths] of changelogToDocs.entries()) {
      if (docPaths.every((p) => succeeded.has(p))) {
        const [tableName, rowIdStr] = key.split(':');
        sqlite
          .prepare('DELETE FROM _fs_changelog WHERE table_name = ? AND row_id = ?')
          .run(tableName, Number(rowIdStr));
      }
    }

    if (summary.synced > 0 || summary.deleted > 0) {
      setSyncState('last_synced_at', new Date().toISOString());
      setSyncState('quota_exceeded', '0');
    }
    if (summary.failed === 0 && !summary.quotaExceeded) {
      setSyncState('last_error', '');
    } else if (summary.error) {
      setSyncState('last_error', summary.error);
    }

    return summary;
  });
}

/**
 * Safely, non-destructively migrates all existing SQLite rows across all 27 tables
 * to Cloud Firestore (and photos to Firebase Storage when enabled).
 * Uses `currentDocument: { exists: false }` so existing Firestore documents are
 * NEVER overwritten or deleted, and SQLite rows are NEVER deleted.
 */
export async function migrateExistingSqliteToFirestore(
  caller: FirebaseCallerContext,
  options: { recheckStorage?: boolean } = {}
): Promise<SyncSummary> {
  return withSyncLock(async () => {
    const summary: SyncSummary = {
      synced: 0,
      skipped: 0,
      deleted: 0,
      failed: 0,
      photosUploaded: 0,
      photosPending: 0,
      quotaExceeded: false,
      storageBucketStatus: 'unknown',
    };

    if (!FIREBASE_CONFIG.isConfigured) {
      summary.error = 'Firebase Firestore is not configured.';
      return summary;
    }

    const sqlite = getSqliteClient();
    const { role } = resolveCallerRoleLocally(sqlite, caller);
    if (role !== 'admin') {
      summary.error = 'Only an administrator signed in with Google can run full cloud migration.';
      return summary;
    }

    const bucketState = options.recheckStorage
      ? await probeStorageBucket(caller.idToken)
      : ((getSyncState('storage_bucket_status') || (await probeStorageBucket(caller.idToken))) as StorageBucketState);
    setSyncState('storage_bucket_status', bucketState);
    summary.storageBucketStatus = bucketState;
    const bucketKnownDisabled = { value: bucketState === 'not_enabled' };

    const ops: QueuedDocOp[] = [];
    const allUserIds: number[] = [];

    for (const table of TRACKED_TABLES) {
      const rows = sqlite.prepare(`SELECT * FROM "${table}" ORDER BY id ASC`).all() as Array<
        Record<string, unknown>
      >;
      for (const row of rows) {
        const id = toInt(row.id, 0);
        if (id < 1) continue;
        if (table === 'user_profiles') allUserIds.push(id);

        let photoOverride: PhotoMetadataOverride | undefined;
        if (table === 'student_photos' || table === 'photo_verification_records') {
          photoOverride = await processPhotoUpload(
            sqlite,
            caller,
            table,
            row,
            bucketKnownDisabled,
            summary
          );
        }

        const mappedList = mapSqliteRowToFirestore(table, row, photoOverride);
        for (const mapped of mappedList) {
          ops.push({
            docPath: mapped.docPath,
            tableName: table,
            rowId: id,
            op: 'upsert',
            mapped,
            migrationOnly: true,
          });
        }
      }
    }

    if (allUserIds.length > 0) {
      ops.push(...buildMemberDirectoryAndAdminOps(sqlite, allUserIds, caller.uid, true));
    }

    const succeeded = await executeQueuedOps(sqlite, caller, ops, summary);

    // Clear changelog entries for rows that were just safely synced (if not modified later as delete)
    for (const table of TRACKED_TABLES) {
      const rows = sqlite
        .prepare('SELECT row_id, org_id, op FROM _fs_changelog WHERE table_name = ?')
        .all(table) as Array<{ row_id: number; org_id: number; op: string }>;
      for (const r of rows) {
        if (r.op === 'delete') continue;
        const docPath = getFirestoreDocPath(table, r.row_id, r.org_id || 1);
        if (succeeded.has(docPath)) {
          sqlite
            .prepare('DELETE FROM _fs_changelog WHERE table_name = ? AND row_id = ?')
            .run(table, r.row_id);
        }
      }
    }

    if (!summary.quotaExceeded) {
      const nowIso = new Date().toISOString();
      setSyncState('migrated_at', nowIso);
      setSyncState('last_synced_at', nowIso);
      setSyncState('hydrated', '1');
      if (summary.failed === 0) setSyncState('last_error', '');

      // Record systemMeta/migration metadata doc (best-effort)
      const metaFields = {
        key: 'migration',
        migratedAtMs: Date.now(),
        migratedByUid: clip(caller.uid, 128),
        migratedByEmail: clip(caller.email, 254).toLowerCase(),
        totalMigrated: summary.synced + summary.skipped,
        schemaVersion: 1,
      };
      const metaSummary: SyncSummary = { ...summary };
      await executeQueuedOps(
        sqlite,
        caller,
        [
          {
            docPath: 'systemMeta/migration',
            tableName: '_system_meta',
            rowId: 1,
            op: 'upsert',
            mapped: {
              docPath: 'systemMeta/migration',
              fields: metaFields,
              mutableKeys: SYSTEM_META_MUTABLE_KEYS,
            },
          },
        ],
        metaSummary
      );
      await writeCloudRegistrationLockIfNeeded(sqlite, caller, metaSummary);
    }

    return summary;
  });
}

async function writeCloudRegistrationLockIfNeeded(
  sqlite: Database.Database,
  caller: FirebaseCallerContext,
  summary: SyncSummary
): Promise<boolean> {
  if (!FIREBASE_CONFIG.isConfigured || summary.quotaExceeded) return false;
  if (getSyncState('registration_lock_synced') === '1') return true;
  const userCount = (
    sqlite.prepare('SELECT COUNT(*) as n FROM user_profiles').get() as { n: number }
  ).n;
  const localLocked = getSyncState('registration_locked') === '1';
  if (userCount === 0 && !localLocked) return false;
  if (!localLocked) {
    setSyncState('registration_locked', '1');
  }
  const lockSummary: SyncSummary = { ...summary };
  const lockSucceeded = await executeQueuedOps(
    sqlite,
    caller,
    [
      {
        docPath: 'publicConfig/registration',
        tableName: '_system_meta',
        rowId: 2,
        op: 'upsert',
        mapped: {
          docPath: 'publicConfig/registration',
          fields: {
            key: 'registration',
            locked: true,
            lockedAtMs: Date.now(),
            schemaVersion: 1,
          },
          mutableKeys: PUBLIC_REGISTRATION_LOCK_MUTABLE_KEYS,
        },
      },
    ],
    lockSummary
  );
  if (lockSucceeded.has('publicConfig/registration')) {
    setSyncState('registration_lock_synced', '1');
    return true;
  }
  return false;
}

export async function checkCloudRegistrationLock(idToken?: string): Promise<{
  status: 'locked' | 'unlocked' | 'unconfigured' | 'error';
  error?: string;
}> {
  if (!FIREBASE_CONFIG.isConfigured) {
    return { status: 'unconfigured' };
  }
  try {
    const res = idToken
      ? await getDocument(idToken, 'publicConfig/registration')
      : await getPublicDocument('publicConfig/registration');
    if (res.exists && res.data && res.data.locked === true) {
      setSyncState('registration_locked', '1');
      setSyncState('registration_lock_synced', '1');
      return { status: 'locked' };
    }
    if (res.status === 404) {
      return { status: 'unlocked' };
    }
    return { status: 'error', error: res.error || `HTTP ${res.status}` };
  } catch (err) {
    return {
      status: 'error',
      error: err instanceof Error ? err.message : 'Unable to reach Firestore',
    };
  }
}

function upsertSqliteRow(
  sqlite: Database.Database,
  table: TrackedTable,
  row: Record<string, unknown>
) {
  const cols = Object.keys(row);
  const placeholders = cols.map(() => '?').join(', ');
  const updateCols = cols
    .filter((c) => c !== 'id')
    .map((c) => `"${c}" = excluded."${c}"`)
    .join(', ');
  const values = cols.map((c) => row[c]);

  if (updateCols) {
    sqlite
      .prepare(
        `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')})
         VALUES (${placeholders})
         ON CONFLICT(id) DO UPDATE SET ${updateCols}`
      )
      .run(...values);
  } else {
    sqlite
      .prepare(
        `INSERT OR IGNORE INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')})
         VALUES (${placeholders})`
      )
      .run(...values);
  }
}

/**
 * Pulls existing documents from Cloud Firestore into local SQLite (non-destructively:
 * skips any row that currently has an unsynced local write in `_fs_changelog`, and
 * preserves cached local image bytes when content hashes match).
 */
export async function hydrateFromFirestoreIfNeeded(
  caller: FirebaseCallerContext,
  options: { force?: boolean } = {}
): Promise<HydrationSummary> {
  return withSyncLock(async () => {
    const result: HydrationSummary = {
      hydrated: false,
      totalRestored: 0,
      tablesRestored: {},
    };

    if (!FIREBASE_CONFIG.isConfigured) return result;
    const sqlite = getSqliteClient();

    const alreadyHydrated = getSyncState('hydrated') === '1';
    if (alreadyHydrated && !options.force) {
      result.hydrated = true;
      return result;
    }

    // Check if caller has admin access in Cloud Firestore
    let isCloudAdmin = isBootstrappedAdminEmail(caller.email);
    if (!isCloudAdmin) {
      const adminDoc = await getDocument(caller.idToken, `admins/${caller.uid}`);
      if (adminDoc.exists) isCloudAdmin = true;
    }

    // Build set of locally dirty rows so we NEVER overwrite unsynced local writes
    const dirtyRows = new Set<string>();
    const dirty = sqlite.prepare('SELECT table_name, row_id FROM _fs_changelog').all() as Array<{
      table_name: string;
      row_id: number;
    }>;
    for (const d of dirty) dirtyRows.add(`${d.table_name}:${d.row_id}`);

    // Track whether local DB is essentially empty (no user profiles yet, e.g. fresh container)
    const localUserCount = (
      sqlite.prepare('SELECT COUNT(*) as n FROM user_profiles').get() as { n: number }
    ).n;
    if (localUserCount > 0 && !options.force) {
      // Existing local DB has real data (like the 225 pre-existing rows); do not blindly
      // overwrite from empty cloud — let migration push missing rows first.
      const cloudOrgsCheck = isCloudAdmin
        ? await listDocuments(caller.idToken, 'organizations', 5, 1)
        : { ok: false, docs: [], status: 403 };
      if (!cloudOrgsCheck.ok || cloudOrgsCheck.docs.length === 0) {
        return result;
      }
    }

    const fetchedByTable = new Map<TrackedTable, Array<Record<string, unknown>>>();
    const credentialByUserId = new Map<number, Record<string, unknown>>();
    const syncedPathsToRecord: Array<{ docPath: string; tableName: string; rowId: number }> = [];

    const addDoc = (table: TrackedTable, data: Record<string, unknown>) => {
      const id = toInt(data.id, 0);
      if (id < 1) return;
      if (!fetchedByTable.has(table)) fetchedByTable.set(table, []);
      fetchedByTable.get(table)!.push(data);
      const orgId = toInt(data.organizationId, table === 'organizations' ? id : 1);
      syncedPathsToRecord.push({
        docPath: getFirestoreDocPath(table, id, orgId),
        tableName: table,
        rowId: id,
      });
    };

    if (isCloudAdmin) {
      const orgsRes = await listDocuments(caller.idToken, 'organizations', 100);
      if (!orgsRes.ok) {
        result.error = orgsRes.error || `Failed to read Firestore organizations (${orgsRes.status})`;
        return result;
      }
      if (orgsRes.docs.length === 0) {
        // Fresh empty Firestore database — nothing to restore yet
        setSyncState('hydrated', '1');
        result.hydrated = true;
        return result;
      }
      for (const d of orgsRes.docs) addDoc('organizations', d.data);

      const profilesRes = await listDocuments(caller.idToken, 'userProfiles', 200);
      if (profilesRes.ok) {
        for (const d of profilesRes.docs) {
          addDoc('user_profiles', d.data);
          const uidNum = toInt(d.data.id, 0);
          if (uidNum >= 1) {
            const credRes = await getDocument(
              caller.idToken,
              `userProfiles/${uidNum}/credentials/auth`
            );
            if (credRes.exists && credRes.data) {
              credentialByUserId.set(uidNum, credRes.data);
              syncedPathsToRecord.push({
                docPath: `userProfiles/${uidNum}/credentials/auth`,
                tableName: 'user_profiles',
                rowId: uidNum,
              });
            }
          }
        }
      }

      const lockoutsRes = await listDocuments(caller.idToken, 'authLockouts', 200);
      if (lockoutsRes.ok) {
        for (const d of lockoutsRes.docs) addDoc('auth_lockouts', d.data);
      }

      for (const orgDoc of orgsRes.docs) {
        const orgId = orgDoc.id;
        for (const table of TRACKED_TABLES) {
          const sub = ORG_SUBCOLLECTIONS[table];
          if (!sub) continue;
          const res = await listDocuments(caller.idToken, `organizations/${orgId}/${sub}`, 200);
          if (res.ok) {
            for (const d of res.docs) addDoc(table, d.data);
          }
        }
      }
    } else {
      // Non-admin hydration (e.g., teacher or student signing in with Google on fresh container)
      const dirRes = await getDocument(caller.idToken, `memberDirectory/${caller.uid}`);
      let memberData = dirRes.exists ? dirRes.data : null;
      if (!memberData) {
        const qRes = await runStructuredQuery(caller.idToken, '', {
          from: [{ collectionId: 'memberDirectory' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'email' },
              op: 'EQUAL',
              value: { stringValue: caller.email },
            },
          },
          limit: 1,
        });
        if (qRes.ok && qRes.docs.length > 0) {
          memberData = qRes.docs[0].data;
        }
      }
      if (!memberData) {
        const lockCheck = await checkCloudRegistrationLock(caller.idToken);
        if (lockCheck.status === 'locked') {
          setSyncState('registration_locked', '1');
        }
        return result;
      }

      const orgId = toInt(memberData.organizationId, 1);
      const userId = toInt(memberData.userId, 0);
      const memberRole = String(memberData.role || 'student');
      const orgRes = await getDocument(caller.idToken, `organizations/${orgId}`);
      if (orgRes.exists && orgRes.data) addDoc('organizations', orgRes.data);
      const brandRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
        from: [{ collectionId: 'brandingSettings' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'organizationId' },
            op: 'EQUAL',
            value: { integerValue: String(orgId) },
          },
        },
        limit: 5,
      });
      if (brandRes.ok) brandRes.docs.forEach((d) => addDoc('branding_settings', d.data));
      if (userId >= 1) {
        const profRes = await getDocument(caller.idToken, `userProfiles/${userId}`);
        if (profRes.exists && profRes.data) addDoc('user_profiles', profRes.data);
      }

      if (memberRole === 'student') {
        const studentId = toInt(memberData.studentId, 0);
        if (studentId >= 1) {
          const sRes = await getDocument(
            caller.idToken,
            `organizations/${orgId}/students/${studentId}`
          );
          if (sRes.exists && sRes.data) addDoc('students', sRes.data);

          const attRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
            from: [{ collectionId: 'attendanceRecords' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'studentId' },
                op: 'EQUAL',
                value: { integerValue: String(studentId) },
              },
            },
            limit: 500,
          });
          if (attRes.ok) attRes.docs.forEach((d) => addDoc('attendance_records', d.data));

          const qrRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
            from: [{ collectionId: 'studentQrPasses' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'studentId' },
                op: 'EQUAL',
                value: { integerValue: String(studentId) },
              },
            },
            limit: 20,
          });
          if (qrRes.ok) qrRes.docs.forEach((d) => addDoc('student_qr_passes', d.data));
        }
      } else if (memberRole === 'teacher') {
        const teacherId = toInt(memberData.teacherId, 0);
        const classIds = Array.isArray(memberData.assignedClassIds)
          ? (memberData.assignedClassIds as number[]).filter((n) => Number.isInteger(n)).slice(0, 30)
          : [];
        if (teacherId >= 1) {
          const tRes = await getDocument(
            caller.idToken,
            `organizations/${orgId}/teachers/${teacherId}`
          );
          if (tRes.exists && tRes.data) addDoc('teachers', tRes.data);
          const aRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
            from: [{ collectionId: 'teacherAssignments' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'teacherId' },
                op: 'EQUAL',
                value: { integerValue: String(teacherId) },
              },
            },
            limit: 200,
          });
          if (aRes.ok) aRes.docs.forEach((d) => addDoc('teacher_assignments', d.data));
        }
        if (classIds.length > 0) {
          const inVals = classIds.map((c) => ({ integerValue: String(c) }));
          for (const [tbl, col] of [
            ['divisions', 'divisions'],
            ['students', 'students'],
            ['attendance_sessions', 'attendanceSessions'],
            ['attendance_records', 'attendanceRecords'],
          ] as const) {
            const qRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
              from: [{ collectionId: col }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'classId' },
                  op: 'IN',
                  value: { arrayValue: { values: inVals } },
                },
              },
              limit: 1000,
            });
            if (qRes.ok) qRes.docs.forEach((d) => addDoc(tbl, d.data));
          }
          const clsRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
            from: [{ collectionId: 'classes' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'id' },
                op: 'IN',
                value: { arrayValue: { values: inVals } },
              },
            },
            limit: 100,
          });
          if (clsRes.ok) clsRes.docs.forEach((d) => addDoc('classes', d.data));
        }
      }

      if (userId >= 1) {
        const notifRes = await runStructuredQuery(caller.idToken, `organizations/${orgId}`, {
          from: [{ collectionId: 'notifications' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'userId' },
              op: 'EQUAL',
              value: { integerValue: String(userId) },
            },
          },
          limit: 100,
        });
        if (notifRes.ok) notifRes.docs.forEach((d) => addDoc('notifications', d.data));
      }
    }

    // Apply all fetched docs to SQLite inside a single transaction with triggers paused
    setSyncTriggersPaused(true);
    sqlite.pragma('foreign_keys = OFF');
    try {
      const tx = sqlite.transaction(() => {
        for (const table of TRACKED_TABLES) {
          const docs = fetchedByTable.get(table);
          if (!docs || docs.length === 0) continue;
          let count = 0;
          for (const data of docs) {
            const id = toInt(data.id, 0);
            if (id < 1) continue;
            if (dirtyRows.has(`${table}:${id}`) && !options.force) continue;

            let existingImageData = '';
            if (table === 'student_photos' || table === 'photo_verification_records') {
              const col = table === 'student_photos' ? 'image_data' : 'live_photo_data';
              const existing = sqlite
                .prepare(`SELECT ${col} as img, content_hash FROM "${table}" WHERE id = ? LIMIT 1`)
                .get(id) as { img?: string; content_hash?: string } | undefined;
              if (existing?.img) existingImageData = existing.img;
            }

            const cred = table === 'user_profiles' ? credentialByUserId.get(id) ?? null : null;
            const sqlRow = mapFirestoreDocToSqliteRow(table, data, cred, existingImageData);

            // Preserve existing local password hash if hydrating as non-admin (who can't read credentials)
            if (table === 'user_profiles' && !cred) {
              const existingUser = sqlite
                .prepare(
                  'SELECT password_hash, password_salt, login_code_hash, login_code_salt, login_code_lookup_hash, passkey_credentials, reset_token_hash, reset_token_expires_at FROM user_profiles WHERE id = ? LIMIT 1'
                )
                .get(id) as Record<string, unknown> | undefined;
              if (existingUser) {
                sqlRow.password_hash = existingUser.password_hash;
                sqlRow.password_salt = existingUser.password_salt;
                sqlRow.login_code_hash = existingUser.login_code_hash;
                sqlRow.login_code_salt = existingUser.login_code_salt;
                sqlRow.login_code_lookup_hash = existingUser.login_code_lookup_hash;
                sqlRow.passkey_credentials = existingUser.passkey_credentials;
                sqlRow.reset_token_hash = existingUser.reset_token_hash;
                sqlRow.reset_token_expires_at = existingUser.reset_token_expires_at;
              }
            }

            // Restore cloud logo/favicon data URIs when present; only preserve local binary when
            // hydrating an older metadata-only cloud doc that still references the same storage path.
            if (table === 'branding_settings') {
              const existingBrand = sqlite
                .prepare(
                  'SELECT logo_data, logo_local_file, logo_storage_path, favicon_data, favicon_local_file, favicon_storage_path FROM branding_settings WHERE id = ? LIMIT 1'
                )
                .get(id) as Record<string, unknown> | undefined;
              if (existingBrand) {
                const incomingLogoPath = String(sqlRow.logo_storage_path || '');
                const incomingFavPath = String(sqlRow.favicon_storage_path || '');
                if (!sqlRow.logo_data && incomingLogoPath && incomingLogoPath === String(existingBrand.logo_storage_path || '')) {
                  sqlRow.logo_data = existingBrand.logo_data || '';
                  sqlRow.logo_local_file = existingBrand.logo_local_file || '';
                } else if (sqlRow.logo_data && incomingLogoPath === String(existingBrand.logo_storage_path || '')) {
                  sqlRow.logo_local_file = existingBrand.logo_local_file || '';
                }
                if (!sqlRow.favicon_data && incomingFavPath && incomingFavPath === String(existingBrand.favicon_storage_path || '')) {
                  sqlRow.favicon_data = existingBrand.favicon_data || '';
                  sqlRow.favicon_local_file = existingBrand.favicon_local_file || '';
                } else if (sqlRow.favicon_data && incomingFavPath === String(existingBrand.favicon_storage_path || '')) {
                  sqlRow.favicon_local_file = existingBrand.favicon_local_file || '';
                }
              }
            }

            try {
              upsertSqliteRow(sqlite, table, sqlRow);
              count++;
            } catch (err) {
              // Avoid aborting whole hydration on a single unique-index conflict (e.g., fresh default org/user)
              console.warn(`Hydration skipped ${table}#${id}:`, err instanceof Error ? err.message : err);
            }
          }
          if (count > 0) {
            result.tablesRestored[table] = count;
            result.totalRestored += count;
          }
        }

        for (const rec of syncedPathsToRecord) {
          markDocSynced(sqlite, rec.docPath, rec.tableName, rec.rowId);
        }
      });
      tx();
    } finally {
      sqlite.pragma('foreign_keys = ON');
      setSyncTriggersPaused(false);
    }

    const hydratedUserCount = (
      sqlite.prepare('SELECT COUNT(*) as n FROM user_profiles').get() as { n: number }
    ).n;
    const hydratedOrgRow = sqlite
      .prepare('SELECT settings FROM organizations ORDER BY id ASC LIMIT 1')
      .get() as { settings?: string } | undefined;
    let hydratedOrgLocked = false;
    if (hydratedOrgRow?.settings) {
      try {
        const parsed = JSON.parse(hydratedOrgRow.settings) as { registrationLocked?: boolean };
        hydratedOrgLocked = parsed?.registrationLocked === true;
      } catch {
        // ignore malformed JSON
      }
    }
    if (hydratedUserCount > 0 || hydratedOrgLocked) {
      setSyncState('registration_locked', '1');
    }

    if (isCloudAdmin) {
      setSyncState('hydrated', '1');
      if (result.totalRestored > 0) {
        setSyncState('last_synced_at', new Date().toISOString());
      }
      result.hydrated = true;
    }

    return result;
  });
}

/**
 * Lazily downloads a student or verification photo from Firebase Storage if its
 * local cached data URI is empty (for instance after restoring on a fresh container).
 */
export async function resolvePhotoFromStorageIfMissing(
  req: FirebaseRequest,
  table: 'student_photos' | 'photo_verification_records',
  rowId: number,
  currentDataUri: string | null | undefined,
  storagePath: string | null | undefined,
  mimeType = 'image/jpeg'
): Promise<string | null> {
  if (currentDataUri && currentDataUri.startsWith('data:image/')) {
    return currentDataUri;
  }
  if (!storagePath || !FIREBASE_CONFIG.storageBucket) return null;
  const caller = await extractVerifiedFirebaseCaller(req);
  if (!caller) return null;
  const downloaded = await downloadDataUriFromStorage(caller.idToken, storagePath, mimeType);
  if (!downloaded) return null;

  const sqlite = getSqliteClient();
  const col = table === 'student_photos' ? 'image_data' : 'live_photo_data';
  setSyncTriggersPaused(true);
  try {
    sqlite.prepare(`UPDATE "${table}" SET ${col} = ? WHERE id = ?`).run(downloaded, rowId);
  } finally {
    setSyncTriggersPaused(false);
  }
  return downloaded;
}

export async function getFirebaseSyncStatus(
  req?: FirebaseRequest,
  options: { probeStorage?: boolean } = {}
): Promise<FirebaseStatusReport> {
  const sqlite = getSqliteClient();
  const caller = req ? await extractVerifiedFirebaseCaller(req) : null;

  const pendingChanges = (
    sqlite.prepare('SELECT COUNT(*) as n FROM _fs_changelog').get() as { n: number }
  ).n;
  const syncedDocsCount = (
    sqlite.prepare('SELECT COUNT(*) as n FROM _fs_synced_docs').get() as { n: number }
  ).n;

  const studentPhotoStats = sqlite
    .prepare(
      `SELECT
        SUM(CASE WHEN storage_status = 'uploaded' THEN 1 ELSE 0 END) as uploaded,
        SUM(CASE WHEN storage_status != 'uploaded' AND LENGTH(image_data) > 0 THEN 1 ELSE 0 END) as pending
       FROM student_photos`
    )
    .get() as { uploaded: number | null; pending: number | null };

  const verifPhotoStats = sqlite
    .prepare(
      `SELECT
        SUM(CASE WHEN storage_status = 'uploaded' THEN 1 ELSE 0 END) as uploaded,
        SUM(CASE WHEN storage_status != 'uploaded' AND LENGTH(live_photo_data) > 0 THEN 1 ELSE 0 END) as pending
       FROM photo_verification_records`
    )
    .get() as { uploaded: number | null; pending: number | null };

  let storageBucketStatus = (getSyncState('storage_bucket_status') || 'unknown') as StorageBucketState;
  if (options.probeStorage || storageBucketStatus === 'unknown') {
    storageBucketStatus = await probeStorageBucket(caller?.idToken);
    setSyncState('storage_bucket_status', storageBucketStatus);
  }

  const localCounts: Record<string, number> = {};
  let localRowTotal = 0;
  for (const table of TRACKED_TABLES) {
    const n = (sqlite.prepare(`SELECT COUNT(*) as n FROM "${table}"`).get() as { n: number }).n;
    localCounts[table] = n;
    localRowTotal += n;
  }

  const lastError = getSyncState('last_error');
  return {
    configured: FIREBASE_CONFIG.isConfigured,
    projectId: FIREBASE_CONFIG.projectId,
    firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId,
    storageBucket: FIREBASE_CONFIG.storageBucket,
    hydrated: getSyncState('hydrated') === '1',
    migratedAt: getSyncState('migrated_at') || null,
    lastSyncedAt: getSyncState('last_synced_at') || null,
    lastError: lastError ? lastError : null,
    pendingChanges,
    pendingPhotos: Number(studentPhotoStats?.pending || 0) + Number(verifPhotoStats?.pending || 0),
    uploadedPhotos: Number(studentPhotoStats?.uploaded || 0) + Number(verifPhotoStats?.uploaded || 0),
    syncedDocsCount,
    storageBucketStatus,
    hasActiveFirebaseSession: Boolean(caller),
    firebaseEmail: caller?.email || null,
    localRowTotal,
    localCounts,
    quotaExceeded: getSyncState('quota_exceeded') === '1',
  };
}

/**
 * Express middleware mounted on `/api` that transparently flushes pending SQLite
 * writes to Cloud Firestore before sending the HTTP response for successful mutations
 * whenever a verified end-user Firebase ID token is attached (`X-Firebase-Id-Token`).
 * Changes made without a Firebase token remain queued in `_fs_changelog` and flush
 * automatically on the next Firebase-authenticated session.
 */
export function firebaseSyncMiddleware(
  req: FirebaseRequest,
  res: Response,
  next: NextFunction
) {
  if (!FIREBASE_CONFIG.isConfigured) return next();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();

  // Skip endpoints that manage their own sync explicitly or are unauthenticated device webhooks
  const p = req.path;
  if (
    p.startsWith('/sms/android-gateway/') ||
    p.startsWith('/sms/webhook/') ||
    p.startsWith('/system/firebase/') ||
    p === '/auth/google' ||
    p === '/auth/logout'
  ) {
    return next();
  }

  const hasTokenHeader =
    Boolean(req.headers['x-firebase-id-token']) ||
    (typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ') &&
      isThreePartJwt(req.headers.authorization.slice('Bearer '.length).trim()));
  if (!hasTokenHeader) return next();

  const origJson = res.json.bind(res);
  let flushed = false;

  res.json = ((body: unknown) => {
    if (flushed || res.statusCode >= 400) {
      return origJson(body);
    }
    flushed = true;

    const sqlite = getSqliteClient();
    const pendingCount = (
      sqlite.prepare('SELECT COUNT(*) as n FROM _fs_changelog').get() as { n: number }
    ).n;
    if (pendingCount === 0) {
      return origJson(body);
    }

    const flushPromise = (async () => {
      const caller = await extractVerifiedFirebaseCaller(req);
      if (caller) {
        await syncPendingChangesToFirestore(caller);
      }
    })();

    const timeoutPromise = new Promise<void>((resolve) => setTimeout(resolve, 8000));
    Promise.race([flushPromise, timeoutPromise])
      .catch((err) => {
        console.error('Background Firestore sync error:', err instanceof Error ? err.message : err);
      })
      .finally(() => {
        if (!res.headersSent) {
          origJson(body);
        }
      });

    return res;
  }) as Response['json'];

  return next();
}
