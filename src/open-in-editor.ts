/**
 * Open in editor (#405 phase 2): opens a PR's file, at a line, from the repository's linked local clone in the
 * reader's editor.
 *
 * The path comes from the PR, so anyone who can open a PR controls it. It is resolved inside the clone and refused when
 * it leaves it after symlink resolution, or holds a NUL. A preset editor opens through its URL scheme with
 * `shell.openExternal`; a custom command runs with `execFile` and an argument array, never through a shell, and each
 * placeholder fills one argument whatever it contains. The editor and its command are read from the saved preferences
 * here, never taken from the renderer.
 *
 * Reading the clone's HEAD is a read: the clone's read-only contract (docs/github-sync.md) stays.
 */
import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import nodePath from 'node:path';
import {
  EditorRefusal,
  PROGRAM_NAME,
  customCommandArgs,
  isAbsoluteProgram,
  editorName,
  type EditorPreference,
  type OpenInEditorRequest,
  type OpenInEditorResult,
} from '../lib/editor-preference';

/** The largest line or column accepted. Anything past it is not a line in a reviewable file. */
export const MAX_POSITION = 10_000_000;
const SHA = /^[0-9a-f]{40}$/i;
export { EditorRefusal, customCommandArgs, customCommandProblem, splitCommand } from '../lib/editor-preference';

/** A positive integer line or column, or a refusal. */
export function position(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_POSITION)
    throw new EditorRefusal(`The ${name} must be a whole number from 1.`);
  return value;
}

/** The request as main accepts it. Anything a renderer sends is checked again here. */
export function validateRequest(raw: unknown): Required<Omit<OpenInEditorRequest, 'headRepo' | 'headSha' | 'worktree'>> &
  Pick<OpenInEditorRequest, 'headRepo' | 'headSha'> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const repoName = (value: unknown) =>
    typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value) && value.split('/').every((part) => !/^\.+$/.test(part));
  if (!repoName(r.repo)) throw new EditorRefusal('This PR has no repository to open.');
  if (r.headRepo !== undefined && !repoName(r.headRepo)) throw new EditorRefusal('This PR has no repository to open.');
  if (typeof r.path !== 'string' || !r.path) throw new EditorRefusal('This file has no path to open.');
  if (r.path.includes('\0')) throw new EditorRefusal('This file’s path is not valid.');
  if (r.headSha !== undefined && (typeof r.headSha !== 'string' || !SHA.test(r.headSha)))
    throw new EditorRefusal('This PR’s head commit is not valid.');
  return {
    repo: r.repo as string,
    headRepo: r.headRepo as string | undefined,
    path: r.path,
    line: position(r.line, 'line'),
    column: r.column === undefined ? 1 : position(r.column, 'column'),
    headSha: r.headSha,
    force: r.force === true,
  };
}

