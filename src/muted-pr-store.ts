import { createHash, randomUUID } from 'node:crypto';
import type { StateStorage } from './app-data-store';
import type { ReviewMember } from '../lib/workbench';
import { MUTE_BATCH_LIMIT, type MutedPr, type MutedPrSummary, type MutePrRequest } from '../lib/muted-prs';
import { deepFreeze } from '../lib/deep-freeze';

function validMember(value: unknown): value is ReviewMember {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  const fields = [
    'url',
    'repo',
    'headRepo',
    'baseRepo',
    'headSha',
    'baseSha',
    'baseBranch',
    'headBranch',
    'title',
    'description',
    'author',
    'createdAt',
    'updatedAt',
  ];
  return (
    fields.every((key) => typeof m[key] === 'string') &&
    m.url === `https://github.com/${String(m.repo)}/pull/${String(m.number)}` &&
    /^[\w.-]+\/[\w.-]+$/.test(String(m.repo)) &&
    typeof m.number === 'number' &&
    Number.isSafeInteger(m.number) &&
    m.number > 0 &&
    ['open', 'closed'].includes(String(m.state)) &&
    typeof m.merged === 'boolean' &&
    typeof m.isDraft === 'boolean' &&
    ['labels', 'requestedReviewers', 'requestedTeams'].every(
      (key) => Array.isArray(m[key]) && (m[key] as unknown[]).every((value) => typeof value === 'string')
    )
  );
}

interface StoredMutedPr {
  member: ReviewMember;
  mutedAt: string;
}
/** One saved row. `seq` keeps the order PRs were first muted in. */
interface SavedMutedPr extends StoredMutedPr {
  seq: number;
}
interface MutedIndex {
  urls: ReadonlySet<string>;
  rows: readonly MutedPr[];
  members: ReadonlyMap<string, Readonly<ReviewMember>>;
  entries: readonly SavedMutedPr[];
}
const summary = ({ url, repo, number, title, author, state, merged, isDraft }: ReviewMember): MutedPrSummary => ({
  url,
  repo,
  number,
  title,
  author,
  state,
  merged,
  isDraft,
});
/** `entries` must be in `seq` order. */
function indexOf(entries: SavedMutedPr[]): MutedIndex {
  const frozen = deepFreeze(entries);
  return Object.freeze({
    urls: new Set(frozen.map((entry) => entry.member.url)),
    rows: deepFreeze(frozen.map((entry) => ({ member: summary(entry.member), mutedAt: entry.mutedAt }))),
    members: new Map(frozen.map((entry) => [entry.member.url, entry.member])),
    entries: frozen,
  });
}
export const mutedPrsName = (account: string) =>
  `muted-prs:${createHash('sha256').update(account.toLowerCase()).digest('hex')}`;

/**
 * User muted PRs have a lifetime independent of GitHub discovery and its cache. Each full PR is saved,
 * because its description is part of the briefing key after an unmute. Reads share one frozen index per
 * account, rebuilt only when a change is saved; a change saves only the rows it touches.
 */
