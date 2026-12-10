import { useSyncExternalStore } from 'react';
import type { OpenWorktreeResult, WorktreePhase, WorktreePr } from './pr-worktree';
import { drawerState, setDrawerState } from './terminal-client';

/**
 * Open in worktree's flow (components/PrWorktreeFlow.tsx renders it): one at a time, started from anywhere. A PR that
 * already has a linked worktree goes there instead: the tab showing it handles `gnosis-go-to-worktree`.
 *
 * Progress comes from main as each step starts (`onWorktreeProgress`): fetching, creating, copying. Starting the saved
 * setup command is the last step, run from here. A failure keeps the dialog open on the step it happened in.
 */
export const flowMessage = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export type FlowState =
  | { kind: 'working'; pr: WorktreePr; phases: WorktreePhase[]; since: number }
  | { kind: 'failed'; pr: WorktreePr; phases: WorktreePhase[]; phase?: WorktreePhase; message: string; cancelled?: boolean }
  | { kind: 'no-clone'; pr: WorktreePr; repo: string; error?: string }
  | { kind: 'cloning'; pr: WorktreePr; repo: string; progress?: string }
  | { kind: 'choose-remote'; pr: WorktreePr; repo: string; remotes: { name: string; url: string }[] };
let state: FlowState | undefined;
const listeners = new Set<() => void>();
export function publishFlow(next: FlowState | undefined | ((current: FlowState | undefined) => FlowState | undefined)) {
  state = typeof next === 'function' ? next(state) : next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readFlow = (): FlowState | undefined => state;
export const useFlowState = () => useSyncExternalStore(subscribe, readFlow);

export type OpenedWorktree = Extract<OpenWorktreeResult, { status: 'opened' }> & {
  /** What happened to the saved setup command: started in the drawer, or why not. Empty when there is none. */
  setup: string;
};
type Opened = (result: OpenedWorktree, pr: WorktreePr) => void;
let opened: Opened | undefined;
/** The mounted flow's handler for a worktree that is ready. */
export function setFlowOpened(handler: Opened) {
  opened = handler;
  return () => {
    if (opened === handler) opened = undefined;
  };
}

const enter = (pr: WorktreePr, phase: WorktreePhase) =>
  publishFlow((now) =>
    now?.kind === 'working' && now.pr.url === pr.url
      ? { ...now, phases: [...now.phases.filter((seen) => seen !== phase), phase], since: Date.now() }
      : now
  );

/** Creates the PR's worktree, or opens the one it has: main decides, and the flow asks what it needs on the way. */
export async function startPrWorktree(pr: WorktreePr, remote?: string): Promise<void> {
  if (state?.kind === 'working') return;
  publishFlow({ kind: 'working', pr, phases: [], since: Date.now() });
  const off: unknown = window.electronAPI.onWorktreeProgress?.(({ phase }) => enter(pr, phase));
  let result: OpenWorktreeResult;
  try {
    result = await window.electronAPI.openPrWorktree({ pr, ...(remote ? { remote } : {}) });
  } catch (error) {
    result = { status: 'failed', message: flowMessage(error) };
  } finally {
    if (typeof off === 'function') (off as () => void)();
  }
  const now = readFlow();
  const phases = now?.kind === 'working' ? now.phases : [];
  if (result.status === 'opened') {
    // The saved setup command starts in the new worktree's terminal (main asks once before it runs a command).
    let setup = '';
    if (result.created && result.setupCommand) {
      enter(pr, 'setup');
      try {
        const terminal = await window.electronAPI.runWorktreeSetup(result.repo, result.path);
        setup = terminal ? `Running ${result.setupCommand} in the terminal drawer.` : 'Setup did not start.';
        // Visibly: the Worktree tab it lands on opens its drawer on the setup's terminal.
        if (terminal) setDrawerState(result.path, { ...drawerState(result.path), open: true, active: terminal.id });
      } catch (error) {
        setup = `Setup did not start: ${flowMessage(error)}`;
      }
    }
    publishFlow(undefined);
    opened?.({ ...result, setup }, pr);
  } else if (result.status === 'no-clone') publishFlow({ kind: 'no-clone', pr, repo: result.repo });
  else if (result.status === 'choose-remote') publishFlow({ kind: 'choose-remote', pr, repo: result.repo, remotes: result.remotes });
  else
    publishFlow({
      kind: 'failed',
      pr,
      phases,
      message: result.message,
      ...(result.phase ? { phase: result.phase } : {}),
      ...(result.cancelled ? { cancelled: true } : {}),
    });
}

/**
 * Open in worktree, from any entry point (the PR header, a PR's menu, the palette, ⌘⇧W): the tab showing the PR goes
 * to its worktree when it has one; otherwise the worktree is made.
 */
export function requestPrWorktree(pr: WorktreePr) {
  const handled = !window.dispatchEvent(new CustomEvent<WorktreePr>('gnosis-go-to-worktree', { detail: pr, cancelable: true }));
  if (!handled) void startPrWorktree(pr);
}
