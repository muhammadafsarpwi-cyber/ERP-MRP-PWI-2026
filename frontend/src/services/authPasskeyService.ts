import axios from 'axios';
import apiService, { API_BASE_URL } from './api';

/** A registered device as listed by the server. */
export interface RegisteredPasskey {
  id: string;
  credentialId: string;
  deviceLabel: string;
  lastUsedAt: string | null;
  createdAt: string;
}

/**
 * Card details kept on the device for the Quick Shift switcher. Nothing here
 * can sign anyone in: the private key stays in the phone's secure hardware.
 */
export interface DeviceEnrollment {
  userId: string;
  fullName: string;
  roleName: string | null;
  departmentName: string | null;
  credentialId: string;
  deviceLabel: string;
}

export interface PasskeySession {
  token: string;
  refreshToken: string;
  user: any;
}

export interface PasskeySupport {
  supported: boolean;
  /** Short reason to show when fingerprint login cannot work here. */
  reason: string | null;
}

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

export function getPasskeySupport(): PasskeySupport {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    return { supported: false, reason: 'Fingerprint login requires HTTPS' };
  }
  if (typeof window.PublicKeyCredential === 'undefined' || !navigator.credentials) {
    return { supported: false, reason: 'This browser does not support fingerprint login' };
  }
  return { supported: true, reason: null };
}

// ---------------------------------------------------------------------------
// Enrolled users on this device
// ---------------------------------------------------------------------------

const ENROLLMENTS_KEY = 'pwi_passkey_enrollments';

export function getDeviceEnrollments(): DeviceEnrollment[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(ENROLLMENTS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((e) => e?.userId && e?.credentialId && e?.fullName) : [];
  } catch {
    return [];
  }
}

function writeEnrollments(enrollments: DeviceEnrollment[]): void {
  try {
    localStorage.setItem(ENROLLMENTS_KEY, JSON.stringify(enrollments));
  } catch {
    /* private mode: the universal passkey button still works */
  }
}

/** One card per user. An existing card keeps its position, so cards never jump around. */
function saveDeviceEnrollment(enrollment: DeviceEnrollment): void {
  const current = getDeviceEnrollments();
  const exists = current.some((e) => e.userId === enrollment.userId);
  writeEnrollments(
    exists ? current.map((e) => (e.userId === enrollment.userId ? enrollment : e)) : [...current, enrollment],
  );
}

export function removeDeviceEnrollment(credentialId: string): void {
  writeEnrollments(getDeviceEnrollments().filter((e) => e.credentialId !== credentialId));
}

// ---------------------------------------------------------------------------
// WebAuthn JSON <-> binary
// ---------------------------------------------------------------------------

