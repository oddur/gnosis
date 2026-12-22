/**
 * Settings › Integrations › Editor (#405 phase 2): the editor **Open in <editor>** launches. Pure, so main, the
 * renderer and unit tests share one reading of `preferences.json`. Main reads the saved value itself when it opens a
 * file: the renderer never hands it a command to run.
 */
export const EDITOR_KINDS = ['vscode', 'cursor', 'zed', 'jetbrains', 'custom'] as const;
export type EditorKind = (typeof EDITOR_KINDS)[number];

/**
 * JetBrains Toolbox's tool tags for `jetbrains://<tag>/navigate/reference`. Toolbox routes the link to the IDE that
 * has the project open, or opens it there.
 */
export const JETBRAINS_IDES = [
  { tag: 'idea', name: 'IntelliJ IDEA' },
  { tag: 'web-storm', name: 'WebStorm' },
  { tag: 'pycharm', name: 'PyCharm' },
  { tag: 'goland', name: 'GoLand' },
  { tag: 'php-storm', name: 'PhpStorm' },
  { tag: 'rubymine', name: 'RubyMine' },
  { tag: 'clion', name: 'CLion' },
  { tag: 'rd', name: 'Rider' },
  { tag: 'rustrover', name: 'RustRover' },
] as const;
export type JetBrainsIde = (typeof JETBRAINS_IDES)[number]['tag'];

export interface EditorPreference {
  kind: EditorKind;
  /** The JetBrains IDE, when `kind` is `jetbrains`. */
  jetbrainsIde?: JetBrainsIde;
  /** The custom command, with `{path}`, `{line}` and `{column}`, when `kind` is `custom`. */
  command?: string;
}

/** A request Gnosis will not carry out, with the reason to show. */
export class EditorRefusal extends Error {}

export const DEFAULT_EDITOR: Readonly<EditorPreference> = { kind: 'vscode' };
export const CUSTOM_COMMAND_LIMIT = 1000;

const KIND_NAMES: Record<Exclude<EditorKind, 'jetbrains' | 'custom'>, string> = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  zed: 'Zed',
};

/** The saved preference, with unknown kinds and IDEs replaced by the defaults. */
export function editorPreference(preferences: unknown): EditorPreference {
  const p = (preferences && typeof preferences === 'object' ? preferences : {}) as Record<string, unknown>;
  const raw = (p.editor && typeof p.editor === 'object' ? p.editor : {}) as Record<string, unknown>;
  const kind = EDITOR_KINDS.includes(raw.kind as EditorKind) ? (raw.kind as EditorKind) : DEFAULT_EDITOR.kind;
  const ide = JETBRAINS_IDES.some((entry) => entry.tag === raw.jetbrainsIde) ? (raw.jetbrainsIde as JetBrainsIde) : 'idea';
  const command = typeof raw.command === 'string' ? raw.command.slice(0, CUSTOM_COMMAND_LIMIT) : '';
  return {
    kind,
    ...(kind === 'jetbrains' || raw.jetbrainsIde ? { jetbrainsIde: ide } : {}),
    // Kept while another editor is chosen, so switching back does not lose it.
    ...(command ? { command } : {}),
  };
}

/** "VS Code", "WebStorm", or "your editor" for a custom command: the name in **Open in <editor>**. */
export function editorName(preference: EditorPreference): string {
  if (preference.kind === 'jetbrains')
    return JETBRAINS_IDES.find((entry) => entry.tag === preference.jetbrainsIde)?.name ?? 'IntelliJ IDEA';
  if (preference.kind === 'custom') return 'editor';
  return KIND_NAMES[preference.kind];
}

/** What a renderer action asks main to open. Main validates every field again. */
export interface OpenInEditorRequest {
  /** The PR's base repository, `owner/name`. */
  repo: string;
  /** The PR's head repository, tried when no clone is linked for the base. */
  headRepo?: string;
  /** The file's path in the repository, as GitHub lists it. */
  path: string;
  line: number;
  column?: number;
  /** The PR's head commit. A clone elsewhere is reported before anything opens. */
  headSha?: string;
  /** Open even though the clone is not at `headSha`: the reader chose **Open anyway**. */
  force?: boolean;
  /** A Local work worktree's folder: main opens the file there, if the folder is a listed worktree of `repo`. */
  worktree?: string;
}

export type OpenInEditorResult =
  | { status: 'opened'; editor: string }
  | { status: 'no-clone'; repo: string }
  | { status: 'not-at-head'; repo: string; branch?: string; cloneHead: string; headSha: string }
  | { status: 'refused'; message: string }
  | { status: 'failed'; message: string };

/**
 * Splits a custom command into its program and arguments, as a POSIX shell reads words, with nothing else a shell does:
 * no variables, globs, pipes, redirections or command substitution. Single quotes keep everything; double quotes keep
 * everything but `\"` and `\\`; a backslash outside quotes keeps the next character.
 */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let word = '',
    started = false,
    quote: "'" | '"' | undefined;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
    } else if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === '\\' && (command[i + 1] === '"' || command[i + 1] === '\\')) word += command[++i];
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === '\\' && i + 1 < command.length) {
      word += command[++i];
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new EditorRefusal('The command has an unclosed quote.');
  if (started) words.push(word);
  return words;
}

/** A program named alone, looked up on the PATH: a plain word, with nothing a shell or a path would read. */
export const PROGRAM_NAME = /^[\w.+-]+$/;
/** An absolute program path, POSIX or Windows. A relative path would depend on the folder Gnosis started in. */
export const isAbsoluteProgram = (program: string) => /^(\/|[a-z]:[\\/]|\\\\)/i.test(program);

/** Whether a custom command can run: a program, and `{path}` somewhere in it. Settings shows the same message. */
export function customCommandProblem(command: string | undefined): string | undefined {
  if (!command?.trim()) return 'Enter a command for your editor.';
  let words: string[];
  try {
    words = splitCommand(command);
  } catch (error) {
    return (error as Error).message;
  }
  if (!words.length) return 'Enter a command for your editor.';
  const [program, ...args] = words;
  if (/\{(path|line|column)\}/.test(program)) return 'The program cannot contain {path}, {line} or {column}.';
  if (!PROGRAM_NAME.test(program) && !isAbsoluteProgram(program))
    return 'Name the program alone, such as code, or give its full path.';
  if (!args.some((word) => word.includes('{path}'))) return 'Add {path} where the file’s path goes.';
  return undefined;
}

/**
 * The program and arguments for a custom command. Each placeholder is replaced inside the word it is in, after the
 * command is split, in one pass: a path with spaces, quotes, `;` or `{line}` in it stays one argument, as it is.
 */
export function customCommandArgs(
  command: string,
  values: { path: string; line: number; column: number }
): { file: string; args: string[] } {
  const problem = customCommandProblem(command);
  if (problem) throw new EditorRefusal(problem);
  const fill = (word: string) =>
    word.replace(/\{(path|line|column)\}/g, (_, name: 'path' | 'line' | 'column') => String(values[name]));
  const [file, ...args] = splitCommand(command).map(fill);
  return { file, args };
}
