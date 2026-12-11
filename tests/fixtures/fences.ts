import type { FenceCard, FencesResult } from '../../lib/fences';
import type { PrChangeFile } from '../../lib/pr-changes';

/**
 * Fences on synthetic data (tests/fences-browser.ts): one file whose PR removes two guards, and the faked result the
 * main process would give for it: each guard added by an earlier fix PR. The workbench's `?fences` scenario adds the
 * file to "Fix reconnect" (pull/150) with an explanation that shows it; the export page's `?fixture=fences` exports
 * the cards.
 */
export const FENCES_FILE = 'src/fences/session.ts';
export const FENCES_URL = 'https://github.com/klang/engine/pull/150';

const before = [
  'export function resume(session) {',
  '  if (!session) {',
  '    return null;',
  '  }',
  '  const token = session.token;',
  "  if (token.expired) throw new Error('expired');",
  '  return connect(token);',
  '}',
].join('\n');
const after = ['export function resume(session) {', '  const token = session.token;', '  return connect(token);', '}'].join('\n');

const PATCH = [
  '@@ -1,8 +1,4 @@',
  ' export function resume(session) {',
  '-  if (!session) {',
  '-    return null;',
  '-  }',
  '   const token = session.token;',
  "-  if (token.expired) throw new Error('expired');",
  '   return connect(token);',
  ' }',
].join('\n');

export const fencesFile: PrChangeFile = { path: FENCES_FILE, status: 'modified', additions: 0, deletions: 4, changeId: 'fences-v1', patch: PATCH };

export function fencesContents(path: string) {
  return path === FENCES_FILE ? { before: { kind: 'text' as const, content: before }, after: { kind: 'text' as const, content: after } } : undefined;
}

/** The explanation's one hunk of the file, as a section shows it. */
export const fencesHunk = () => {
  const [hunkHeader, ...lines] = PATCH.split('\n');
  return { hunkHeader, content: lines.join('\n') };
};

export const FENCE_CARDS: FenceCard[] = [
  {
    id: `${FENCES_FILE}:2:2:if`,
    path: FENCES_FILE,
    line: 2,
    kind: 'if',
    guard: 'if (!session) {',
    commit: '3'.repeat(40),
    origin: {
      number: 312,
      title: 'Fix crash when resuming without a session',
      url: 'https://github.com/klang/engine/pull/312',
      author: 'lena',
      mergedAt: '2026-06-02T10:00:00Z',
      reason: 'title',
    },
  },
  {
    id: `${FENCES_FILE}:6:2:if`,
    path: FENCES_FILE,
    line: 6,
    kind: 'if',
    guard: "if (token.expired) throw new Error('expired');",
    commit: '4'.repeat(40),
    origin: {
      number: 298,
      title: 'Reject expired tokens on resume',
      url: 'https://github.com/klang/engine/pull/298',
      author: 'sam',
      mergedAt: '2025-11-20T10:00:00Z',
      reason: 'issue',
    },
  },
];

export const fencesResult = (): FencesResult => ({ candidates: 2, origins: 2, cards: FENCE_CARDS });
