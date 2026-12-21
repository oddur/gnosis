import {
  ShareCryptoError,
  decryptPayload,
  encryptPayload,
  fromBase64Url,
  isShareEnvelope,
  parseShareFragment,
  toBase64Url,
  type ShareEnvelope,
} from './share-crypto';

/**
 * Passphrase encryption for an exported explanation file (Export as HTML › Encrypt).
 *
 * A key is derived from the passphrase with PBKDF2-SHA256 over a random 16-byte salt, and the snapshot is sealed with
 * it in share-crypto's envelope: JSON, gzipped, then AES-256-GCM under a random IV. There is no second cipher path;
 * this module only adds the KDF and the file's outer record. Everything in the snapshot (title, repository, file
 * names, code and prose) is inside the ciphertext. Only the format marker, its version and the KDF's parameters are in
 * the clear.
 *
 * WebCrypto and CompressionStream only, so the same code runs in the main process (src/explanation-export.ts), in the
 * exported file's reader in any browser (src/explanation-reader.tsx), and under Node in tests.
 */

/** The outer record's marker: a reader that sees it asks for a passphrase. */
export const ENCRYPTED_EXPORT_FORMAT = 'gnosis-explanation-encrypted';
/** The outer record's version. A reader refuses any other, so a later format can change the KDF or anything else. */
export const ENCRYPTED_EXPORT_VERSION = 1;
/** PBKDF2's work factor for a new file (OWASP's 2023 figure for PBKDF2-HMAC-SHA256). */
export const DEFAULT_PBKDF2_ITERATIONS: number = 600_000;
/** The most a file may ask for: a hostile file cannot keep a reader's tab busy for minutes. */
export const MAX_PBKDF2_ITERATIONS = 10_000_000;
export const SALT_BYTES = 16;

export interface EncryptedExportKdf {
  name: 'PBKDF2';
  hash: 'SHA-256';
  iterations: number;
  /** base64url, 16 bytes. */
  salt: string;
}

/** What an encrypted file holds in its data slot (lib/explanation-export-html.ts). */
export interface EncryptedExport {
  format: typeof ENCRYPTED_EXPORT_FORMAT;
  v: typeof ENCRYPTED_EXPORT_VERSION;
  kdf: EncryptedExportKdf;
  envelope: ShareEnvelope;
}

/**
 * Why a file did not open: `passphrase` when the passphrase is wrong (or the ciphertext was changed: GCM cannot tell
 * the two apart), `version` for a file from a newer Gnosis, `unsupported` when this browser lacks WebCrypto or
 * DecompressionStream, else `damaged`.
 */
export type PassphraseCryptoReason = 'passphrase' | 'version' | 'unsupported' | 'damaged';

export class PassphraseCryptoError extends Error {
  readonly reason: PassphraseCryptoReason;
  constructor(message: string, reason: PassphraseCryptoReason) {
    super(message);
    this.name = 'PassphraseCryptoError';
    this.reason = reason;
  }
}

/** The passphrase as both sides use it: Unicode NFC, so the same words typed on another system match, and trimmed. */
export const normalizePassphrase = (text: string) => text.normalize('NFC').trim();

/** Whether this browser can open an encrypted file: WebCrypto (a secure context; file:// is one) and gzip streams. */
export function canDecryptHere(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle && typeof DecompressionStream === 'function' && typeof Blob === 'function';
}

/** The AES-GCM-256 key for a passphrase, salt and work factor. Not extractable. */
export async function derivePassphraseKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(normalizePassphrase(passphrase)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * The payload sealed under a passphrase, with a fresh random salt (and share-crypto's fresh random IV). `iterations`
 * is for tests, which use a low count; the app always uses the default.
 */
export async function encryptWithPassphrase(payload: unknown, passphrase: string, options: { iterations?: number } = {}): Promise<EncryptedExport> {
  if (!normalizePassphrase(passphrase)) throw new PassphraseCryptoError('A passphrase is needed to encrypt.', 'passphrase');
  const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) throw new PassphraseCryptoError('The work factor is out of range.', 'damaged');
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const key = await derivePassphraseKey(passphrase, salt, iterations);
  return {
    format: ENCRYPTED_EXPORT_FORMAT,
    v: ENCRYPTED_EXPORT_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64Url(salt) },
    envelope: await encryptPayload(payload, key),
  };
}

/** Whether a value says it is an encrypted export, of any version: the reader then asks for a passphrase or says why it can't. */
export function isEncryptedExport(value: unknown): value is { format: typeof ENCRYPTED_EXPORT_FORMAT; v: unknown } {
  return typeof value === 'object' && value !== null && (value as { format?: unknown }).format === ENCRYPTED_EXPORT_FORMAT;
}

