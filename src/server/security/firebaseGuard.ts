import type { DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../../firebase-applet-config.json' with { type: 'json' };
import { adminAuth } from '../../lib/firebase-admin.ts';

export interface FirebaseVerificationResult {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  decoded: DecodedIdToken;
}

/**
 * Verifies a Firebase Auth ID token for either Google Sign-In or direct
 * Firebase-backed API requests, validating project audience and email status.
 */
export async function verifyFirebaseTokenSafely(
  idToken: string,
  options: { requireVerifiedEmail?: boolean; checkRevoked?: boolean } = {}
): Promise<FirebaseVerificationResult> {
  const { requireVerifiedEmail = true, checkRevoked = false } = options;
  const decoded = await adminAuth.verifyIdToken(idToken, checkRevoked);

  const expectedProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId;
  if (expectedProjectId && decoded.aud && decoded.aud !== expectedProjectId) {
    throw new Error('Firebase token audience mismatch');
  }

  const email = decoded.email ? decoded.email.trim().toLowerCase() : null;
  const emailVerified = Boolean(decoded.email_verified);
  if (requireVerifiedEmail && email && !emailVerified) {
    throw new Error('Firebase account email is not verified');
  }

  return {
    uid: decoded.uid,
    email,
    emailVerified,
    name: typeof decoded.name === 'string' ? decoded.name.trim() : null,
    decoded,
  };
}