function toBuffer(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function toBase64Url(buffer: ArrayBuffer): string {
  let binary = '';
  new Uint8Array(buffer).forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const toDescriptors = (list?: any[]): PublicKeyCredentialDescriptor[] =>
  (list || []).map((item) => ({ ...item, id: toBuffer(item.id) }));

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

/**
 * Show the phone's fingerprint prompt and sign in. With an enrollment only that
 * user's key is accepted; without one the phone offers any passkey it holds.
 *
 * Uses axios directly: these calls are public, and the shared client would try
 * to refresh a leftover expired token first and reload the login page.
 */
export async function signInWithPasskey(enrollment?: DeviceEnrollment): Promise<PasskeySession> {
  const { data: optionsResponse } = await axios.post(
    `${API_BASE_URL}/auth/passkeys/login/options`,
    enrollment ? { userId: enrollment.userId, credentialIds: [enrollment.credentialId] } : {},
  );
  const options = optionsResponse.data;

  const credential = (await navigator.credentials.get({
    publicKey: {
      ...options,
      challenge: toBuffer(options.challenge),
      allowCredentials: toDescriptors(options.allowCredentials),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No fingerprint response was received. Please try again.');

  const response = credential.response as AuthenticatorAssertionResponse;
  const { data: session } = await axios.post<PasskeySession>(`${API_BASE_URL}/auth/passkeys/login/verify`, {
    credential: {
      id: credential.id,
      rawId: toBase64Url(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
      clientExtensionResults: credential.getClientExtensionResults(),
      response: {
        clientDataJSON: toBase64Url(response.clientDataJSON),
        authenticatorData: toBase64Url(response.authenticatorData),
        signature: toBase64Url(response.signature),
        userHandle: response.userHandle ? toBase64Url(response.userHandle) : undefined,
      },
    },
  });

  // A key held by this device whose card is missing (browser data was cleared):
  // bring the Quick Shift card back.
  const user = session.user;
  const isKnown = getDeviceEnrollments().some((e) => e.userId === user?.id);
  if (!isKnown && user?.id && credential.authenticatorAttachment === 'platform') {
    saveDeviceEnrollment({
      userId: user.id,
      fullName: user.displayName || user.email,
      roleName: null,
      departmentName: null,
      credentialId: credential.id,
      deviceLabel: 'This device',
    });
  }
  return session;
}

/** True when the server no longer knows this credential, so its card is useless. */
export function isPasskeyNotRegistered(err: any): boolean {
  return err?.response?.data?.code === 'PASSKEY_NOT_REGISTERED';
}

// ---------------------------------------------------------------------------
// Device manager (signed-in user)
// ---------------------------------------------------------------------------

export async function registerThisDevice(deviceLabel?: string): Promise<void> {
  const { data: options } = await apiService.post<{ data: any }>('/auth/passkeys/register/options');

  const credential = (await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: toBuffer(options.challenge),
      user: { ...options.user, id: toBuffer(options.user.id) },
      excludeCredentials: toDescriptors(options.excludeCredentials),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No fingerprint response was received. Please try again.');

  const response = credential.response as AuthenticatorAttestationResponse;
  const { data } = await apiService.post<{ data: { enrollment: DeviceEnrollment } }>(
    '/auth/passkeys/register/verify',
    {
      deviceLabel: deviceLabel?.trim() || undefined,
      credential: {
        id: credential.id,
        rawId: toBase64Url(credential.rawId),
        type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
        clientExtensionResults: credential.getClientExtensionResults(),
        response: {
          clientDataJSON: toBase64Url(response.clientDataJSON),
          attestationObject: toBase64Url(response.attestationObject),
          transports: response.getTransports?.() ?? [],
        },
      },
    },
  );
  saveDeviceEnrollment(data.enrollment);
}

/** The user's registered devices. Also drops this device's card if its key was removed elsewhere. */
export async function listPasskeys(userId?: string): Promise<RegisteredPasskey[]> {
  const { data } = await apiService.get<{ data: RegisteredPasskey[] }>('/auth/passkeys');
  const passkeys = Array.isArray(data) ? data : [];
  const registered = new Set(passkeys.map((p) => p.credentialId));
  getDeviceEnrollments()
    .filter((e) => e.userId === userId && !registered.has(e.credentialId))
    .forEach((e) => removeDeviceEnrollment(e.credentialId));
  return passkeys;
}

export async function revokePasskey(passkey: RegisteredPasskey): Promise<void> {
  await apiService.delete(`/auth/passkeys/${passkey.id}`);
  removeDeviceEnrollment(passkey.credentialId);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function describePasskeyError(err: any): string {
  switch (err?.name) {
    case 'NotAllowedError':
      return 'The fingerprint check was cancelled or timed out. Please try again.';
    case 'InvalidStateError':
      return 'This device already holds your fingerprint login. Sign out and use "Sign in with Fingerprint / Passkey" to bring back its card.';
    case 'SecurityError':
      return 'Fingerprint login is not enabled for this web address.';
    case 'NotSupportedError':
      return 'This device does not support fingerprint login.';
    default:
  }
  if (err?.response) {
    const message = err.response.data?.message;
    return (Array.isArray(message) ? message[0] : message) || 'Fingerprint login failed. Please try again.';
  }
  if (err?.isAxiosError) {
    return 'Unable to reach the ERP server. Please check your connection and try again.';
  }
  return err?.message || 'Fingerprint login failed. Please try again.';
}
