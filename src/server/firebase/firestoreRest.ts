import { FIREBASE_CONFIG } from './config.ts';

export type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

export interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export interface FirestoreWrite {
  update?: {
    name: string;
    fields: Record<string, FirestoreValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  updateTransforms?: Array<{
    fieldPath: string;
    setToServerValue: 'REQUEST_TIME';
  }>;
  delete?: string;
  currentDocument?: {
    exists?: boolean;
  };
}

export interface CommitResult {
  ok: boolean;
  status: number;
  errorCode?: string;
  errorMessage?: string;
  isQuotaExceeded?: boolean;
  isAlreadyExists?: boolean;
  isNotFound?: boolean;
  isPermissionDenied?: boolean;
}

const FIRESTORE_API_BASE = 'https://firestore.googleapis.com/v1';
const REQUEST_TIMEOUT_MS = 15000;

export function getDatabaseResourceName(): string {
  return `projects/${encodeURIComponent(FIREBASE_CONFIG.projectId)}/databases/${encodeURIComponent(
    FIREBASE_CONFIG.firestoreDatabaseId
  )}`;
}

export function getDocumentsRootName(): string {
  return `${getDatabaseResourceName()}/documents`;
}

export function getFullDocName(relativePath: string): string {
  const cleaned = relativePath.replace(/^\/+/, '');
  return `${getDocumentsRootName()}/${cleaned}`;
}

export function extractDocId(fullDocName: string): string {
  const idx = fullDocName.lastIndexOf('/');
  return idx >= 0 ? fullDocName.slice(idx + 1) : fullDocName;
}

export function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { integerValue: '0' };
    if (Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => toFirestoreValue(item)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function toFirestoreFields(
  obj: Record<string, unknown>
): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) {
    const n = Number(val.integerValue);
    return Number.isSafeInteger(n) ? n : val.integerValue;
  }
  if ('doubleValue' in val) return val.doubleValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function fromFirestoreDoc(doc: FirestoreDocument): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

export function buildCreateWrite(
  relativePath: string,
  plainFields: Record<string, unknown>
): FirestoreWrite {
  return {
    update: {
      name: getFullDocName(relativePath),
      fields: toFirestoreFields(plainFields),
    },
    updateTransforms: [
      { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
    ],
    currentDocument: { exists: false },
  };
}

/**
 * Builds an update write that preserves immutable `createdAt`, sets `updatedAt`
 * to server `REQUEST_TIME`, and explicitly clears any optional keys absent from
 * `plainFields` when listed in `allMutableKeys`.
 */
export function buildUpdateWrite(
  relativePath: string,
  plainFields: Record<string, unknown>,
  allMutableKeys: readonly string[]
): FirestoreWrite {
  const fieldsWithoutTimestamps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(plainFields)) {
    if (k === 'createdAt' || k === 'updatedAt' || v === undefined) continue;
    fieldsWithoutTimestamps[k] = v;
  }
  return {
    update: {
      name: getFullDocName(relativePath),
      fields: toFirestoreFields(fieldsWithoutTimestamps),
    },
    updateMask: {
      fieldPaths: allMutableKeys.filter((k) => k !== 'createdAt' && k !== 'updatedAt'),
    },
    updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
    currentDocument: { exists: true },
  };
}

export function buildDeleteWrite(relativePath: string): FirestoreWrite {
  return {
    delete: getFullDocName(relativePath),
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function classifyError(status: number, bodyText: string): CommitResult {
  let errorCode = '';
  let errorMessage = bodyText.slice(0, 500);
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { status?: string; message?: string };
    };
    if (parsed?.error?.status) errorCode = parsed.error.status;
    if (parsed?.error?.message) errorMessage = parsed.error.message;
  } catch {
    // keep raw snippet
  }
  const combined = `${errorCode} ${errorMessage}`.toLowerCase();
  return {
    ok: false,
    status,
    errorCode,
    errorMessage,
    isQuotaExceeded: status === 429 || combined.includes('quota exceeded') || errorCode === 'RESOURCE_EXHAUSTED',
    isAlreadyExists: status === 409 || errorCode === 'ALREADY_EXISTS' || combined.includes('already exists'),
    isNotFound: status === 404 || errorCode === 'NOT_FOUND' || combined.includes('no document to update'),
    isPermissionDenied: status === 403 || errorCode === 'PERMISSION_DENIED',
  };
}

export async function commitWrites(
  idToken: string,
  writes: FirestoreWrite[]
): Promise<CommitResult> {
  if (writes.length === 0) return { ok: true, status: 200 };
  if (!FIREBASE_CONFIG.isConfigured) {
    return { ok: false, status: 503, errorMessage: 'Firebase Firestore is not configured' };
  }

  const url = `${FIRESTORE_API_BASE}/${getDocumentsRootName()}:commit`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });

  if (res.ok) {
    return { ok: true, status: res.status };
  }

  const text = await res.text();
  return classifyError(res.status, text);
}