export function createMutedPrStore(storage: StateStorage, now = Date.now) {
  const accounts = new Map<string, MutedIndex>();
  // The renderer only sees summaries. Keep the removed rows here for the
  // short-lived undo action, including their original dates and order.
  const undos = new Map<string, { account: string; removed: SavedMutedPr[] }>();
  const load = (account: string): MutedIndex => {
    const key = account.toLowerCase();
    const cached = accounts.get(key);
    if (cached) return cached;
    const saved = storage.take(mutedPrsName(account));
    const rows = saved && typeof saved === 'object' ? (saved as { entries?: unknown }).entries : undefined;
    const entries = (rows && typeof rows === 'object' ? Object.values(rows) : [])
      .filter((entry: unknown): entry is SavedMutedPr => {
        if (!entry || typeof entry !== 'object') return false;
        const value = entry as Record<string, unknown>;
        return typeof value.mutedAt === 'string' && typeof value.seq === 'number' && validMember(value.member);
      })
      .sort((a, b) => a.seq - b.seq);
    const index = indexOf([...new Map(entries.map((entry) => [entry.member.url, entry])).values()]);
    accounts.set(key, index);
    return index;
  };
  return {
    /** Muted URLs and the rows the Muted PRs page shows. Frozen and shared: never change them. */
    index: (account: string): Pick<MutedIndex, 'urls' | 'rows'> => load(account),
    /** The full saved PR, for restoring it after an unmute. Frozen and shared. */
    member: (account: string, url: string): Readonly<ReviewMember> | undefined => load(account).members.get(url),
    set(account: string, request: MutePrRequest, offerUndo = false) {
      /* eslint-disable @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-unnecessary-boolean-literal-compare -- IPC is an untrusted runtime boundary */
      if (request.muted === true && 'undo' in request) {
        const undo = undos.get(request.undo);
        if (!undo || undo.account !== account.toLowerCase()) throw new Error('This change can no longer be undone.');
        const current = load(account);
        if (undo.removed.some(row => current.urls.has(row.member.url))) throw new Error('A PR has already been muted again.');
        const put = Object.fromEntries(undo.removed.map(row => [row.member.url, row]));
        storage.patch(mutedPrsName(account), { put, remove: [] });
        accounts.set(account.toLowerCase(), indexOf([...current.entries, ...undo.removed].sort((a, b) => a.seq - b.seq)));
        undos.delete(request.undo);
        return;
      }
      const valid =
        request.muted === true
          ? Array.isArray(request.members) &&
            request.members.length > 0 &&
            request.members.length <= MUTE_BATCH_LIMIT &&
            request.members.every(validMember)
          : request.muted === false &&
            Array.isArray(request.urls) &&
            request.urls.length > 0 &&
            request.urls.length <= MUTE_BATCH_LIMIT &&
            request.urls.every((url) => typeof url === 'string');
      /* eslint-enable @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-unnecessary-boolean-literal-compare */
      if (!valid) throw new Error('Choose valid GitHub PRs to mute.');
      const previousIndex = load(account);
      const entries = new Map(previousIndex.entries.map((entry) => [entry.member.url, entry]));
      let next = Math.max(-1, ...[...entries.values()].map((entry) => entry.seq)) + 1;
      // Reserve the positions of recently unmuted PRs until their undo expires.
      for (const undo of undos.values()) {
        if (undo.account === account.toLowerCase()) next = Math.max(next, ...undo.removed.map(row => row.seq + 1));
      }
      const put: Record<string, SavedMutedPr> = {};
      const remove: string[] = [];
      if (request.muted)
        for (const member of request.members) {
          const previous = entries.get(member.url);
          // A re-mute keeps its place and its original time.
          const entry = {
            seq: previous?.seq ?? next++,
            member: structuredClone(member),
            mutedAt: previous?.mutedAt ?? new Date(now()).toISOString(),
          };
          entries.set(member.url, entry);
          put[member.url] = entry;
        }
      else for (const url of request.urls) if (entries.delete(url)) remove.push(url);
      if (!Object.keys(put).length && !remove.length) return;
      storage.patch(mutedPrsName(account), { put, remove });
      accounts.set(account.toLowerCase(), indexOf([...entries.values()]));
      if (request.muted) {
        // A later mute supersedes the old undo even if the PR is unmuted again.
        for (const [id, undo] of undos) {
          if (undo.account === account.toLowerCase() && undo.removed.some(row => row.member.url in put)) undos.delete(id);
        }
        return;
      }
      if (!offerUndo) return;
      const removed = previousIndex.entries.filter(row => !entries.has(row.member.url));
      const token = randomUUID();
      undos.set(token, { account: account.toLowerCase(), removed });
      let retained = 0;
      for (const [id, undo] of [...undos].reverse()) {
        retained += undo.removed.length;
        if (retained > MUTE_BATCH_LIMIT) undos.delete(id);
      }
      while (undos.size > 20) undos.delete(undos.keys().next().value as string);
      return token;
    },
  };
}
export type MutedPrStore = ReturnType<typeof createMutedPrStore>;
