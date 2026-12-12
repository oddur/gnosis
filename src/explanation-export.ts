import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import { exportFileName, validateExplanationSnapshot, type ExplanationExportInfo, type RepoPrivacy } from '../lib/explanation-snapshot';
import { explanationExportHtml } from '../lib/explanation-export-html';
import { encryptWithPassphrase, normalizePassphrase } from '../lib/passphrase-crypto';
import { MIN_PASSPHRASE_LENGTH } from '../lib/passphrase-strength';
import type { TrackUsage } from './usage-events';

/**
 * "Export as HTML" in the main process: the renderer builds the snapshot (lib/explanation-snapshot-build.ts) and sends
 * it here, where it is checked as untrusted input, spliced into the reader's page template (vite.reader.config.ts), and
 * written where the reader chooses in the native save dialog. With a passphrase, the snapshot is encrypted first
 * (lib/passphrase-crypto.ts). The passphrase lives only for this call: it is never logged, stored or sent anywhere.
 */
export interface ExplanationExportDeps {
  ipcMain: IpcMain;
  dialog: Dialog;
  windowOf: (sender: Electron.WebContents) => BrowserWindow | null;
  /** Where the reader's page template is: next to main.js. */
  readerDir: string;
  /** Whether GitHub says the repository is private; throws when it can't tell. */
  isPrivateRepo: (repo: string) => Promise<boolean>;
  /** This Gnosis's version, written into the snapshot here rather than trusted from the renderer. */
  version: string;
  /** PBKDF2's work factor for an encrypted file. Tests only: the app leaves it out and gets the default. */
  kdfIterations?: number;
  /** Anonymous usage events (src/usage-events.ts); the app's tracker sends them only while analytics is on. */
  track?: TrackUsage;
}

const READER_TEMPLATE = 'explanation-reader.html';
/** An encrypted file's default name: the usual one names the repository and PR, which the encryption hides. */
export const ENCRYPTED_EXPORT_FILE_NAME = 'explanation-encrypted.html';

/**
 * The export's options from the renderer, checked as untrusted input. Fail closed: only no options at all is the plain
 * export; anything else must be `{ passphrase }` with a usable passphrase, or it is an error, never a plain file.
 */
export function exportPassphrase(options: unknown): string | undefined {
  if (options === undefined || options === null) return undefined;
  const passphrase = typeof options === 'object' ? (options as { passphrase?: unknown }).passphrase : undefined;
  if (typeof passphrase !== 'string' || Array.from(normalizePassphrase(passphrase)).length < MIN_PASSPHRASE_LENGTH)
    throw new Error(`The explanation could not be exported: the passphrase must have at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  return passphrase;
}
/** A stack's repositories: far more than any stack has. */
const MAX_REPOS = 200;
const BATCH = 10;
/** A privacy check that takes longer is unknown, so the dialog warns and the reader can still export. */
export const PRIVACY_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The reader's page template (vite.reader.config.ts). */
export function readReader(dir: string): string {
  try {
    return fs.readFileSync(path.join(dir, READER_TEMPLATE), 'utf8');
  } catch {
    throw new Error('The explanation reader is missing from this build of Gnosis. Reinstall Gnosis to export.');
  }
}

export function registerExplanationExport({ ipcMain, dialog, windowOf, readerDir, isPrivateRepo, version, kdfIterations, track }: ExplanationExportDeps) {
  ipcMain.handle('explanation-export-info', async (_event, repos: unknown): Promise<ExplanationExportInfo> => {
    const template = readReader(readerDir);
    const names = Array.isArray(repos) ? [...new Set(repos.filter((r): r is string => typeof r === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r)))].slice(0, MAX_REPOS) : [];
    // Each repository on its own, a few at a time: one that GitHub can't answer for in time is unknown, never public.
    const privacy: RepoPrivacy[] = [];
    for (let i = 0; i < names.length; i += BATCH) {
      const batch = names.slice(i, i + BATCH);
      const answers = await Promise.allSettled(batch.map((repo) => withTimeout(isPrivateRepo(repo), PRIVACY_TIMEOUT_MS)));
      batch.forEach((repo, k) => {
        const answer = answers[k];
        privacy.push({ repo, private: answer.status === 'fulfilled' ? answer.value : null });
      });
    }
    return { readerBytes: Buffer.byteLength(template), repos: privacy };
  });

  ipcMain.handle('export-explanation-html', async (event, value: unknown, exportOptions?: unknown): Promise<string | null> => {
    const passphrase = exportPassphrase(exportOptions);
    const checked = validateExplanationSnapshot(value);
    if (!checked.ok) throw new Error(`The explanation could not be exported: ${checked.error}.`);
    const snapshot = { ...checked.snapshot, meta: { ...checked.snapshot.meta, gnosisVersion: version } };
    const html = explanationExportHtml(readReader(readerDir), passphrase === undefined ? snapshot : await encryptWithPassphrase(snapshot, passphrase, { iterations: kdfIterations }));
    const win = windowOf(event.sender);
    const options = {
      title: passphrase === undefined ? 'Export explanation as HTML' : 'Export encrypted explanation as HTML',
      defaultPath: passphrase === undefined ? exportFileName(snapshot.meta) : ENCRYPTED_EXPORT_FILE_NAME,
      filters: [{ name: 'Web page', extensions: ['html'] }],
    };
    const chosen = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (chosen.canceled || !chosen.filePath) return null;
    fs.writeFileSync(chosen.filePath, html, 'utf8');
    track?.({ name: 'export_html', props: { encrypted: passphrase !== undefined } });
    return chosen.filePath;
  });
}
