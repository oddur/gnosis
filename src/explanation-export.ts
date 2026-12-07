import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import { exportFileName, validateExplanationSnapshot, type ExplanationExportInfo, type RepoPrivacy } from '../lib/explanation-snapshot';
import { explanationExportHtml } from '../lib/explanation-export-html';

/**
 * "Export as HTML" in the main process: the renderer builds the snapshot (lib/explanation-snapshot-build.ts) and sends
 * it here, where it is checked as untrusted input, spliced into the reader's page template (vite.reader.config.ts), and
 * written where the reader chooses in the native save dialog.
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
}

const READER_TEMPLATE = 'explanation-reader.html';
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

export function registerExplanationExport({ ipcMain, dialog, windowOf, readerDir, isPrivateRepo, version }: ExplanationExportDeps) {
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

  ipcMain.handle('export-explanation-html', async (event, value: unknown): Promise<string | null> => {
    const checked = validateExplanationSnapshot(value);
    if (!checked.ok) throw new Error(`The explanation could not be exported: ${checked.error}.`);
    const snapshot = { ...checked.snapshot, meta: { ...checked.snapshot.meta, gnosisVersion: version } };
    const html = explanationExportHtml(readReader(readerDir), snapshot);
    const win = windowOf(event.sender);
    const options = {
      title: 'Export explanation as HTML',
      defaultPath: exportFileName(snapshot.meta),
      filters: [{ name: 'Web page', extensions: ['html'] }],
    };
    const chosen = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (chosen.canceled || !chosen.filePath) return null;
    fs.writeFileSync(chosen.filePath, html, 'utf8');
    return chosen.filePath;
  });
}
