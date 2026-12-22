import { useContext, useSyncExternalStore } from 'react';
import { ReviewDraftScope } from './session-drafts';
import { PROVIDERS, type ModelId, type Provider } from './models';
import type { SuggestionDraftRequest } from './pr-changes';

/**
 * Chat-drafted suggestions on their way to a comment composer (#405, phase 5), keyed by the composer's draft key.
 *
 * Suggest a change… starts a run here and opens the composer; Use as suggestion (file chat) offers lines that are
 * ready at once. The composer takes a ready draft only when the lines it was drafted from still read the same
 * (`sent`), and then it is unsaved text in the composer, labelled as generated: nothing here posts or commits.
 *
 * Keys are scoped (`useSuggestionKey`): the review draft scope (a tab and subject, lib/session-drafts.tsx) and the
 * composer's own key, which names the PR. A draft never lands in another tab's or PR's composer.
 */
export function useSuggestionKey() {
  const scope = useContext(ReviewDraftScope);
  return (key: string) => `${scope}\u0000${key}`;
}
/** A ready draft nobody took (its composer closed) is forgotten after this long. */
const READY_LIFETIME_MS = 15_000;
export type SuggestionDraftState =
  | { status: 'running'; label: string; requestId: string }
  | { status: 'ready'; label: string; lines: string[]; sent: readonly string[] }
  | { status: 'failed'; message: string };

const drafts = new Map<string, SuggestionDraftState>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
function set(key: string, state: SuggestionDraftState | undefined) {
  if (state) drafts.set(key, state);
  else drafts.delete(key);
  emit();
  if (state?.status === 'ready')
    setTimeout(() => {
      if (drafts.get(key) === state) set(key, undefined);
    }, READY_LIFETIME_MS);
}

/** The model's name as the picker shows it, such as "Sonnet 5.5". */
export function chatModelLabel(provider: Provider, model: ModelId) {
  const models = (PROVIDERS as Partial<typeof PROVIDERS>)[provider]?.models as
    | readonly { id: string; label: string }[]
    | undefined;
  return models?.find((entry) => entry.id === model)?.label ?? model;
}

/** Starts drafting a suggestion for the composer at `key`. One run per composer: a new one stops the last. */
export async function draftSuggestion(key: string, request: Omit<SuggestionDraftRequest, 'requestId'>) {
  stopSuggestionDraft(key);
  const requestId = crypto.randomUUID();
  const label = chatModelLabel(request.provider, request.model);
  set(key, { status: 'running', label, requestId });
  const mine = () => {
    const current = drafts.get(key);
    return current?.status === 'running' && current.requestId === requestId;
  };
  try {
    const result: unknown = await window.electronAPI.draftPrSuggestion({ ...request, requestId });
    if (!mine()) return;
    const lines = result && typeof result === 'object' && 'lines' in result ? result.lines : undefined;
    if (!Array.isArray(lines) || lines.some((line) => typeof line !== 'string'))
      set(key, { status: 'failed', message: 'The suggestion came back unreadable, so nothing was drafted.' });
    else set(key, { status: 'ready', label, lines: lines as string[], sent: request.lines });
  } catch (error) {
    if (!mine()) return;
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('GNOSIS_CANCELLED')) set(key, undefined);
    else
      set(key, { status: 'failed', message: message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
  }
}

/** Lines a model already wrote (Use as suggestion in file chat), for the composer at `key`. */
export function offerSuggestion(key: string, offer: { lines: string[]; sent: readonly string[]; label: string }) {
  stopSuggestionDraft(key);
  set(key, { status: 'ready', ...offer });
}

/** Stops a run for the composer at `key` (closing the composer stops it too), and forgets its draft. */
export function stopSuggestionDraft(key: string) {
  const current = drafts.get(key);
  if (current?.status === 'running') void window.electronAPI.cancelChat(current.requestId).catch(() => {});
  if (current) set(key, undefined);
}

export const clearSuggestionDraft = (key: string) => {
  if (drafts.get(key)?.status !== 'running') set(key, undefined);
};

export function useSuggestionDraft(key: string | undefined) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (key ? drafts.get(key) : undefined)
  );
}

/**
 * A file chat answer's suggestion, on its way to its file's diff (Use as suggestion): the composer opens there on the
 * selection's lines once the file checks they still read as selected. Keyed by the file's revision key.
 */
export interface ChatSuggestionOffer {
  id: string;
  startLine: number;
  line: number;
  /** The selection as file chat quoted it (lib/chat-selection.ts), without its location line. */
  code: string;
  lines: string[];
  label: string;
  /** When it was made (Date.now()). */
  at: number;
}
const offers = new Map<string, ChatSuggestionOffer & { owner: string }>();
/** How long the file waits for its text and diff before it refuses an offer, and how long an offer lives at all. */
export const CHAT_OFFER_WAIT_MS = 5_000;
const CHAT_OFFER_LIFETIME_MS = 10_000;
/** Offers `offer` to the file at `fileKey` (a scoped key, `useSuggestionKey`), from the view `owner`. */
export function offerChatSuggestion(owner: string, fileKey: string, offer: Omit<ChatSuggestionOffer, 'id' | 'at'>) {
  const id = crypto.randomUUID();
  offers.set(fileKey, { ...offer, id, at: Date.now(), owner });
  emit();
  // A jump that never lands (the reader moved on, the file is gone) leaves nothing behind for a later visit.
  setTimeout(() => takeChatSuggestion(fileKey, id), CHAT_OFFER_LIFETIME_MS);
}
/** Forgets an offer: taken by its file, expired, or the reader moved to another file. */
export function takeChatSuggestion(fileKey: string, id?: string) {
  if (!offers.has(fileKey) || (id && offers.get(fileKey)?.id !== id)) return;
  offers.delete(fileKey);
  emit();
}
/** Drops the offers view `owner` made, but the one for `fileKey`: its reader navigated to another file. */
export function keepChatSuggestionFor(owner: string, fileKey: string | undefined) {
  let changed = false;
  for (const [key, offer] of offers)
    if (offer.owner === owner && key !== fileKey) {
      offers.delete(key);
      changed = true;
    }
  if (changed) emit();
}
export function useChatSuggestionOffer(fileKey: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => offers.get(fileKey)
  );
}
