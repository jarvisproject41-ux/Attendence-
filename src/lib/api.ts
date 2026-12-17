import { getFreshFirebaseIdToken, getGoogleAccessToken } from './firebase.ts';

let memorySessionToken: string | null = null;

export function setMemorySessionToken(token: string | null) {
  memorySessionToken = token;
}

export function getMemorySessionToken(): string | null {
  return memorySessionToken;
}

export class ApiError extends Error {
  status: number;
  data?: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { includeGoogleToken?: boolean } = {}
): Promise<T> {
  const { includeGoogleToken, headers: customHeaders, ...rest } = options;
  const headers = new Headers(customHeaders);

  if (!headers.has('Content-Type') && rest.body && typeof rest.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'DataPilot');

  if (memorySessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memorySessionToken}`);
  }

  if (includeGoogleToken) {
    const googleToken = getGoogleAccessToken();
    if (googleToken) {
      headers.set('X-Google-Access-Token', googleToken);
    }
  }

  if (
    path.startsWith('/api/') &&
    path !== '/api/auth/logout' &&
    !headers.has('X-Firebase-Id-Token')
  ) {
    const firebaseToken = await getFreshFirebaseIdToken();
    if (firebaseToken) {
      headers.set('X-Firebase-Id-Token', firebaseToken);
    }
  }

  const res = await fetch(path, {
    ...rest,
    headers,
    credentials: 'include',
  });

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const data = isJson ? await res.json() : await res.text();

  if (!res.ok) {
    const message =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: string }).error)
        : `Request failed (${res.status})`;
    throw new ApiError(message, res.status, data);
  }

  if (!isJson && path.startsWith('/api/')) {
    throw new ApiError('Unexpected server response. Please try again.', res.status);
  }

  return data as T;
}
