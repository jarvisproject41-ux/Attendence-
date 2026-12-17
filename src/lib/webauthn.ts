import { apiRequest } from './api.ts';

type WebAuthnPolicyFeature = 'publickey-credentials-create' | 'publickey-credentials-get';

interface DocumentWithPermissionsPolicy extends Document {
  permissionsPolicy?: {
    allowsFeature?: (feature: string, origin?: string) => boolean;
  };
  featurePolicy?: {
    allowsFeature?: (feature: string, origin?: string) => boolean;
  };
}

export interface PasskeyStatus {
  supported: boolean;
  secureContext: boolean;
  inIframe: boolean;
  createAllowed: boolean;
  getAllowed: boolean;
  createBlockedReason: string | null;
  getBlockedReason: string | null;
}

// Remember runtime Permissions Policy denials in this document so we never
// repeatedly invoke navigator.credentials.create() or .get() once blocked.
let policyCreateBlocked = false;
let policyGetBlocked = false;

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let str = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    str += String.fromCharCode(bytes[i]);
  }
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function checkDocumentPolicyFeature(feature: WebAuthnPolicyFeature): boolean | null {
  if (typeof document === 'undefined') return null;
  const doc = document as DocumentWithPermissionsPolicy;
  try {
    if (typeof doc.permissionsPolicy?.allowsFeature === 'function') {
      return doc.permissionsPolicy.allowsFeature(feature);
    }
    if (typeof doc.featurePolicy?.allowsFeature === 'function') {
      return doc.featurePolicy.allowsFeature(feature);
    }
  } catch {
    return null;
  }
  return null;
}

function buildPolicyBlockedMessage(
  feature: WebAuthnPolicyFeature,
  inIframe: boolean
): string {
  const action = feature === 'publickey-credentials-create' ? 'Passkey enrollment' : 'Passkey sign-in';
  if (inIframe) {
    return `${action} is unavailable in this embedded preview because the hosting frame disables '${feature}'. Open this portal directly on its HTTPS URL or configure the iframe with allow="${feature} *" when deploying.`;
  }
  return `${action} is disabled by the current document's Permissions-Policy ('${feature}'). Allow '${feature}' on your HTTPS deployment to enable passkeys.`;
}

function isPermissionsPolicyError(err: unknown, feature: WebAuthnPolicyFeature): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes(feature) ||
    msg.includes('not enabled in this document') ||
    msg.includes('permissions policy') ||
    msg.includes('feature policy')
  );
}

function formatWebAuthnError(err: unknown, feature: WebAuthnPolicyFeature): Error {
  const inIframe = isEmbeddedFrame();
  if (isPermissionsPolicyError(err, feature)) {
    if (feature === 'publickey-credentials-create') {
      policyCreateBlocked = true;
    } else {
      policyGetBlocked = true;
    }
    return new Error(buildPolicyBlockedMessage(feature, inIframe));
  }

  if (err instanceof DOMException) {
    switch (err.name) {
      case 'NotAllowedError':
        return new Error(
          feature === 'publickey-credentials-create'
            ? 'Passkey registration was cancelled, timed out, or blocked by the browser.'
            : 'Passkey sign-in was cancelled, timed out, or blocked by the browser.'
        );
      case 'SecurityError':
        return new Error(
          'Passkeys require a valid HTTPS domain matching the server WebAuthn Relying Party configuration.'
        );
      case 'InvalidStateError':
        return new Error('This device passkey is already registered for your account.');
      case 'NotSupportedError':
        return new Error('This device or browser does not support the requested passkey algorithm.');
      default:
        return new Error(err.message || 'Passkey operation failed.');
    }
  }

  return err instanceof Error ? err : new Error('Passkey operation failed.');
}

export function isPasskeySupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials !== 'undefined' &&
    typeof navigator.credentials.create === 'function' &&
    typeof navigator.credentials.get === 'function'
  );
}

