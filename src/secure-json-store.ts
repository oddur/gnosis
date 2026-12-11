import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** safeStorage, as src/main.ts gives it: whether it can encrypt, and the two directions. */
export interface SecureEncryption {
  available: () => boolean;
  encrypt: (text: string) => Uint8Array;
  decrypt: (data: Buffer) => string;
  /**
   * An unsigned build (src/main.ts decides): it can't use the keychain, so the store keeps plaintext in its own file
   * (`unsignedPath`) and never uses safeStorage or the signed build's file. A signed build leaves it off.
   */
  allowPlaintext?: boolean;
}

/** A file that is there but the keychain can't open (or isn't ours to parse). */
export class SecureStoreLockedError extends Error {}

/** An unsigned build's own file next to the signed one: `share-session.enc` → `share-session.unsigned.json`. */
export function unsignedPath(file: string): string {
  return `${file.replace(/\.enc$/, '')}.unsigned.json`;
}

/**
 * Whether this is an unsigned build: a development run, or a packaged local test build (`npm pkg set
 * version=0.43.0-local.N`, packaged without signing). Release and beta versions never say `local`.
 */
export function isUnsignedBuild(packaged: boolean, version: string): boolean {
  return !packaged || /-local(\.|$)/.test(version);
}

/**
 * Whether the store may keep plaintext (`allowPlaintext`): an unsigned build on macOS only, where the keychain refuses
 * an unsigned app. Windows and Linux runs, signed or not, keep the encrypted store.
 */
export function allowsPlaintextStore(platform: NodeJS.Platform, packaged: boolean, version: string): boolean {
  return platform === 'darwin' && isUnsignedBuild(packaged, version);
}

/**
 * One JSON value in a file encrypted with the system keychain (safeStorage), main process only. Writes are atomic and
 * in order. Without secure storage a save fails, and the value is not written. The exception is an unsigned build
 * (`encryption.allowPlaintext`): it keeps the value as plaintext JSON (mode 0600) in its own file, `unsignedPath(file)`,
 * and never reads, writes, moves or deletes the signed build's file. `parse` checks what the file holds; a file it
 * refuses reads as locked.
 */
export function createSecureJsonStore<T>(signedFile: string, encryption: SecureEncryption, options: { empty: () => T; parse: (value: unknown) => T; what: string }) {
  const unsigned = !!encryption.allowPlaintext;
  const file = unsigned ? unsignedPath(signedFile) : signedFile;
  let cached: T | undefined;
  // Raised by every write and clear: a read that started before one never sets the cache after it.
  let generation = 0;
  let writing: Promise<unknown> = Promise.resolve();
  async function load(): Promise<T> {
    if (cached !== undefined) return structuredClone(cached);
    const at = generation;
    let data: Buffer;
    try {
      data = await fs.readFile(file);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return options.empty();
      throw new Error(`Could not read the saved ${options.what}.`);
    }
    // Decrypted directly, without asking whether encryption is available first: on macOS that can prompt for the
    // keychain twice. A failure reads as locked.
    let value: T;
    try {
      value = options.parse(JSON.parse(unsigned ? data.toString('utf8') : encryption.decrypt(data)));
    } catch {
      throw new SecureStoreLockedError(
        unsigned ? `Could not read the saved ${options.what}.` : `Could not unlock the saved ${options.what}. Check your system keychain, then retry.`
      );
    }
    if (at === generation) cached = value;
    return structuredClone(value);
  }
  /**
   * Replaces the value with what `change` makes of the current one. Without `change` reading it, a file that can't be
   * read is replaced too (a new sign-in over one the keychain no longer opens).
   */
  function update(change: (current: T) => T, mode: { readCurrent?: boolean } = {}): Promise<T> {
    const operation = writing.then(async () => {
      const next = change(mode.readCurrent === false ? options.empty() : await load());
      if (!unsigned && !encryption.available()) throw new Error('Secure storage is unavailable. Unlock your system keychain, then try again.');
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(temporary, unsigned ? JSON.stringify(next) : encryption.encrypt(JSON.stringify(next)), { mode: 0o600, flag: 'wx' });
        await fs.rename(temporary, file);
      } catch {
        throw new Error(`Could not save the ${options.what}. Check your available disk space, then retry.`);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      generation++;
      cached = next;
      return structuredClone(next);
    });
    writing = operation.catch(() => {});
    return operation;
  }
  async function clear(): Promise<void> {
    const operation = writing.then(async () => {
      await fs.rm(file, { force: true });
      generation++;
      cached = undefined;
    });
    writing = operation.catch(() => {});
    return operation;
  }
  /** Moves a file that can't be read aside (`<file>.unreadable-<time>`), never deleting it, and starts empty. */
  async function setAside(): Promise<void> {
    const operation = writing.then(async () => {
      await fs.rename(file, `${file}.unreadable-${Date.now()}`).catch((error: unknown) => {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
      });
      generation++;
      cached = undefined;
    });
    writing = operation.catch(() => {});
    return operation;
  }
  return { load, update, clear, setAside };
}
