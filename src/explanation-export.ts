import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import { exportFileName, validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { explanationExportHtml } from '../lib/explanation-export-html';

/**
 * "Export as HTML" in the main process: the renderer builds the snapshot (lib/explanation-snapshot-build.ts) and sends
 * it here, where it is checked as untrusted input, spliced into the reader's page template (vite.reader.config.ts), and
 * written where the reader chooses in the native save dialog.
 */
export interface ExplanationExportInfo {
  /** The reader's size in the file, without the snapshot. */
  readerBytes: number;
  /** Repositories in the scope GitHub says are private; null when that could not be read. */
  privateRepos: string[] | null;
}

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
    const names = Array.isArray(repos) ? [...new Set(repos.filter((r): r is string => typeof r === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r)))].slice(0, 20) : [];
    let privateRepos: string[] | null;
    try {
      const flags = await Promise.all(names.map(async (repo) => ((await isPrivateRepo(repo)) ? repo : undefined)));
      privateRepos = flags.filter((repo): repo is string => !!repo);
    } catch {
      privateRepos = null;
    }
    return { readerBytes: Buffer.byteLength(template), privateRepos };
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
