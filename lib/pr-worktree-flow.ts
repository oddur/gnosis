import { useSyncExternalStore } from 'react';
import { toast } from '../components/ui/toast';
import type { OpenWorktreeResult, WorktreePr } from './pr-worktree';

/**
 * Open in worktree's flow (components/PrWorktreeFlow.tsx renders it): one at a time, started from anywhere. A PR that
 * already has a linked worktree goes there instead: the tab showing it handles `gnosis-go-to-worktree`.
 */
export const flowMessage = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export type FlowState =
  | { kind: 'working'; pr: WorktreePr; text: string }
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
export const useFlowState = () => useSyncExternalStore(subscribe, () => state);

type Opened = (result: Extract<OpenWorktreeResult, { status: 'opened' }>, pr: WorktreePr) => void;
let opened: Opened | undefined;
/** The mounted flow's handler for a worktree that is ready. */
export function setFlowOpened(handler: Opened) {
  opened = handler;
  return () => {
    if (opened === handler) opened = undefined;
  };
}

/** Creates the PR's worktree, or opens the one it has: main decides, and the flow asks what it needs on the way. */
export async function startPrWorktree(pr: WorktreePr, remote?: string): Promise<void> {
  if (state?.kind === 'working') return;
  publishFlow({ kind: 'working', pr, text: `Checking out ${pr.headBranch}…` });
  let result: OpenWorktreeResult;
  try {
    result = await window.electronAPI.openPrWorktree({ pr, ...(remote ? { remote } : {}) });
  } catch (error) {
    result = { status: 'failed', message: flowMessage(error) };
  }
  if (result.status === 'opened') {
    publishFlow(undefined);
    opened?.(result, pr);
  } else if (result.status === 'no-clone') publishFlow({ kind: 'no-clone', pr, repo: result.repo });
  else if (result.status === 'choose-remote') publishFlow({ kind: 'choose-remote', pr, repo: result.repo, remotes: result.remotes });
  else {
    publishFlow(undefined);
    toast.add({ type: 'error', title: `Could not open PR #${pr.number} in a worktree`, description: result.message });
  }
}

/**
 * Open in worktree, from any entry point (the PR header, a PR's menu, the palette, ⌘⇧W): the tab showing the PR goes
 * to its worktree when it has one; otherwise the worktree is made.
 */
export function requestPrWorktree(pr: WorktreePr) {
  const handled = !window.dispatchEvent(new CustomEvent<WorktreePr>('gnosis-go-to-worktree', { detail: pr, cancelable: true }));
  if (!handled) void startPrWorktree(pr);
}
