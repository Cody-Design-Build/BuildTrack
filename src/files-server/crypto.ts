// The Files server's two uses of FILES_TOKEN_KEY, which only the server holds (a Vercel setting):
//
// - sealing the Dropbox refresh token before it is stored in file_connections: AES-256-GCM, with
//   the company and provider bound in as associated data, so a value copied into another company's
//   row does not open there. `key_id` beside it is a short hash of the key that sealed it, so a row
//   sealed with FILES_TOKEN_KEY_PREVIOUS still opens while keys are rotated;
// - signing the OAuth `state`, with a key derived from it for that purpose alone (HKDF), so the
//   two uses never share key material.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Key { id: string; bytes: Buffer }
/** `current` seals and signs; every key in `all` opens and verifies. */
export interface Keyring { current: Key; all: Key[] }

/** `fix`: `server` when whoever runs BuildTrack must set the right key; `reconnect` when no key will open the row. */
export class KeyProblem extends Error {
  constructor(message: string, readonly fix: 'server' | 'reconnect' = 'server') {
    super(message);
  }
}

/** 32 random bytes, written as base64 (`openssl rand -base64 32`) or hex (`openssl rand -hex 32`). */
function parseKey(name: string, raw: string): Key {
  const text = raw.trim();
  const bytes = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  if (bytes.length !== 32 || (!/^[0-9a-f]{64}$/i.test(text) && !/^[A-Za-z0-9+/_-]{43}=?$/.test(text))) {
    throw new KeyProblem(`${name} must be 32 random bytes, written as base64 or hex (make one with: openssl rand -base64 32).`);
  }
  return { id: createHash('sha256').update('buildtrack-files-key:').update(bytes).digest('hex').slice(0, 12), bytes };
}

export function keyring(current: string, previous?: string): Keyring {
  const key = parseKey('FILES_TOKEN_KEY', current);
  const all = previous?.trim() ? [key, parseKey('FILES_TOKEN_KEY_PREVIOUS', previous)] : [key];
  return { current: key, all };
}

const aad = (company: string, provider: string) => Buffer.from(`buildtrack-files:${company}:${provider}`);

/** The refresh token as stored: `<iv>.<ciphertext>.<tag>` in base64url, and the id of the key that sealed it. */
export function seal(ring: Keyring, company: string, provider: string, plain: string): { sealed: string; keyId: string } {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', ring.current.bytes, iv);
  c.setAAD(aad(company, provider));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { sealed: [iv, ct, c.getAuthTag()].map((b) => b.toString('base64url')).join('.'), keyId: ring.current.id };
}

/** Opens a stored token. Throws when no key has that id, or when the value was changed or belongs to another company. */
export function open(ring: Keyring, company: string, provider: string, sealed: string, keyId: string): string {
  const key = ring.all.find((k) => k.id === keyId);
  if (!key) throw new KeyProblem('The Dropbox connection was saved with an encryption key this server no longer has. Whoever runs BuildTrack sets that key again as FILES_TOKEN_KEY, or as FILES_TOKEN_KEY_PREVIOUS (docs/files.md). If the key is lost, disconnect and connect again.');
  const [iv, ct, tag] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
  try {
    const d = createDecipheriv('aes-256-gcm', key.bytes, iv);
    d.setAAD(aad(company, provider));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch {
    throw new KeyProblem('The stored Dropbox connection does not open with this server\'s key. Disconnect and connect again.', 'reconnect');
  }
}

// ---------- The OAuth state ----------

/**
 * What the state carries: the company and the person who started connecting, the redirect address
 * Dropbox must send them back to, the connection row's `updated_at` when they started (empty with
 * no row), a random nonce, and when it stops working.
 */
export interface StatePayload { c: string; u: string; r: string; v: string; n: string; e: number }

const stateKey = (k: Key) => Buffer.from(hkdfSync('sha256', k.bytes, Buffer.alloc(0), 'buildtrack-files oauth state', 32));
const mac = (k: Key, body: string) => createHmac('sha256', stateKey(k)).update(body).digest();

export function signState(ring: Keyring, payload: Omit<StatePayload, 'n'>): string {
  const body = Buffer.from(JSON.stringify({ ...payload, n: randomBytes(16).toString('base64url') })).toString('base64url');
  return `${body}.${mac(ring.current, body).toString('base64url')}`;
}

/** The payload of a state this server signed, or undefined for anything else. Expiry and binding are the caller's to check. */
export function readState(ring: Keyring, state: string): StatePayload | undefined {
  const [body, sig, extra] = state.split('.');
  if (!body || !sig || extra !== undefined) return undefined;
  const given = Buffer.from(sig, 'base64url');
  const signed = ring.all.some((k) => {
    const want = mac(k, body);
    return want.length === given.length && timingSafeEqual(want, given);
  });
  if (!signed) return undefined;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StatePayload;
  } catch {
    return undefined;
  }
}