export async function getDocument(
  idToken: string,
  relativePath: string
): Promise<{
  exists: boolean;
  data: Record<string, unknown> | null;
  status: number;
  error?: string;
}> {
  if (!FIREBASE_CONFIG.isConfigured) {
    return { exists: false, data: null, status: 503, error: 'Firebase not configured' };
  }
  const url = `${FIRESTORE_API_BASE}/${getFullDocName(relativePath)}`;
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) {
    return { exists: false, data: null, status: 404 };
  }
  if (!res.ok) {
    const text = await res.text();
    const err = classifyError(res.status, text);
    return { exists: false, data: null, status: res.status, error: err.errorMessage };
  }
  const doc = (await res.json()) as FirestoreDocument;
  return { exists: true, data: fromFirestoreDoc(doc), status: 200 };
}

export async function getPublicDocument(relativePath: string): Promise<{
  exists: boolean;
  data: Record<string, unknown> | null;
  status: number;
  error?: string;
}> {
  if (!FIREBASE_CONFIG.isConfigured) {
    return { exists: false, data: null, status: 503, error: 'Firebase not configured' };
  }
  try {
    const url = `${FIRESTORE_API_BASE}/${getFullDocName(relativePath)}`;
    const res = await fetchWithTimeout(url, { method: 'GET' });
    if (res.status === 404) {
      return { exists: false, data: null, status: 404 };
    }
    if (!res.ok) {
      const text = await res.text();
      const err = classifyError(res.status, text);
      return { exists: false, data: null, status: res.status, error: err.errorMessage };
    }
    const doc = (await res.json()) as FirestoreDocument;
    return { exists: true, data: fromFirestoreDoc(doc), status: 200 };
  } catch (err) {
    return {
      exists: false,
      data: null,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error reading public Firestore document',
    };
  }
}

export async function listDocuments(
  idToken: string,
  collectionPath: string,
  pageSize = 200,
  maxPages = 50
): Promise<{
  ok: boolean;
  docs: Array<{ id: string; data: Record<string, unknown> }>;
  status: number;
  error?: string;
}> {
  if (!FIREBASE_CONFIG.isConfigured) {
    return { ok: false, docs: [], status: 503, error: 'Firebase not configured' };
  }
  const cleaned = collectionPath.replace(/^\/+/, '');
  const docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  let pageToken = '';

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) params.set('pageToken', pageToken);
    const url = `${FIRESTORE_API_BASE}/${getDocumentsRootName()}/${cleaned}?${params.toString()}`;
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) {
      if (res.status === 404) {
        return { ok: true, docs, status: 200 };
      }
      const text = await res.text();
      const err = classifyError(res.status, text);
      return { ok: false, docs, status: res.status, error: err.errorMessage };
    }
    const payload = (await res.json()) as {
      documents?: FirestoreDocument[];
      nextPageToken?: string;
    };
    for (const d of payload.documents || []) {
      if (!d.name) continue;
      docs.push({ id: extractDocId(d.name), data: fromFirestoreDoc(d) });
    }
    if (!payload.nextPageToken) break;
    pageToken = payload.nextPageToken;
  }

  return { ok: true, docs, status: 200 };
}

export async function runStructuredQuery(
  idToken: string,
  parentRelativePath: string,
  structuredQuery: Record<string, unknown>
): Promise<{
  ok: boolean;
  docs: Array<{ id: string; data: Record<string, unknown> }>;
  status: number;
  error?: string;
}> {
  if (!FIREBASE_CONFIG.isConfigured) {
    return { ok: false, docs: [], status: 503, error: 'Firebase not configured' };
  }
  const cleanedParent = parentRelativePath.replace(/^\/+/, '').replace(/\/+$/, '');
  const parentUrl = cleanedParent
    ? `${getDocumentsRootName()}/${cleanedParent}`
    : getDocumentsRootName();
  const url = `${FIRESTORE_API_BASE}/${parentUrl}:runQuery`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!res.ok) {
    const text = await res.text();
    const err = classifyError(res.status, text);
    return { ok: false, docs: [], status: res.status, error: err.errorMessage };
  }
  const rows = (await res.json()) as Array<{ document?: FirestoreDocument }>;
  const docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const row of rows) {
    if (row.document?.name) {
      docs.push({ id: extractDocId(row.document.name), data: fromFirestoreDoc(row.document) });
    }
  }
  return { ok: true, docs, status: 200 };
}
