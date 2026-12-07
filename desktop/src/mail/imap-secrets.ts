// Encrypted mode-0600 local secret store for IMAP + SMTP credentials on BuildTrack Local Companion.
// Stored separately from Gmail OAuth tokens (userData/imap-credentials.json) and never synced to Supabase.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import type { MailProviderPreset } from '../../../src/desktop';
import type { SecretCryptoAdapter } from './oauth';

export interface ImapCredentials {
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  username: string;
  password: string;
  preset?: MailProviderPreset;
}

export interface ImapSecretStore {
  readonly path: string;
  load(): ImapCredentials | null;
  save(data: ImapCredentials): void;
  delete(): void;
}

interface EncryptedEnvelope {
  v: 1;
  encrypted: true;
  encoding: 'base64' | 'utf8';
  payload: string;
}

const VALID_PRESETS = new Set<string>(['gmail', 'fastmail', 'icloud', 'custom']);

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<EncryptedEnvelope>;
  return (
    obj.v === 1 &&
    obj.encrypted === true &&
    (obj.encoding === 'base64' || obj.encoding === 'utf8') &&
    typeof obj.payload === 'string'
  );
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && dirPath !== resolve(tmpdir()) && dirPath !== '/') {
    chmodSync(dirPath, 0o700);
  }
}

function validateImapCredentials(value: unknown): ImapCredentials {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Corrupt IMAP credential store contents.');
  }
  const obj = value as Partial<ImapCredentials>;
  if (
    typeof obj.email !== 'string' ||
    typeof obj.imapHost !== 'string' ||
    typeof obj.imapPort !== 'number' ||
    typeof obj.imapSecure !== 'boolean' ||
    typeof obj.smtpHost !== 'string' ||
    typeof obj.smtpPort !== 'number' ||
    typeof obj.smtpSecure !== 'boolean' ||
    typeof obj.username !== 'string' ||
    typeof obj.password !== 'string'
  ) {
    throw new Error('Corrupt IMAP credential store fields.');
  }
  const preset =
    typeof obj.preset === 'string' && VALID_PRESETS.has(obj.preset)
      ? (obj.preset as MailProviderPreset)
      : undefined;
  return {
    email: obj.email,
    imapHost: obj.imapHost,
    imapPort: obj.imapPort,
    imapSecure: obj.imapSecure,
    smtpHost: obj.smtpHost,
    smtpPort: obj.smtpPort,
    smtpSecure: obj.smtpSecure,
    username: obj.username,
    password: obj.password,
    ...(preset ? { preset } : {}),
  };
}

/**
 * Persists IMAP + SMTP credentials locally in a mode-0600 file inside a mode-0700 directory.
 * When a `cryptoAdapter` (such as Electron `safeStorage`) is supplied, the JSON payload is
 * encrypted before writing to disk. Never log or expose the raw password over IPC.
 */
export function createImapSecretStore(
  filePath: string,
  cryptoAdapter?: SecretCryptoAdapter,
): ImapSecretStore {
  const resolved = resolve(filePath);
  const parentDir = dirname(resolved);

  return {
    path: resolved,

    load(): ImapCredentials | null {
      if (!existsSync(resolved)) return null;
      const rawText = readFileSync(resolved, 'utf8').trim();
      if (!rawText) return null;
      const parsed: unknown = JSON.parse(rawText);
      if (isEncryptedEnvelope(parsed)) {
        if (!cryptoAdapter) {
          throw new Error('IMAP credential store is encrypted but no decrypt adapter was provided.');
        }
        const cipherInput =
          parsed.encoding === 'base64' ? Buffer.from(parsed.payload, 'base64') : parsed.payload;
        const plaintext = cryptoAdapter.decrypt(cipherInput);
        return validateImapCredentials(JSON.parse(plaintext));
      }
      return validateImapCredentials(parsed);
    },

    save(data: ImapCredentials): void {
      ensurePrivateDir(parentDir);
      const serialized = JSON.stringify(data);
      let diskContent: string;
      if (cryptoAdapter) {
        const encrypted = cryptoAdapter.encrypt(serialized);
        const envelope: EncryptedEnvelope = Buffer.isBuffer(encrypted)
          ? { v: 1, encrypted: true, encoding: 'base64', payload: encrypted.toString('base64') }
          : { v: 1, encrypted: true, encoding: 'utf8', payload: encrypted };
        diskContent = `${JSON.stringify(envelope)}\n`;
      } else {
        diskContent = `${JSON.stringify(data, null, 2)}\n`;
      }

      const tmpPath = `${resolved}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
      try {
        writeFileSync(tmpPath, diskContent, { mode: 0o600, encoding: 'utf8' });
        if (process.platform !== 'win32') chmodSync(tmpPath, 0o600);
        renameSync(tmpPath, resolved);
        if (process.platform !== 'win32') chmodSync(resolved, 0o600);
      } catch (err) {
        rmSync(tmpPath, { force: true });
        throw err;
      }
    },

    delete(): void {
      rmSync(resolved, { force: true });
    },
  };
}
