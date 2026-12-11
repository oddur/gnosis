import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** safeStorage, as src/main.ts gives it: whether it can encrypt, and the two directions. */
export interface SecureEncryption {
  available: () => boolean;
  encrypt: (text: string) => Uint8Array;
  decrypt: (data: Buffer) => string;
}

/** A file that is there but the keychain can't open (or isn't ours to parse). */
export class SecureStoreLockedError extends Error {}

/**
 * One JSON value in a file encrypted with the system keychain (safeStorage), main process only. Writes are atomic and
 * in order. There is no plaintext fallback: without secure storage a save fails, and the value is not written.
 * `parse` checks what the file holds; a file it refuses reads as `empty`.
 */
export function createSecureJsonStore<T>(file: string, encryption: SecureEncryption, options: { empty: () => T; parse: (value: unknown) => T; what: string }) {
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
      value = options.parse(JSON.parse(encryption.decrypt(data)));
    } catch {
      throw new SecureStoreLockedError(`Could not unlock the saved ${options.what}. Check your system keychain, then retry.`);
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
      if (!encryption.available()) throw new Error('Secure storage is unavailable. Unlock your system keychain, then try again.');
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(temporary, encryption.encrypt(JSON.stringify(next)), { mode: 0o600, flag: 'wx' });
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
