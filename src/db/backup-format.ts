import { DomainError } from '../domain/errors.ts';
import { sha256Hex } from './audit.ts';

/**
 * Single-file encrypted backup:
 *   "CVBK" | version (1 byte) | header length (uint32 BE) | header JSON | AES-GCM ciphertext
 * The header is authenticated as AES-GCM additional data, so it cannot be altered either.
 * Key = PBKDF2-HMAC-SHA256(passphrase, salt, 600 000 iterations) → AES-256-GCM.
 */
export interface BackupHeader {
  format: 'chemistvoice-backup';
  version: 1;
  createdAt: string;
  appVersion: string;
  schemaVersion: number;
  dbBytes: number;
  dbSha256: string;
  auditHead: { count: number; hash: string };
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
}

const MAGIC = [0x43, 0x56, 0x42, 0x4b]; // "CVBK"
const FORMAT_VERSION = 1;
export const KDF_ITERATIONS = 600_000;

const b64 = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function validatePassphrase(p: string): void {
  if (p.length < 8) throw new DomainError('VALIDATION', 'Use a backup passphrase of at least 8 characters');
}

export async function encryptBackup(
  db: Uint8Array,
  meta: { appVersion: string; schemaVersion: number; auditHead: { count: number; hash: string }; createdAt: string },
  passphrase: string,
  iterations = KDF_ITERATIONS,
): Promise<Uint8Array> {
  validatePassphrase(passphrase);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header: BackupHeader = {
    format: 'chemistvoice-backup',
    version: 1,
    createdAt: meta.createdAt,
    appVersion: meta.appVersion,
    schemaVersion: meta.schemaVersion,
    dbBytes: db.byteLength,
    dbSha256: sha256Hex(db),
    auditHead: meta.auditHead,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) },
    cipher: { name: 'AES-GCM', iv: b64(iv) },
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const key = await deriveKey(passphrase, salt, iterations);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: headerBytes as BufferSource }, key, db as BufferSource),
  );
  const out = new Uint8Array(4 + 1 + 4 + headerBytes.byteLength + cipher.byteLength);
  out.set(MAGIC, 0);
  out[4] = FORMAT_VERSION;
  new DataView(out.buffer).setUint32(5, headerBytes.byteLength, false);
  out.set(headerBytes, 9);
  out.set(cipher, 9 + headerBytes.byteLength);
  return out;
}

export function readBackupHeader(file: Uint8Array): { header: BackupHeader; headerBytes: Uint8Array; cipher: Uint8Array } {
  if (file.byteLength < 9 || MAGIC.some((m, i) => file[i] !== m)) {
    throw new DomainError('BACKUP_INVALID', 'This is not a ChemistVoice backup file');
  }
  if (file[4] !== FORMAT_VERSION) throw new DomainError('BACKUP_INVALID', `Unsupported backup format version ${file[4]}`);
  const len = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint32(5, false);
  if (len > 64 * 1024 || 9 + len > file.byteLength) throw new DomainError('BACKUP_INVALID', 'Backup header is damaged');
  const headerBytes = file.slice(9, 9 + len);
  let header: BackupHeader;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes)) as BackupHeader;
  } catch {
    throw new DomainError('BACKUP_INVALID', 'Backup header is damaged');
  }
  if (header.format !== 'chemistvoice-backup' || header.kdf?.name !== 'PBKDF2' || header.cipher?.name !== 'AES-GCM') {
    throw new DomainError('BACKUP_INVALID', 'Backup header is not recognised');
  }
  return { header, headerBytes, cipher: file.slice(9 + len) };
}

export async function decryptBackup(file: Uint8Array, passphrase: string): Promise<{ header: BackupHeader; db: Uint8Array }> {
  const { header, headerBytes, cipher } = readBackupHeader(file);
  const key = await deriveKey(passphrase, unb64(header.kdf.salt), header.kdf.iterations);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: unb64(header.cipher.iv) as BufferSource, additionalData: headerBytes as BufferSource },
        key,
        cipher as BufferSource,
      ),
    );
  } catch {
    throw new DomainError('BACKUP_WRONG_PASSPHRASE', 'Wrong passphrase, or the backup file was modified');
  }
  if (plain.byteLength !== header.dbBytes || sha256Hex(plain) !== header.dbSha256) {
    throw new DomainError('BACKUP_INVALID', 'Backup content does not match its checksum');
  }
  return { header, db: plain };
}

export function backupFileName(shopName: string, createdAt: string): string {
  const safe = shopName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'shop';
  return `chemistvoice-${safe}-${createdAt.slice(0, 16).replace(/[:T]/g, '-')}.cvbackup`;
}
