import { FILE_PROGRESS_KEY, isReviewStateKey, type FileProgressPatch } from './review-state';
import { registerSettled } from './test-settled';
let saved: Record<string, unknown> | undefined;
/**
 * Who reads review state during render and must follow it (lib/use-since-read.ts): told once saved state loads, and
 * after a write to a key `watched` names. Other writes (scroll positions, drafts) tell no one.
 */
const stateListeners = new Set<() => void>();
let stateVersion = 0;
const watched = (key: string) => key.startsWith('gnosis-explanation-read:') || key.startsWith('gnosis-since-review:');
function notifyState() {
  stateVersion++;
  for (const listener of stateListeners) listener();
}
export function subscribeReviewState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}
/** Changes when saved state loads, and on each write to a watched key. */
export const reviewStateVersion = () => stateVersion;
/** Saves sent to the main process and not yet answered. Quit waits for them. */
const sending = new Set<Promise<unknown>>();
/** Keys with a save in flight, so a repeated value is never skipped behind a different one. */
const sendingKeys = new Map<string, number>();
/** Debounced saves that have not run yet. Quit runs them at once. */
const deferred = new Set<() => void>();
// The browser checks restart a window once its state is saved, instead of after each write's delay. Registered on first
// use: the test fixture installs the registry after this module loads.
let settledRegistered = false;
function registerWritesSettled() {
  if (settledRegistered || typeof window === 'undefined' || !window.__gnosisSettled) return;
  settledRegistered = true;
  registerSettled('review-state', () =>
    deferred.size || sending.size ? `${deferred.size} scheduled and ${sending.size} sent saves are pending` : true
  );
}
let quitting = false;
/** True once main asked this window to save before quit. Work that pauses on timers should stop pausing. */
export const reviewStateQuitting = () => quitting;
function track<T>(promise: Promise<T>, key?: string): Promise<T> {
  registerWritesSettled();
  sending.add(promise);
  if (key) sendingKeys.set(key, (sendingKeys.get(key) ?? 0) + 1);
  const settle = () => {
    sending.delete(promise);
    if (!key) return;
    const count = (sendingKeys.get(key) ?? 1) - 1;
    if (count) sendingKeys.set(key, count);
    else sendingKeys.delete(key);
  };
  promise.then(settle, settle);
  return promise;
}
/**
 * Run `save` after `delayMs`, or sooner if the app quits first. Returns a cancel function that drops
 * the save. Use it for debounced writes, such as scroll positions, so quitting does not lose them.
 * A save that returns a promise (one that prepares its value before it writes) is waited for at quit.
 */
export function scheduleReviewStateWrite(save: () => unknown, delayMs: number): () => void {
  registerWritesSettled();
  const run = () => {
    clearTimeout(timer);
    if (!deferred.delete(run)) return;
    const result = save();
    if (result instanceof Promise) void track(result).catch(() => {});
  };
  const timer = setTimeout(run, delayMs);
  deferred.add(run);
  return () => {
    clearTimeout(timer);
    deferred.delete(run);
  };
}
function nextTask() {
  return new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}
/**
 * Run every scheduled save now, then wait until the main process has answered every save sent so far.
 * Main asks for this before it closes saved data at quit. Later writes that repeat the saved value are
 * skipped, so closing the window does not send them again after the store has closed.
 */
export async function flushReviewState({ quit = false } = {}) {
  if (quit) quitting = true;
  for (let round = 0; round < 10; round++) {
    for (const run of [...deferred]) {
      try {
        run();
      } catch {
        /* One failed save must not keep the others from quit. */
      }
    }
    await Promise.allSettled([...sending]);
    // Writers often chain a save behind an earlier one; a task lets those chains send theirs. A message
    // port, not a timer: background windows throttle timers, and quit gives each window a short limit.
    await nextTask();
    if (!sending.size && !deferred.size) return;
  }
}
const migrationKey = 'gnosis-review-storage:sqlite-v1';
// Browser-only previews and source-level tests may omit the preload interface.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
const native = () => typeof window !== 'undefined' && window.electronAPI?.reviewStateStorageVersion === 1;
/** Browser storage is read once to migrate data owned by the old renderer origin. */
export async function initializeReviewState() {
  if (!native()) return; // Standalone component previews do not have an Electron backend.
  const legacy: Record<string, string> = {};
  if (localStorage.getItem(migrationKey) !== 'done') {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && isReviewStateKey(key)) {
        const value = localStorage.getItem(key);
        if (value !== null) legacy[key] = value;
      }
    }
  }
  saved = await window.electronAPI.loadReviewState(legacy);
  notifyState();
  window.electronAPI.onFlushReviewState(() => flushReviewState({ quit: true }));
  // Import is committed before any old copy is removed. A failed cleanup is safe to retry.
  try {
    for (const key of Object.keys(legacy)) localStorage.removeItem(key);
    localStorage.setItem(migrationKey, 'done');
  } catch {
    /* Database migration markers prevent resurrection if cleanup must be retried. */
  }
}
export function readReviewState(key: string): unknown {
  registerWritesSettled();
  if (!isReviewStateKey(key)) throw new Error('Invalid review state key');
  if (native()) {
    if (!saved) throw new Error('Your saved review progress is still loading');
    return saved[key];
  }
  // Browser-only previews retain their existing local storage adapter.
  const value = localStorage.getItem(key);
  return value === null ? undefined : (JSON.parse(value) as unknown);
}
export async function writeReviewState(key: string, value: unknown) {
  if (!isReviewStateKey(key)) throw new Error('Invalid review state key');
  if (native()) {
    if (!saved) throw new Error('Your saved review progress is still loading');
    if (quitting && !sendingKeys.has(key) && JSON.stringify(saved[key] ?? null) === JSON.stringify(value)) return;
    await track(window.electronAPI.saveReviewState({ key, value }), key);
    if (value === null) Reflect.deleteProperty(saved, key);
    else saved[key] = value;
  } else if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(value));
  if (watched(key)) notifyState();
}
export async function patchFileProgress(patch: FileProgressPatch) {
  if (native()) {
    await track(window.electronAPI.saveFileProgress(patch));
    return;
  }
  const previous = (readReviewState(FILE_PROGRESS_KEY) ?? { aliases: {}, marks: {} }) as FileProgressPatch;
  await writeReviewState(FILE_PROGRESS_KEY, {
    aliases: { ...previous.aliases, ...patch.aliases },
    marks: { ...previous.marks, ...patch.marks },
    prints: { ...previous.prints, ...patch.prints },
  });
}
