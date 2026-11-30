import { structuredPatch } from 'diff';
import { fileRevisionKey, type PrChanges, type PrFileRequest } from '../../lib/pr-changes';
import { markFileViewed, registerChangeProgress } from '../../lib/file-view-progress';
import { mountLargeComparison } from './commit-stream';
import { DEFAULT_DIFF_APPEARANCE } from '../../lib/review-diff';
import type { ReviewMember, ReviewSubject } from '../../lib/workbench';

/**
 * "Since you viewed" lines (lib/since-viewed.ts): one PR file at two revisions. The reader marks it Viewed at the
 * first, the PR moves to the second, and Changes shows it again with the lines changed since marked.
 */
export const SINCE_URL = 'https://github.com/klang/engine/pull/9950';
export const SINCE_PATH = 'src/since-queue.ts';
const BASE_SHA = 'since-base';

const lines = (count: number, line: (n: number) => string) => Array.from({ length: count }, (_, i) => line(i + 1));
const body = (n: number) => `  const step${n} = queue.take(${n});`;
/** The base: one function of 40 steps. */
const base = ['export function drain(queue: Queue) {', ...lines(40, body), '  return queue;', '}', ''].join('\n');
/** The revision the reader viewed: the PR changes step 10. */
const viewed = base.replace('queue.take(10)', 'queue.takeBounded(10)');
/** The revision shown now: step 10 changed again, two steps added after 20, steps 30 to 32 removed. */
export const SINCE_NOW = viewed
  .replace('queue.takeBounded(10)', 'queue.takeBounded(10, { retry: true })')
  .replace(`${body(20)}\n`, `${body(20)}\n  queue.flush();\n  queue.report('drained');\n`)
  .replace(`${body(30)}\n${body(31)}\n${body(32)}\n`, '');
const contents: Record<string, string> = { [BASE_SHA]: base, 'since-1': viewed, 'since-2': SINCE_NOW };

/** The patch as GitHub lists it: hunks only, 3 lines of context. */
function patchOf(before: string, after: string) {
  const { hunks } = structuredPatch('a', 'b', before, after, '', '', { context: 3 });
  return hunks.map((hunk) => [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines].join('\n')).join('\n');
}

export async function mountSinceViewed() {
  const api = window.electronAPI;
  const original = await api.getPrChanges('https://github.com/klang/engine/pull/120');
  const snapshot = (head: string): PrChanges => {
    const patch = patchOf(base, contents[head]);
    return {
      ...original,
      url: SINCE_URL,
      comparisonBase: BASE_SHA,
      metadata: { ...original.metadata, baseSha: BASE_SHA, headSha: head },
      files: [{ path: SINCE_PATH, status: 'modified', additions: patch.split('\n').filter((l) => l.startsWith('+')).length, deletions: patch.split('\n').filter((l) => l.startsWith('-')).length, changeId: `since-${head}`, patch }],
    };
  };
  const first = snapshot('since-1'),
    now = snapshot('since-2');
  const getPrChanges = api.getPrChanges,
    getPrChangeFile = api.getPrChangeFile,
    getPrChangeFileAfter = api.getPrChangeFileAfter,
    getReviewThreads = api.getReviewThreads;
  const side = (sha: string) => ({ kind: 'text' as const, content: contents[sha] });
  const ours = (request: PrFileRequest) => request.url === SINCE_URL && request.path === SINCE_PATH;
  Object.assign(api, {
    getPrChanges: (url: string, ...rest: unknown[]) => (url === SINCE_URL ? Promise.resolve(now) : (getPrChanges as (...a: unknown[]) => Promise<PrChanges>)(url, ...rest)),
    getPrChangeFile: (request: PrFileRequest, ...rest: unknown[]) =>
      ours(request) ? Promise.resolve({ before: side(BASE_SHA), after: side(request.headSha) }) : (getPrChangeFile as (...a: unknown[]) => unknown)(request, ...rest),
    getPrChangeFileAfter: (request: PrFileRequest, ...rest: unknown[]) =>
      ours(request) ? Promise.resolve(side(request.headSha)) : (getPrChangeFileAfter as (...a: unknown[]) => unknown)(request, ...rest),
    getReviewThreads: (url: string, ...rest: unknown[]) =>
      url === SINCE_URL ? Promise.resolve({ headSha: 'since-2', baseSha: BASE_SHA, threads: [] }) : (getReviewThreads as (...a: unknown[]) => unknown)(url, ...rest),
  });
  // Viewed at the first revision, then the author pushed.
  registerChangeProgress(first);
  await markFileViewed(fileRevisionKey(SINCE_URL, SINCE_PATH, BASE_SHA, 'since-1'), true);
  registerChangeProgress(now);
  const member = { ...original.metadata, url: SINCE_URL, number: 9950, repo: 'klang/engine', headRepo: 'klang/engine', baseRepo: 'klang/engine', role: 'reviewer', baseSha: BASE_SHA, headSha: 'since-2' } as unknown as ReviewMember;
  const subject: ReviewSubject = { id: 'since-viewed-test', kind: 'pr', title: 'Bound the queue drain', members: [member], edges: [], warnings: [] };
  const preferences = { ...(await api.loadPreferences()), diffLayout: 'unified' as const, diffAppearance: { ...DEFAULT_DIFF_APPEARANCE } };
  mountLargeComparison(subject, now, preferences, true);
}

/**
 * The Explanation side (tests/explanation-parity-browser.ts): src/scope.ts of the syntax-scope fixture, as the reader
 * viewed it at an earlier push of each PR in `urls`, before the explanation registers the revision it shows. Since
 * then the 30th flush step was doubled and a line two below it removed. Call it before opening the explanation, so the
 * earlier revision is registered first.
 */
export async function installSinceViewedTopic(urls: readonly string[]) {
  const { scopeAfter } = await import('./syntax-scope');
  const flush = scopeAfter.indexOf('    total += 30 * 2;');
  const viewedLines = [...scopeAfter];
  // Viewed: the 30th step not doubled yet, and a step after the 31st that was removed since.
  viewedLines.splice(flush, 2, '    total += 30;', scopeAfter[flush + 1], '    total += 0;');
  const viewedText = `${viewedLines.join('\n')}\n`;
  const api = window.electronAPI;
  const getPrChangeFileAfter = api.getPrChangeFileAfter;
  Object.assign(api, {
    getPrChangeFileAfter: (request: PrFileRequest, ...rest: unknown[]) =>
      request.headSha === 'since-earlier' && request.path === 'src/scope.ts'
        ? Promise.resolve({ kind: 'text' as const, content: viewedText })
        : (getPrChangeFileAfter as (...a: unknown[]) => unknown)(request, ...rest),
  });
  for (const url of urls) {
    registerChangeProgress({
      version: 1,
      url,
      metadata: { baseSha: 'since-base', headSha: 'since-earlier' },
      comparisonBase: 'since-base',
      files: [{ path: 'src/scope.ts', status: 'modified', additions: 1, deletions: 1, changeId: `since-earlier:${url}`, patch: '@@ -1 +1 @@\n-a\n+b' }],
      fetchedAt: 0,
    } as unknown as PrChanges);
    await markFileViewed(fileRevisionKey(url, 'src/scope.ts', 'since-base', 'since-earlier'), true);
  }
  // The line changed since, in the new file's numbers.
  return flush + 1;
}
