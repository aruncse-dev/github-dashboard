// Device lock. The token is never stored in readable form. It's saved only as AES-GCM ciphertext,
// encrypted with a key that this device's passkey derives (the WebAuthn PRF extension), and the
// passkey only does that after the phone's biometric or passcode check (user verification).
// Copying the browser's storage, or picking up the phone, gets nothing usable without that check.
// The decrypted token lives only in memory and is dropped again when the app locks.

import { storage } from './api';

const VAULT_KEY = 'gh_pr_vault_v1';
/** Which passkey to use, kept across sign-outs so signing in again reuses it (not secret). */
const PASSKEY_KEY = 'gh_pr_lock_v1';
const INFO = new TextEncoder().encode('PR Dashboard token key v1');

interface Vault { v: 1; cred: string; salt: string; iv: string; ct: string }
interface Passkey { cred: string; user: string }

export class LockError extends Error {
  constructor(message: string, readonly kind: 'cancelled' | 'unsupported' | 'failed') { super(message); }
}

const b64 = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64 = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));
const read = <T>(key: string): T | null => {
  try { return JSON.parse(storage.get(key) ?? 'null') as T | null; } catch { return null; }
};
/** Binds the ciphertext to this site, so a vault copied to another origin won't decrypt. */
const aad = () => new TextEncoder().encode(`${VAULT_KEY}|${location.origin}`);

export const hasVault = (): boolean => !!read<Vault>(VAULT_KEY)?.ct;
export const removeVault = (): void => storage.remove(VAULT_KEY);

/** False when this browser certainly can't do it; true when it can or might (checked for real on setup). */
export async function lockMaybeSupported(): Promise<boolean> {
  if (!window.isSecureContext || !window.PublicKeyCredential || !crypto.subtle) return false;
  const caps = await (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })
    .getClientCapabilities?.().catch(() => undefined);
  if (caps && caps['extension:prf'] === false) return false;
  return true;
}

function prfOutput(cred: PublicKeyCredential): ArrayBuffer | null {
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: BufferSource } } };
  const first = ext.prf?.results?.first;
  if (!first) return null;
  return first instanceof ArrayBuffer ? first : (first as ArrayBufferView).buffer.slice(0) as ArrayBuffer;
}

function asLockError(e: unknown): LockError {
  if (e instanceof LockError) return e;
  const name = (e as DOMException)?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return new LockError('The check was cancelled or timed out.', 'cancelled');
  if (name === 'NotSupportedError' || name === 'SecurityError') return new LockError('This browser can’t create a passkey for this site.', 'unsupported');
  return new LockError((e as Error)?.message || 'The device check failed.', 'failed');
}

/** One passkey check. Returns the PRF output for `salt`, only after biometric/passcode verification. */
async function verify(cred: string, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  let got: PublicKeyCredential | null;
  try {
    got = await navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        allowCredentials: [{ type: 'public-key', id: unb64(cred) }],
        userVerification: 'required',
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    }) as PublicKeyCredential | null;
  } catch (e) {
    throw asLockError(e);
  }
  if (!got) throw new LockError('The device check failed.', 'failed');
  if (!userVerified((got.response as AuthenticatorAssertionResponse).authenticatorData)) throw new LockError('Your phone didn’t confirm a fingerprint, face or passcode.', 'failed');
  const out = prfOutput(got);
  if (!out) throw new LockError('This passkey can’t protect data (no PRF support). Try a different browser or passkey provider.', 'unsupported');
  return out;
}

async function aesKey(prf: ArrayBuffer, usage: KeyUsage): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO },
    base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

/** User-verified flag (bit 2) of authenticator data, which follows the 32-byte RP ID hash. */
const userVerified = (authData: ArrayBuffer): boolean => !!(new Uint8Array(authData)[32] & 0x04);

/**
 * Creates the passkey and, where the browser supports it, gets the PRF output for `salt` in the
 * same prompt. Safari only allows a passkey prompt straight after a tap, so a second prompt here
 * would fail on iPhone; when no output comes back, the caller asks for one more tap instead.
 */
async function createPasskey(salt: Uint8Array<ArrayBuffer>): Promise<{ pk: Passkey; prf: ArrayBuffer | null }> {
  const known = read<Passkey>(PASSKEY_KEY);
  const user = known?.user ?? b64(random(16)); // same user id: the phone replaces the old passkey instead of adding another
  let cred: PublicKeyCredential | null;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'PR Dashboard' },
        user: { id: unb64(user), name: 'PR Dashboard lock', displayName: 'PR Dashboard (token lock)' },
        challenge: random(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    }) as PublicKeyCredential | null;
  } catch (e) {
    throw asLockError(e);
  }
  if (!cred) throw new LockError('The passkey wasn’t created.', 'failed');
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  if (ext.prf?.enabled === false) {
    throw new LockError('This passkey provider can’t protect data (no PRF support). Try your phone’s built-in passkeys, or another browser.', 'unsupported');
  }
  const pk = { cred: b64(cred.rawId), user };
  storage.set(PASSKEY_KEY, JSON.stringify(pk));
  // Use the output only if this prompt provably included the biometric/passcode check.
  const res = cred.response as AuthenticatorAttestationResponse;
  const verified = typeof res.getAuthenticatorData === 'function' && userVerified(res.getAuthenticatorData());
  return { pk, prf: verified ? prfOutput(cred) : null };
}

/**
 * Encrypts the token under this device's passkey and saves only the ciphertext.
 * Reuses the passkey from an earlier sign-in when there is one; otherwise creates it.
 * Returns 'confirm' when the new passkey needs one more tap (one more check) to finish.
 */
export async function lockToken(token: string, newPasskey = false): Promise<'done' | 'confirm'> {
  const salt = random(32);
  const known = newPasskey ? null : read<Passkey>(PASSKEY_KEY);
  let cred: string;
  let prf: ArrayBuffer | null;
  if (known) {
    cred = known.cred;
    prf = await verify(cred, salt); // if this passkey is gone, the screen offers "Use a new passkey"
  } else {
    const made = await createPasskey(salt);
    cred = made.pk.cred;
    prf = made.prf;
    if (!prf) return 'confirm';
  }
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad() },
    await aesKey(prf, 'encrypt'), new TextEncoder().encode(token));
  const vault: Vault = { v: 1, cred, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  storage.set(VAULT_KEY, JSON.stringify(vault));
  if (!hasVault()) throw new LockError('This browser didn’t let the app save data.', 'unsupported');
  return 'done';
}

/** Asks for the biometric/passcode check and returns the decrypted token. */
export async function unlockToken(): Promise<string> {
  const vault = read<Vault>(VAULT_KEY);
  if (!vault) throw new LockError('Nothing is saved on this device.', 'failed');
  const prf = await verify(vault.cred, unb64(vault.salt));
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.iv), additionalData: aad() },
      await aesKey(prf, 'decrypt'), unb64(vault.ct));
    return new TextDecoder().decode(pt);
  } catch {
    throw new LockError('The saved token couldn’t be decrypted with this passkey. Sign in again.', 'failed');
  }
}