/** The record checked as untrusted input: this version, PBKDF2-SHA256 within bounds, a 16-byte salt, an envelope. */
export function checkEncryptedExport(value: unknown): EncryptedExport {
  if (!isEncryptedExport(value)) throw new PassphraseCryptoError('This file has no encrypted explanation in it.', 'damaged');
  if (value.v !== ENCRYPTED_EXPORT_VERSION) throw new PassphraseCryptoError('This file was encrypted by a newer Gnosis. Open it with a newer reader.', 'version');
  const { kdf, envelope } = value as unknown as Partial<EncryptedExport>;
  if (!kdf || typeof kdf !== 'object' || kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256') throw new PassphraseCryptoError('The file’s encryption settings are not valid.', 'damaged');
  if (!Number.isInteger(kdf.iterations) || kdf.iterations < 1 || kdf.iterations > MAX_PBKDF2_ITERATIONS) throw new PassphraseCryptoError('The file’s encryption settings are not valid.', 'damaged');
  let salt: Uint8Array;
  try {
    salt = typeof kdf.salt === 'string' ? fromBase64Url(kdf.salt) : new Uint8Array();
  } catch {
    salt = new Uint8Array();
  }
  if (salt.length !== SALT_BYTES) throw new PassphraseCryptoError('The file’s encryption settings are not valid.', 'damaged');
  if (!isShareEnvelope(envelope)) throw new PassphraseCryptoError('The encrypted explanation is damaged.', 'damaged');
  return value as unknown as EncryptedExport;
}

/**
 * The payload back from an encrypted file. Throws `PassphraseCryptoError`: `passphrase` for a wrong passphrase, and
 * the other reasons above. The result is untrusted JSON: the caller validates it (`validateExplanationSnapshot`).
 */
export async function decryptWithPassphrase(value: unknown, passphrase: string): Promise<unknown> {
  const file = checkEncryptedExport(value);
  if (!canDecryptHere()) throw new PassphraseCryptoError('This browser can’t decrypt the file.', 'unsupported');
  let key: CryptoKey;
  try {
    key = await derivePassphraseKey(passphrase, fromBase64Url(file.kdf.salt), file.kdf.iterations);
  } catch {
    throw new PassphraseCryptoError('This browser can’t decrypt the file.', 'unsupported');
  }
  try {
    return await decryptPayload(file.envelope, key);
  } catch (error) {
    if (error instanceof ShareCryptoError && error.reason === 'key') throw new PassphraseCryptoError('Wrong passphrase.', 'passphrase');
    throw new PassphraseCryptoError(error instanceof ShareCryptoError && error.reason === 'size' ? error.message : 'The encrypted explanation is damaged.', 'damaged');
  }
}

// ── The passphrase in a link ─────────────────────────────────────────────────────────────────────────────────────────

/** The fragment key that carries a passphrase: `#pass=<url-encoded passphrase>`, beside the reader's own (`&s=3`). */
export const PASS_FRAGMENT_KEY = 'pass';

/**
 * The link ending for a passphrase, `#pass=…`, to put after a hosted file's URL (Export as HTML's Copy link ending).
 * Beyond encodeURIComponent, `!'()*.~` are escaped too, so the ending always ends in a letter, a digit or a `%XX`
 * escape, and an autolinker that trims trailing punctuation can't cut the passphrase short.
 */
export function passFragment(passphrase: string): string {
  const encoded = encodeURIComponent(normalizePassphrase(passphrase)).replace(/[!'()*.~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `#${PASS_FRAGMENT_KEY}=${encoded}`;
}

/**
 * The passphrase a fragment carries, if any, and the fragment without it. Only each `pass` pair and the separator
 * before it are removed; the rest stays exactly as written, so `#pass=…&s=3` leaves `#s=3`, and an empty result is
 * `''`. A `#` inside the fragment also separates pairs, so a link ending added after a URL that already had one
 * (`#s=3#pass=…`) still works. With more than one `pass`, the first non-empty one counts. With none, the fragment comes
 * back unchanged.
 */
export function takePassFragment(hash: string): { passphrase?: string; hash: string } {
  let passphrase: string | undefined;
  let found = false;
  let kept = '';
  // Pairs and the separators between them: [pair, separator, pair, …].
  const pieces = hash.replace(/^#/, '').split(/([&#])/);
  for (let at = 0; at < pieces.length; at += 2) {
    const part = pieces[at];
    const pass = part ? parseShareFragment(part).get(PASS_FRAGMENT_KEY) : undefined;
    if (pass === undefined) kept += (kept ? (pieces[at - 1] ?? '') : '') + part;
    else {
      found = true;
      if (passphrase === undefined && normalizePassphrase(pass)) passphrase = pass;
    }
  }
  if (!found) return { hash };
  return { ...(passphrase === undefined ? {} : { passphrase }), hash: kept ? `#${kept}` : '' };
}
