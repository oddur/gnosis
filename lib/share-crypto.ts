/**
 * End-to-end encryption for shared explanation links (`gnosis.to/e/<id>#key=…`).
 *
 * The key is made on the sharer's machine and lives only in the URL fragment, which browsers never send to a server.
 * The server stores the envelope this module makes: the payload as JSON, gzipped, then sealed with AES-256-GCM under a
 * random 96-bit IV. It holds no key and sees only ciphertext.
 *
 * WebCrypto and CompressionStream only, so the same code runs in the app's renderer, in the link's reader page in a
 * browser (share/worker/src/client/content.ts), and under Node in tests. No imports.
 */

/** The envelope format. A reader refuses any other version, so a later format can change everything else. */
export const SHARE_ENVELOPE_VERSION = 1;

/** What the server stores for one version of a link: base64url IV and ciphertext (with GCM's 16-byte tag at the end). */
export interface ShareEnvelope {
  v: typeof SHARE_ENVELOPE_VERSION;
  iv: string;
  ct: string;
}

/** A payload larger than this once decompressed is refused, so a small envelope cannot expand without bound. */
export const MAX_SHARE_PLAINTEXT_BYTES = 128 * 1024 * 1024;

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Bound to every envelope as GCM additional data: a v1 ciphertext cannot be read as some other format's. */
const AAD = new TextEncoder().encode('gnosis-share-v1');

/**
 * Why an envelope did not open: `key` when the key is wrong or the ciphertext was changed (GCM cannot tell the two
 * apart), `format` for an envelope of another version, `size` for a payload past the limit, else `damaged`.
 */
export type ShareCryptoReason = 'key' | 'format' | 'size' | 'damaged';

export class ShareCryptoError extends Error {
  readonly reason: ShareCryptoReason;
  constructor(message: string, reason: ShareCryptoReason = 'damaged') {
    super(message);
    this.name = 'ShareCryptoError';
    this.reason = reason;
  }
}

// ── Base64url ────────────────────────────────────────────────────────────────────────────────────────────────────────

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const LOOKUP = new Map(Array.from({ length: ALPHABET.length }, (_, index) => [ALPHABET[index], index]));

/** Bytes as unpadded base64url (RFC 4648 §5). */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const n = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
  }
  const rest = bytes.length - index;
  if (rest === 1) {
    const n = bytes[index] << 16;
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[index] << 16) | (bytes[index + 1] << 8);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63];
  }
  return out;
}

/** Unpadded base64url to bytes. Throws on any other character, padding, or an impossible length. */
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (text.length % 4 === 1) throw new ShareCryptoError('Not base64url.');
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of text) {
    const digit = LOOKUP.get(char);
    if (digit === undefined) throw new ShareCryptoError('Not base64url.');
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
    }
  }
  // Leftover bits must be zero, so each byte string has one encoding.
  if (value & ((1 << bits) - 1)) throw new ShareCryptoError('Not base64url.');
  return out;
}

// ── Keys ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A new random 256-bit AES-GCM key. Extractable, so it can go into the link's fragment. */
export async function generateShareKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

/** The key as base64url, for `#key=…` (43 characters). */
export async function exportShareKey(key: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

/** A key from the fragment's base64url text. Throws unless it is exactly 256 bits. */
export async function importShareKey(text: string): Promise<CryptoKey> {
  const raw = fromBase64Url(text);
  if (raw.length !== KEY_BYTES) throw new ShareCryptoError('The link’s key is not valid.');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

// ── Envelopes ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function pipeBytes(
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream,
  limit: number
) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new ShareCryptoError('The explanation is too large to open.', 'size');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The payload as JSON, gzipped, then sealed under `key` with a fresh random IV. */
export async function encryptPayload(payload: unknown, key: CryptoKey): Promise<ShareEnvelope> {
  const json = JSON.stringify(payload) as string | undefined;
  if (json === undefined) throw new ShareCryptoError('Nothing to share.');
  const compressed = await pipeBytes(
    new TextEncoder().encode(json),
    new CompressionStream('gzip'),
    Number.MAX_SAFE_INTEGER
  );
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, key, compressed);
  return { v: SHARE_ENVELOPE_VERSION, iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** Whether a value has an envelope's shape. It says nothing about whether it decrypts. */
export function isShareEnvelope(value: unknown): value is ShareEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const { v, iv, ct } = value as Record<string, unknown>;
  return v === SHARE_ENVELOPE_VERSION && typeof iv === 'string' && typeof ct === 'string';
}

/**
 * The payload back from an envelope. Throws `ShareCryptoError` for a malformed envelope, a wrong key, or any change to
 * the IV or ciphertext (GCM authenticates both), and for a payload that inflates past `MAX_SHARE_PLAINTEXT_BYTES`.
 * The result is untrusted JSON: the caller validates it (the snapshot has `validateExplanationSnapshot`).
 */
export async function decryptPayload(
  envelope: unknown,
  key: CryptoKey,
  maxBytes = MAX_SHARE_PLAINTEXT_BYTES
): Promise<unknown> {
  if (!isShareEnvelope(envelope))
    throw new ShareCryptoError('This is not a Gnosis shared explanation, or it needs a newer Gnosis.', 'format');
  const iv = fromBase64Url(envelope.iv);
  const ct = fromBase64Url(envelope.ct);
  if (iv.length !== IV_BYTES || ct.length < TAG_BYTES) throw new ShareCryptoError('The shared explanation is damaged.');
  let compressed: ArrayBuffer;
  try {
    compressed = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: AAD }, key, ct);
  } catch {
    throw new ShareCryptoError('The link’s key does not open this explanation, or it was changed.', 'key');
  }
  let bytes: Uint8Array;
  try {
    bytes = await pipeBytes(new Uint8Array(compressed), new DecompressionStream('gzip'), maxBytes);
  } catch (error) {
    if (error instanceof ShareCryptoError) throw error;
    throw new ShareCryptoError('The shared explanation is damaged.');
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new ShareCryptoError('The shared explanation is damaged.');
  }
}

// ── The fragment ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The link's fragment as key=value pairs: `#key=…&s=3`. The reader's section links (`#s=3`) use the same grammar
 * (parseReaderFragment in lib/explanation-snapshot.ts), and unknown keys are kept, so changing the section never drops
 * the key. The fragment never reaches a server.
 */
export function parseShareFragment(hash: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const part of hash.replace(/^#/, '').split('&')) {
    if (!part) continue;
    const at = part.indexOf('=');
    const name = decodeFragment(at < 0 ? part : part.slice(0, at));
    if (name) pairs.set(name, decodeFragment(at < 0 ? '' : part.slice(at + 1)));
  }
  return pairs;
}

const decodeFragment = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Pairs back to fragment text, without the `#`. The key goes first so it is easy to see in a copied link. */
export function formatShareFragment(pairs: ReadonlyMap<string, string>): string {
  const ordered = [...pairs].sort(([a], [b]) => (a === 'key' ? -1 : b === 'key' ? 1 : 0));
  return ordered.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&');
}

/** A shared link: `https://gnosis.to/e/<id>#key=…`. */
export function shareLinkUrl(origin: string, id: string, keyText: string, extra?: ReadonlyMap<string, string>): string {
  const pairs = new Map([...(extra ?? new Map<string, string>()), ['key', keyText]]);
  return `${origin.replace(/\/+$/, '')}/e/${encodeURIComponent(id)}#${formatShareFragment(pairs)}`;
}
