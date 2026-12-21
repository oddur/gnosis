import { isWorktreeUrl, worktreePath } from './local-url';
import { createContext, useSyncExternalStore } from 'react';
import { DEFAULT_EDITOR, editorName, editorPreference, type EditorPreference, type OpenInEditorResult } from './editor-preference';
import type { Preferences } from './types';

/**
 * Open in editor (#405 phase 2), the renderer's side. Every entry point (a file header, a diff line's context menu, a
 * review thread, the command palette) calls `openInEditor`; one dialog (components/OpenInEditorDialog.tsx) shows what
 * main answered when it did not open the file: no linked clone, or a clone that is not at the PR's head.
 */
export interface EditorTarget {
  /** The PR, for `gh pr checkout <number>`. */
  prUrl: string;
  repo: string;
  headRepo?: string;
  headSha: string;
  path: string;
  line: number;
  column?: number;
}
/** The PR a diff shows, for the review threads inside it: each adds its own path and line. */
export const EditorPrContext = createContext<Omit<EditorTarget, 'path' | 'line' | 'column'> | undefined>(undefined);

export type EditorPrompt =
  | { kind: 'not-at-head'; target: EditorTarget; branch?: string; cloneHead: string }
  | { kind: 'no-clone'; target: EditorTarget; repo: string }
  | { kind: 'error'; target: EditorTarget; message: string };

let prompt: EditorPrompt | undefined;
const listeners = new Set<() => void>();
const publish = (next: EditorPrompt | undefined) => {
  prompt = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useEditorPrompt = () => useSyncExternalStore(subscribe, () => prompt);
export const dismissEditorPrompt = () => publish(undefined);

/**
 * `gh pr checkout <PR URL>`, run in the clone, puts it on the PR's head. The URL, not the number, so it also works in a
 * clone of a fork, whose own repository has no such PR.
 */
export const checkoutCommand = (prUrl: string) => `gh pr checkout ${prUrl}`;

/** The PR's base repository, from its metadata or its URL. */
export function prRepository(prUrl: string, baseRepo?: string): string | undefined {
  return baseRepo ?? /github\.com\/([\w.-]+\/[\w.-]+)\/pull\//.exec(prUrl)?.[1];
}

/**
 * The first changed line of a patch on the new side, for a file opened without a chosen line: its first added line, or
 * where its first deletion was. 1 without a patch.
 */
export function firstChangedLine(patch: string | undefined): number {
  let line = 0;
  for (const text of patch?.split('\n') ?? []) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) line = Number(hunk[1]);
    else if (!line) continue;
    else if (text.startsWith('+') || text.startsWith('-')) return Math.max(1, line);
    else if (!text.startsWith('\\')) line++;
  }
  return Math.max(1, line);
}

/**
 * Asks main to open the target. `force` is **Open anyway**: the reader saw that the clone is elsewhere. Resolves with
 * main's answer once any prompt is published.
 */
export async function openInEditor(target: EditorTarget, force = false): Promise<OpenInEditorResult> {
  let result: OpenInEditorResult;
  try {
    // Only the keys that are set: the request crosses IPC as it is.
    result = await window.electronAPI.openInEditor(
      isWorktreeUrl(target.prUrl)
        ? // A worktree (Local work): its own folder, as it is on disk. There is no PR head to check.
          {
            repo: target.repo,
            path: target.path,
            line: target.line,
            ...(target.column !== undefined ? { column: target.column } : {}),
            worktree: worktreePath(target.prUrl),
          }
        : {
            repo: target.repo,
            ...(target.headRepo && target.headRepo !== target.repo ? { headRepo: target.headRepo } : {}),
            path: target.path,
            line: target.line,
            ...(target.column !== undefined ? { column: target.column } : {}),
            headSha: target.headSha,
            force,
          }
    );
  } catch (error) {
    result = { status: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
  if (result.status === 'opened') publish(undefined);
  else if (result.status === 'not-at-head')
    publish({ kind: 'not-at-head', target, branch: result.branch, cloneHead: result.cloneHead });
  else if (result.status === 'no-clone') publish({ kind: 'no-clone', target, repo: result.repo });
  else publish({ kind: 'error', target, message: result.message });
  return result;
}

/**
 * The chosen editor, kept current with Settings: "VS Code" in **Open in VS Code**. One shared read: every file header
 * asks, and preferences are read once and then followed through `gnosis-preferences-changed`.
 */
let preference: EditorPreference = DEFAULT_EDITOR;
let preferenceRead = false;
const preferenceListeners = new Set<() => void>();
function subscribePreference(listener: () => void) {
  preferenceListeners.add(listener);
  if (!preferenceRead) {
    preferenceRead = true;
    const apply = (prefs: unknown) => {
      preference = editorPreference(prefs);
      preferenceListeners.forEach((each) => each());
    };
    window.addEventListener('gnosis-preferences-changed', (event) => apply((event as CustomEvent<Preferences>).detail));
    void Promise.resolve()
      .then(() => window.electronAPI.loadPreferences())
      .then(apply)
      .catch(() => {});
  }
  return () => {
    preferenceListeners.delete(listener);
  };
}
export const useEditorPreference = () => useSyncExternalStore(subscribePreference, () => preference);

/** "Open in VS Code", or "Open in editor" for a custom command. */
export const openInEditorLabel = (preference: EditorPreference) => `Open in ${editorName(preference)}`;
export const useOpenInEditorLabel = () => openInEditorLabel(useEditorPreference());