export function getPasskeyStatus(): PasskeyStatus {
  const supported = isPasskeySupported();
  const secureContext = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  const inIframe = isEmbeddedFrame();

  if (!supported) {
    const reason = 'WebAuthn passkeys are not supported in this browser.';
    return {
      supported: false,
      secureContext,
      inIframe,
      createAllowed: false,
      getAllowed: false,
      createBlockedReason: reason,
      getBlockedReason: reason,
    };
  }

  if (!secureContext) {
    const reason = 'Passkeys require a secure HTTPS connection (or localhost).';
    return {
      supported: true,
      secureContext: false,
      inIframe,
      createAllowed: false,
      getAllowed: false,
      createBlockedReason: reason,
      getBlockedReason: reason,
    };
  }

  const createPolicy = checkDocumentPolicyFeature('publickey-credentials-create');
  const getPolicy = checkDocumentPolicyFeature('publickey-credentials-get');

  const createBlocked = createPolicy === false || policyCreateBlocked;
  const getBlocked = getPolicy === false || policyGetBlocked;

  return {
    supported: true,
    secureContext: true,
    inIframe,
    createAllowed: !createBlocked,
    getAllowed: !getBlocked,
    createBlockedReason: createBlocked
      ? buildPolicyBlockedMessage('publickey-credentials-create', inIframe)
      : null,
    getBlockedReason: getBlocked
      ? buildPolicyBlockedMessage('publickey-credentials-get', inIframe)
      : null,
  };
}

export async function enrollDevicePasskey(label: string) {
  const status = getPasskeyStatus();
  if (!status.createAllowed) {
    throw new Error(
      status.createBlockedReason || 'Device passkey enrollment is unavailable in this environment.'
    );
  }

  const challengeData = await apiRequest<{
    challengeId: string;
    challenge: string;
    rp?: { id?: string; name: string };
    user: { id: string; name: string; displayName: string };
    excludeCredentials?: Array<{ id: string; type: 'public-key' }>;
  }>('/api/auth/passkey/register-challenge', { method: 'POST' });

  let credential: PublicKeyCredential | null = null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        challenge: base64UrlToUint8Array(challengeData.challenge) as BufferSource,
        rp: {
          id: challengeData.rp?.id || window.location.hostname,
          name: challengeData.rp?.name || 'Institute Portal',
        },
        user: {
          id: base64UrlToUint8Array(challengeData.user.id) as BufferSource,
          name: challengeData.user.name,
          displayName: challengeData.user.displayName,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        excludeCredentials: (challengeData.excludeCredentials || []).map((c) => ({
          id: base64UrlToUint8Array(c.id) as BufferSource,
          type: 'public-key',
        })),
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'preferred',
          residentKey: 'preferred',
        },
        timeout: 60000,
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw formatWebAuthnError(err, 'publickey-credentials-create');
  }

  if (!credential) {
    throw new Error('Passkey creation was cancelled.');
  }

  const response = credential.response as AuthenticatorAttestationResponse;
  return apiRequest<{
    passkeys: Array<{ id: string; label: string; createdAt: string }>;
  }>('/api/auth/passkey/register', {
    method: 'POST',
    body: JSON.stringify({
      challengeId: challengeData.challengeId,
      credentialId: arrayBufferToBase64Url(credential.rawId),
      clientDataJSON: arrayBufferToBase64Url(response.clientDataJSON),
      publicKey: arrayBufferToBase64Url(response.attestationObject),
      label,
    }),
  });
}

export async function signInWithDevicePasskey(
  email: string,
  expectedRole?: 'teacher' | 'student' | 'admin'
) {
  const status = getPasskeyStatus();
  if (!status.getAllowed) {
    throw new Error(
      status.getBlockedReason || 'Device passkey sign-in is unavailable in this environment.'
    );
  }

  const challengeData = await apiRequest<{
    challengeId: string;
    challenge: string;
    rpId?: string;
    allowCredentials: Array<{ id: string; type: 'public-key' }>;
  }>('/api/auth/passkey/login-challenge', {
    method: 'POST',
    body: JSON.stringify({
      email,
      ...(expectedRole ? { expectedRole } : {}),
    }),
  });

  let assertion: PublicKeyCredential | null = null;
  try {
    assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: base64UrlToUint8Array(challengeData.challenge) as BufferSource,
        rpId: challengeData.rpId || window.location.hostname,
        allowCredentials: challengeData.allowCredentials.map((c) => ({
          id: base64UrlToUint8Array(c.id) as BufferSource,
          type: 'public-key',
        })),
        userVerification: 'preferred',
        timeout: 60000,
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw formatWebAuthnError(err, 'publickey-credentials-get');
  }

  if (!assertion) {
    throw new Error('Passkey authentication was cancelled.');
  }

  const response = assertion.response as AuthenticatorAssertionResponse;
  return apiRequest<{ token: string; user: unknown }>('/api/auth/passkey/verify', {
    method: 'POST',
    body: JSON.stringify({
      challengeId: challengeData.challengeId,
      credentialId: arrayBufferToBase64Url(assertion.rawId),
      clientDataJSON: arrayBufferToBase64Url(response.clientDataJSON),
      authenticatorData: arrayBufferToBase64Url(response.authenticatorData),
      signature: arrayBufferToBase64Url(response.signature),
    }),
  });
}