/** Whether `child` is `root` itself or inside it. Both are resolved, absolute paths. */
export function contains(root: string, child: string, path: typeof nodePath = nodePath): boolean {
  const relative = path.relative(root, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * The file's real path inside the clone. Refuses absolute paths, `..` segments, NUL, a file that is not in the clone,
 * and anything a symlink points outside it: both the clone and the file go through `realpath` before the check.
 */
export async function resolveInClone(
  clone: string,
  file: string,
  realpath: (path: string) => Promise<string>,
  path: typeof nodePath = nodePath
): Promise<{ absolute: string; relative: string; root: string }> {
  if (file.includes('\0')) throw new EditorRefusal('This file’s path is not valid.');
  if (nodePath.posix.isAbsolute(file) || nodePath.win32.isAbsolute(file) || /^[a-z]:/i.test(file))
    throw new EditorRefusal('Gnosis opens files inside your clone only.');
  const segments = file.split(/[\\/]/);
  if (segments.includes('..')) throw new EditorRefusal('Gnosis opens files inside your clone only.');
  const root = await realpath(clone).catch(() => {
    throw new EditorRefusal(`Cannot open your clone at ${clone}. Link it again in Repository settings.`);
  });
  const candidate = path.join(root, ...segments.filter((segment) => segment && segment !== '.'));
  const absolute = await realpath(candidate).catch(() => {
    throw new EditorRefusal(`${file} is not in your clone. Check out this PR first.`);
  });
  if (!contains(root, absolute, path) || absolute === root)
    throw new EditorRefusal(`${file} points outside your clone, so Gnosis does not open it.`);
  return { absolute, relative: path.relative(root, absolute).split(path.sep).join('/'), root };
}

/** A path as a URL path: `/`-separated, each segment percent-encoded, a Windows drive letter kept. */
export function urlPath(absolute: string): string {
  const slashed = absolute.replace(/\\/g, '/');
  const segments = (slashed.startsWith('/') ? slashed : `/${slashed}`).split('/');
  return segments.map((segment, i) => (i === 1 && /^[a-z]:$/i.test(segment) ? segment : encodeURIComponent(segment))).join('/');
}

/**
 * A preset editor's URL.
 * - VS Code, Cursor and Zed: `<scheme>://file/<absolute path>:<line>:<column>`, one-based, as VS Code documents and
 *   Cursor (a VS Code fork) and Zed follow.
 * - JetBrains, through Toolbox: `jetbrains://<ide>/navigate/reference?project=<name>&path=<relative path>:<line>:<column>`.
 *   Toolbox's line and column are zero-based, as its browser extension writes them.
 */
export function editorUrl(
  preference: EditorPreference,
  target: { absolute: string; relative: string; root: string; line: number; column: number },
  path: typeof nodePath = nodePath
): string {
  const { absolute, relative, root, line, column } = target;
  switch (preference.kind) {
    case 'vscode':
    case 'cursor':
    case 'zed':
      return `${preference.kind}://file${urlPath(absolute)}:${line}:${column}`;
    case 'jetbrains': {
      const project = encodeURIComponent(path.basename(root));
      const file = relative.split('/').map(encodeURIComponent).join('/');
      return `jetbrains://${preference.jetbrainsIde ?? 'idea'}/navigate/reference?project=${project}&path=${file}:${line - 1}:${column - 1}`;
    }
    case 'custom':
      throw new EditorRefusal('A custom command does not open through a URL.');
  }
}

type Spawn = (
  file: string,
  args: string[],
  options: { shell: false; detached: true; stdio: 'ignore'; windowsHide: true; cwd?: string }
) => { once(event: 'spawn' | 'error', listener: (error?: Error) => void): unknown; unref(): void };

/**
 * Starts a custom editor command: `spawn` with an argument array and `shell: false`, detached with no pipes, so an
 * editor that keeps running is neither tied to Gnosis nor killed for its output. Resolves once the program started and
 * rejects when it cannot start.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- needed: the type check fails without it (false positive)
export function launchCommand(file: string, args: string[], spawn: Spawn = nodeSpawn as unknown as Spawn, cwd?: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: true, ...(cwd ? { cwd } : {}) });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    child.once('error', (error) =>
      reject(
        // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- needed: the type check fails without it (false positive)
        (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
          ? new Error(`Cannot find ${file}. Check the command in Settings › Integrations.`)
          : (error ?? new Error(`Cannot start ${file}.`))
      )
    );
  });
}

/**
 * Finds a bare program name the way a terminal would, without blocking: apps opened from the Finder do not get the
 * login shell's PATH. The name goes to the shell as an argument (`command -v -- "$1"`), never into the script, then the
 * Homebrew and user folders are tried. On Windows, `where.exe`.
 */
export async function lookupProgram(
  name: string,
  platform: NodeJS.Platform = process.platform,
  run: (file: string, args: string[]) => Promise<string> = (file, args) =>
    new Promise((resolve, reject) =>
      nodeExecFile(file, args, { timeout: 5000, windowsHide: true }, (error, stdout) => {
        if (error) reject(new Error(error.message));
        else resolve(stdout);
      })
    ),
  exists: (file: string) => Promise<boolean> = (file) =>
    fs.promises.access(file, fs.constants.X_OK).then(
      () => true,
      () => false
    )
): Promise<string | undefined> {
  if (platform === 'win32') {
    const found = await run('where.exe', [name]).catch(() => '');
    return found.split(/\r?\n/).map((line) => line.trim()).find((line) => /\.exe$/i.test(line));
  }
  for (const shell of ['/bin/zsh', '/bin/bash']) {
    if (!(await exists(shell))) continue;
    const found = (await run(shell, ['-lc', 'command -v -- "$1"', 'gnosis', name]).catch(() => '')).trim();
    if (nodePath.isAbsolute(found)) return found;
  }
  for (const folder of ['/opt/homebrew/bin', '/usr/local/bin', nodePath.join(os.homedir(), '.local/bin')]) {
    const candidate = nodePath.join(folder, name);
    if (await exists(candidate)) return candidate;
  }
  return undefined;
}

/**
 * The program to run: an absolute path as written, or a bare name found by `lookup`, once per session. Relative paths
 * are refused (customCommandProblem says so in Settings). On Windows a bare name must name the `.exe`: a `.cmd` file
 * needs a shell, which Gnosis never uses.
 */
export function createProgramResolver(
  lookup: (name: string) => Promise<string | undefined> = (name) => lookupProgram(name),
  platform: NodeJS.Platform = process.platform
) {
  const found = new Map<string, Promise<string | undefined>>();
  return async (file: string): Promise<string> => {
    if (isAbsoluteProgram(file)) return file;
    if (!PROGRAM_NAME.test(file)) throw new EditorRefusal('Name the program alone, such as code, or give its full path.');
    if (platform === 'win32' && !/\.exe$/i.test(file)) throw new EditorRefusal(`Name the .exe, such as ${file}.exe.`);
    const key = platform === 'win32' ? file.toLowerCase() : file;
    let pending = found.get(key);
    if (!pending) {
      pending = lookup(file);
      found.set(key, pending);
    }
    const resolved = await pending;
    if (!resolved) {
      found.delete(key);
      throw new EditorRefusal(`Cannot find ${file}. Give its full path in Settings › Integrations.`);
    }
    return resolved;
  };
}

/** The clone's checked-out commit and branch: `git rev-parse` and `git symbolic-ref`, both reads. */
export function readCloneHead(clone: string, execFile = nodeExecFile): Promise<{ sha: string; branch?: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  const git = (args: string[]) =>
    new Promise<string>((resolve, reject) =>
      execFile('git', args, { cwd: clone, env, timeout: 10_000 }, (error, stdout) => {
        if (error) reject(new Error(error.message));
        else resolve(stdout.trim());
      })
    );
  return Promise.all([git(['rev-parse', '--verify', 'HEAD']), git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')]).then(
    ([sha, branch]) => ({ sha, ...(branch ? { branch } : {}) })
  );
}

/**
 * Custom commands the reader confirmed, by SHA-256, kept by main outside the preferences the renderer writes. A new or
 * changed command runs only after `confirm` (a native dialog quoting it) says yes; an edited command asks again.
 */
export function createCommandApprovals(store: {
  load: () => string[];
  save: (hashes: string[]) => void;
  confirm: (command: string) => Promise<boolean>;
}) {
  const hash = (command: string) => createHash('sha256').update(command).digest('hex');
  return async (command: string): Promise<boolean> => {
    const key = hash(command);
    const approved = new Set(store.load());
    if (approved.has(key)) return true;
    if (!(await store.confirm(command))) return false;
    approved.add(key);
    store.save([...approved].slice(-20));
    return true;
  };
}

export interface OpenInEditorDeps {
  /** The linked clone's folder for `owner/name`, from Settings › Repositories › Local clone. */
  clonePath: (repo: string) => string | undefined;
  preference: () => EditorPreference;
  realpath: (path: string) => Promise<string>;
  cloneHead: (clone: string) => Promise<{ sha: string; branch?: string }>;
  openExternal: (url: string) => Promise<void>;
  run: (file: string, args: string[]) => Promise<void>;
  /** The program a custom command names, found the way the CLI providers are. */
  resolveProgram: (file: string) => Promise<string>;
  /**
   * Whether the reader confirmed this exact custom command in a dialog main shows. Preferences are written by the
   * renderer, so a command is never run on their word alone.
   */
  approveCommand: (command: string) => Promise<boolean>;
  path?: typeof nodePath;
}

export function createOpenInEditor(deps: OpenInEditorDeps) {
  return async function openInEditor(raw: unknown): Promise<OpenInEditorResult> {
    let request: ReturnType<typeof validateRequest>;
    try {
      request = validateRequest(raw);
    } catch (error) {
      if (error instanceof EditorRefusal) return { status: 'refused', message: error.message };
      throw error;
    }
    // A fork PR may have both clones linked: prefer the one already at the PR's head.
    const linked = [request.repo, request.headRepo]
      .filter((name): name is string => !!name)
      .map((name) => ({ repo: name, clone: deps.clonePath(name) }))
      .filter((entry): entry is { repo: string; clone: string } => !!entry.clone)
      .filter((entry, i, all) => all.findIndex((other) => other.clone === entry.clone) === i);
    if (!linked.length) return { status: 'no-clone', repo: request.repo };
    const preference = deps.preference();
    let { repo, clone } = linked[0];
    try {
      if (request.headSha && (!request.force || linked.length > 1)) {
        const heads = await Promise.all(linked.map((entry) => deps.cloneHead(entry.clone).catch(() => undefined)));
        const at = heads.findIndex((head) => head?.sha.toLowerCase() === request.headSha?.toLowerCase());
        if (at >= 0) ({ repo, clone } = linked[at]);
        else if (!request.force) {
          const head = heads[0];
          if (!head) return { status: 'failed', message: `Cannot read which commit your clone at ${clone} is on.` };
          return { status: 'not-at-head', repo, branch: head.branch, cloneHead: head.sha, headSha: request.headSha };
        }
      }
      const target = await resolveInClone(clone, request.path, deps.realpath, deps.path);
      if (preference.kind === 'custom') {
        const command = preference.command ?? '';
        const { file, args } = customCommandArgs(command, {
          path: target.absolute,
          line: request.line,
          column: request.column,
        });
        if (!(await deps.approveCommand(command)))
          return { status: 'refused', message: 'The custom command was not confirmed, so nothing ran.' };
        await deps.run(await deps.resolveProgram(file), args);
      } else {
        const url = editorUrl(preference, { ...target, line: request.line, column: request.column }, deps.path);
        await deps.openExternal(url).catch(() => {
          throw new Error(
            `Cannot open ${editorName(preference)}. Check that it is installed, or choose another editor in Settings › Integrations.`
          );
        });
      }
      return { status: 'opened', editor: editorName(preference) };
    } catch (error) {
      if (error instanceof EditorRefusal) return { status: 'refused', message: error.message };
      const name = editorName(preference);
      return {
        status: 'failed',
        message: error instanceof Error && error.message ? error.message : `Cannot open ${name}.`,
      };
    }
  };
}

/**
 * Opens a worktree's folder in the editor (Open in worktree's notice). VS Code, Cursor and Zed open a folder from their
 * `file` URL; a custom command gets the folder as `{path}`, at line 1. JetBrains Toolbox has no URL that opens a
 * folder, so it is refused with the path to open by hand. The folder must be one main already checked.
 */
export async function openFolderInEditor(
  deps: Pick<OpenInEditorDeps, 'preference' | 'realpath' | 'openExternal' | 'run' | 'resolveProgram' | 'approveCommand'>,
  folder: string
): Promise<OpenInEditorResult> {
  const preference = deps.preference();
  try {
    const root = await deps.realpath(folder).catch(() => {
      throw new EditorRefusal(`Cannot open ${folder}.`);
    });
    if (preference.kind === 'custom') {
      const command = preference.command ?? '';
      const { file, args } = customCommandArgs(command, { path: root, line: 1, column: 1 });
      if (!(await deps.approveCommand(command)))
        return { status: 'refused', message: 'The custom command was not confirmed, so nothing ran.' };
      await deps.run(await deps.resolveProgram(file), args);
    } else if (preference.kind === 'jetbrains') {
      throw new EditorRefusal(`${editorName(preference)} can’t open a folder from Gnosis. Open ${root} from the IDE.`);
    } else {
      await deps.openExternal(`${preference.kind}://file${urlPath(root)}`).catch(() => {
        throw new Error(
          `Cannot open ${editorName(preference)}. Check that it is installed, or choose another editor in Settings › Integrations.`
        );
      });
    }
    return { status: 'opened', editor: editorName(preference) };
  } catch (error) {
    if (error instanceof EditorRefusal) return { status: 'refused', message: error.message };
    return {
      status: 'failed',
      message: error instanceof Error && error.message ? error.message : `Cannot open ${editorName(preference)}.`,
    };
  }
}
