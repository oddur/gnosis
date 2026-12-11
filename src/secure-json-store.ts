import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** safeStorage, as src/main.ts gives it: whether it can encrypt, and the two directions. */
export interface SecureEncryption {
  available: () => boolean;
  encrypt: (text: string) => Uint8Array;
  decrypt: (data: Buffer) => string;
  /**
   * Whether this build may keep the value in a plaintext file (mode 0600) when it can't encrypt: unsigned and local
   * builds only, decided in src/main.ts. A signed build leaves it off and fails closed.
   */
  allowPlaintext?: boolean;
}

/** A file that is there but the keychain can't open (or isn't ours to parse). */
export class SecureStoreLockedError extends Error {}

/** The plaintext file next to an encrypted one: `share-session.enc` keeps `share-session.plain.json`. */
export function plaintextPath(file: string): string {
  return `${file.replace(/\.enc$/, '')}.plain.json`;
}

/** Thrown by a save when the value can't be encrypted and this build may not keep it in plaintext. */
export const SECURE_STORAGE_UNAVAILABLE = 'Secure storage is unavailable. Unlock your system keychain, then try again.';

/**
 * Whether this is an unsigned build, which may fall back to plaintext: a development run, or a packaged local test
 * build (`npm pkg set version=0.43.0-local.N`, packaged without signing). Release and beta versions never say `local`.
 */
export function isUnsignedBuild(packaged: boolean, version: string): boolean {
  return !packaged || /-local(\.|$)/.test(version);
}

function missing(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

/**
 * One JSON value in a file encrypted with the system keychain (safeStorage), main process only. Writes are atomic and
 * in order. Without secure storage a save fails, and the value is not written, unless `encryption.allowPlaintext` is
 * set (an unsigned or local build): then it goes to a plaintext file (`plaintextPath`, mode 0600) instead. Reads prefer
 * the encrypted file, then the plaintext one. The first save that can encrypt again removes the plaintext file.
 * `parse` checks what a file holds; a file it refuses reads as locked.
 */
export function createSecureJsonStore<T>(file: string, encryption: SecureEncryption, options: { empty: () => T; parse: (value: unknown) => T; what: string }) {
  let cached: T | undefined;
  // Raised by every write and clear: a read that started before one never sets the cache after it.
  let generation = 0;
  let writing: Promise<unknown> = Promise.resolve();
  const plainFile = plaintextPath(file);
  // Whether the saved value is in the plaintext file: set by the last read or save.
  let plain = false;
  // The file the last read couldn't open, for setAside.
  let unreadable = file;
  async function load(): Promise<T> {
    if (cached !== undefined) return structuredClone(cached);
    const at = generation;
    const remember = (value: T, fromPlain: boolean) => {
      if (at === generation) {
        cached = value;
        plain = fromPlain;
      }
      return structuredClone(value);
    };
    let data: Buffer | undefined;
    try {
      data = await fs.readFile(file);
    } catch (error) {
      if (!missing(error)) throw new Error(`Could not read the saved ${options.what}.`);
    }
    if (data !== undefined) {
      // Decrypted directly, without asking whether encryption is available first: on macOS that can prompt for the
      // keychain twice. A failure reads as locked, except in a build that may keep plaintext and can't encrypt at all:
      // there the file is another build's (a signed one sharing this folder), so it is left alone and the plaintext
      // file is read instead.
      try {
        return remember(options.parse(JSON.parse(encryption.decrypt(data))), false);
      } catch {
        if (!encryption.allowPlaintext || encryption.available()) {
          unreadable = file;
          throw new SecureStoreLockedError(`Could not unlock the saved ${options.what}. Check your system keychain, then retry.`);
        }
      }
    }
    if (!encryption.allowPlaintext) return options.empty();
    let text: string;
    try {
      text = await fs.readFile(plainFile, 'utf8');
    } catch (error) {
      if (missing(error)) return options.empty();
      throw new Error(`Could not read the saved ${options.what}.`);
    }
    try {
      return remember(options.parse(JSON.parse(text)), true);
    } catch {
      unreadable = plainFile;
      throw new SecureStoreLockedError(`Could not read the saved ${options.what}.`);
    }
  }
  /**
   * Replaces the value with what `change` makes of the current one. Without `change` reading it, a file that can't be
   * read is replaced too (a new sign-in over one the keychain no longer opens).
   */
  function update(change: (current: T) => T, mode: { readCurrent?: boolean } = {}): Promise<T> {
    const operation = writing.then(async () => {
      const next = change(mode.readCurrent === false ? options.empty() : await load());
      const encrypt = encryption.available();
      if (!encrypt && !encryption.allowPlaintext) throw new Error(SECURE_STORAGE_UNAVAILABLE);
      const target = encrypt ? file : plainFile;
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(temporary, encrypt ? encryption.encrypt(JSON.stringify(next)) : JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        await fs.rename(temporary, target);
        // Once encryption works, the plaintext copy goes. An encrypted file stays when saving plaintext: this build
        // can't open it, and it may be a signed build's.
        if (encrypt) await fs.rm(plainFile, { force: true });
      } catch {
        throw new Error(`Could not save the ${options.what}. Check your available disk space, then retry.`);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      plain = !encrypt;
      generation++;
      cached = next;
      return structuredClone(next);
    });
    writing = operation.catch(() => {});
    return operation;
  }
  /** Removes the saved value. A build that keeps plaintext and can't encrypt leaves the encrypted file, as it reads. */
  async function clear(): Promise<void> {
    const operation = writing.then(async () => {
      if (!encryption.allowPlaintext || encryption.available()) await fs.rm(file, { force: true });
      await fs.rm(plainFile, { force: true });
      generation++;
      cached = undefined;
      plain = false;
    });
    writing = operation.catch(() => {});
    return operation;
  }
  /** Moves a file that can't be read aside (`<file>.unreadable-<time>`), never deleting it, and starts empty. */
  async function setAside(): Promise<void> {
    const operation = writing.then(async () => {
      await fs.rename(unreadable, `${unreadable}.unreadable-${Date.now()}`).catch((error: unknown) => {
        if (!missing(error)) throw error;
      });
      generation++;
      cached = undefined;
      plain = false;
    });
    writing = operation.catch(() => {});
    return operation;
  }
  /**
   * Whether the value is kept without keychain encryption: it was last read from or saved to the plaintext file, or
   * the next save would go there. Always false when plaintext isn't allowed, without asking the keychain.
   */
  function plaintext(): boolean {
    return !!encryption.allowPlaintext && (plain || !encryption.available());
  }
  return { load, update, clear, setAside, plaintext };
}
