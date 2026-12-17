import crypto from 'node:crypto';
import { FIREBASE_CONFIG } from './config.ts';

const STORAGE_API_BASE = 'https://firebasestorage.googleapis.com/v0/b';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15000;

const DATA_URI_RE = /^data:(image\/(?:jpeg|jpg|png|webp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i;

export type StorageBucketState = 'enabled' | 'not_enabled' | 'unknown';

export interface ParsedDataUri {
  mimeType: string;
  extension: string;
  buffer: Buffer;
  sizeBytes: number;
  contentHash: string;
}

export interface StorageUploadResult {
  status: 'uploaded' | 'bucket_not_enabled' | 'forbidden' | 'error';
  objectPath: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  httpStatus?: number;
  message?: string;
}

function extForMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/svg+xml':
      return 'svg';
    case 'image/jpeg':
    case 'image/jpg':
    default:
      return 'jpg';
  }
}

export function parseImageDataUri(
  dataUri: string,
  options: { allowSvg?: boolean } = {}
): ParsedDataUri | null {
  if (typeof dataUri !== 'string' || !dataUri) return null;
  const match = DATA_URI_RE.exec(dataUri.trim());
  if (!match) return null;
  let mimeType = match[1].toLowerCase();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
  if (mimeType === 'image/svg+xml' && !options.allowSvg) return null;
  const base64Clean = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Clean, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return null;
  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 24);
  return {
    mimeType,
    extension: extForMime(mimeType),
    buffer,
    sizeBytes: buffer.length,
    contentHash,
  };
}

export function buildStudentPhotoPath(
  orgId: number,
  studentId: number,
  contentHash: string,
  mimeType: string
): string {
  const safeHash = contentHash.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'img';
  return `organizations/${orgId}/students/${studentId}/photo_${safeHash}.${extForMime(mimeType)}`;
}

export function buildVerificationPhotoPath(
  orgId: number,
  verifId: number,
  contentHash: string,
  mimeType: string
): string {
  const safeHash = contentHash.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'img';
  return `organizations/${orgId}/verifications/${verifId}/live_${safeHash}.${extForMime(mimeType)}`;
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

export async function uploadDataUriToStorage(
  idToken: string,
  objectPath: string,
  parsed: ParsedDataUri
): Promise<StorageUploadResult> {
  const bucket = FIREBASE_CONFIG.storageBucket;
  if (!bucket) {
    return {
      status: 'bucket_not_enabled',
      objectPath,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
      message: 'No Firebase Storage bucket configured.',
    };
  }

  const url = `${STORAGE_API_BASE}/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(
    objectPath
  )}`;

  try {
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        Authorization: `Firebase ${idToken}`,
        'Content-Type': parsed.mimeType,
        'Content-Length': String(parsed.buffer.length),
      },
      body: new Uint8Array(parsed.buffer),
    });

    if (res.ok) {
      return {
        status: 'uploaded',
        objectPath,
        mimeType: parsed.mimeType,
        sizeBytes: parsed.sizeBytes,
        contentHash: parsed.contentHash,
        httpStatus: res.status,
      };
    }

    const bodyText = (await res.text()).slice(0, 300);
    if (res.status === 404) {
      return {
        status: 'bucket_not_enabled',
        objectPath,
        mimeType: parsed.mimeType,
        sizeBytes: parsed.sizeBytes,
        contentHash: parsed.contentHash,
        httpStatus: 404,
        message: 'Firebase Storage bucket is not enabled yet in Firebase Console.',
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        status: 'forbidden',
        objectPath,
        mimeType: parsed.mimeType,
        sizeBytes: parsed.sizeBytes,
        contentHash: parsed.contentHash,
        httpStatus: res.status,
        message: bodyText || 'Firebase Storage permission denied.',
      };
    }
    return {
      status: 'error',
      objectPath,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
      httpStatus: res.status,
      message: bodyText || `Storage upload failed (${res.status})`,
    };
  } catch (err) {
    return {
      status: 'error',
      objectPath,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.sizeBytes,
      contentHash: parsed.contentHash,
      message: err instanceof Error ? err.message : 'Storage upload failed',
    };
  }
}

export async function downloadDataUriFromStorage(
  idToken: string,
  objectPath: string,
  fallbackMimeType = 'image/jpeg'
): Promise<string | null> {
  const bucket = FIREBASE_CONFIG.storageBucket;
  if (!bucket || !objectPath) return null;
  const url = `${STORAGE_API_BASE}/${encodeURIComponent(bucket)}/o/${encodeURIComponent(
    objectPath
  )}?alt=media`;
  try {
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { Authorization: `Firebase ${idToken}` },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type')?.split(';')[0].trim() || fallbackMimeType;
    const arr = await res.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > MAX_IMAGE_BYTES) return null;
    const base64 = Buffer.from(arr).toString('base64');
    return `data:${contentType};base64,${base64}`;
  } catch {
    return null;
  }
}

export async function deleteStorageObject(idToken: string, objectPath: string): Promise<void> {
  const bucket = FIREBASE_CONFIG.storageBucket;
  if (!bucket || !objectPath) return;
  const url = `${STORAGE_API_BASE}/${encodeURIComponent(bucket)}/o/${encodeURIComponent(
    objectPath
  )}`;
  try {
    await fetchWithTimeout(url, {
      method: 'DELETE',
      headers: { Authorization: `Firebase ${idToken}` },
    });
  } catch {
    // ignore cleanup failures
  }
}

export async function probeStorageBucket(idToken?: string): Promise<StorageBucketState> {
  const bucket = FIREBASE_CONFIG.storageBucket;
  if (!bucket) return 'not_enabled';
  const url = `${STORAGE_API_BASE}/${encodeURIComponent(bucket)}/o?maxResults=1`;
  try {
    const headers: Record<string, string> = {};
    if (idToken) headers.Authorization = `Firebase ${idToken}`;
    const res = await fetchWithTimeout(url, { method: 'GET', headers }, 5000);
    if (res.status === 404) return 'not_enabled';
    if (res.status === 200 || res.status === 401 || res.status === 403) return 'enabled';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}
