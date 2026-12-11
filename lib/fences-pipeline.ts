import {
  FENCE_CAPS,
  fenceCardId,
  fixReason,
  followDecision,
  normalizeLine,
  originPull,
  patchLines,
  type CommitInfo,
  type CommitPull,
  type FenceCaps,
  type FenceCard,
  type FenceTrail,
  type FencesRequest,
  type FencesResult,
  type GuardCandidate,
} from './fences';
import { guardLanguage } from './fences-guards';
import { pathFileKinds } from './file-kinds';
import { syntaxLanguage } from './syntax-scope';

/**
 * Fences' pipeline (lib/fences.ts): guard candidates among a PR's removed lines, each followed back to the commit that
 * wrote it and that commit's PR, and a card for each origin that looks like a fix. Everything it reads comes through
 * `FenceSources`, so the app (src/fences-service.ts: a linked clone, else GitHub), the measurement script
 * (scripts/fences-measure.ts: GitHub) and the unit tests (fakes) run the same steps.
 *
 * Capped: at most `candidates` guards per PR, `files` files read, `hops` commits followed past moves and reformats, and
 * `budgetMs` in all. Past a file or candidate cap the result is `capped` (kept: the same request gives the same result);
 * past the time limit, or after a read that failed, it is `partial` (never kept). Fail closed: a trail that is not
 * clear gives no card.
 */

/** Where blame says a line came from. Local Git also knows the line's number and path in that commit. */
export interface BlameHit {
  commit: string;
  line?: number;
  path?: string;
}

export interface FenceSources {
  /** A file's text at the PR's base; null when it is not there. */
  readBase: (path: string) => Promise<string | null | undefined>;
  /** The guards among a text's removed lines (the syntax engine's `guards`); undefined when it cannot be parsed. */
  guards: (path: string, text: string, removed: number[], readded: string[]) => Promise<GuardCandidate[] | undefined>;
  /** The commit that last wrote `line` of `path` as of `commit`; undefined when blame has no answer. */
  blame: (commit: string, path: string, line: number) => Promise<BlameHit | undefined>;
  /** A commit's parents and patches. */
  commit: (sha: string) => Promise<CommitInfo | undefined>;
  /** The PRs GitHub associates with a commit. */
  pulls: (sha: string) => Promise<CommitPull[] | undefined>;
}

export interface FenceRun {
  /** `owner/name` of the PR's base repository. */
  repo: string;
  caps?: Partial<FenceCaps>;
  now?: () => number;
  signal?: AbortSignal;
}

/**
 * The files with guard rules whose patch removes lines: modified or renamed (an added file has no old side, and a
 * deleted file removes its code, not a guard), not a test or generated file, in a language with rules. `readded` is
 * every line the PR adds, in any file (these files' patches and the request's `added`), normalized: a guard that comes
 * back elsewhere was moved, not removed. When the added lines are unknown, no file is read: fail closed.
 */
export function fenceFiles(request: Pick<FencesRequest, 'files' | 'added' | 'addedUnknown'>) {
  if (request.addedUnknown) return [];
  const readded = new Set<string>(request.added ?? []);
  const files = request.files.flatMap((file) => {
    if (!file.patch) return [];
    const lines = patchLines(file.patch);
    for (const line of lines.added.values()) {
      const normalized = normalizeLine(line);
      if (normalized) readded.add(normalized);
    }
    if (file.status === 'added' || file.status === 'deleted' || file.status === 'removed') return [];
    const basePath = file.previousPath ?? file.path;
    const language = syntaxLanguage(basePath);
    if (!language || !guardLanguage(language) || pathFileKinds(basePath).test.value || TEST_FOLDER.test(basePath) || pathFileKinds(basePath).generated.value) return [];
    if (!lines.removed.size) return [];
    return [{ path: file.path, basePath, removed: [...lines.removed.keys()] }];
  });
  const all = [...readded];
  return files.map((file) => ({ ...file, readded: all }));
}

class Skip extends Error {}

/**
 * At most `cap` candidates, by importance when there are more: product source first (productPath), then guards in files
 * that hold the most removed guards, then larger guards, then reading order. The chosen keep the files' order, so cards read top to bottom.
 */
export function chooseCandidates<C extends { file: { path: string }; guard: Pick<GuardCandidate, 'start' | 'end'> }>(candidates: readonly C[], cap: number): C[] {
  if (candidates.length <= cap) return [...candidates];
  const perFile = new Map<string, number>();
  for (const { file } of candidates) perFile.set(file.path, (perFile.get(file.path) ?? 0) + 1);
  const ranked = candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort(
      (a, b) =>
        Number(productPath(b.candidate.file.path)) - Number(productPath(a.candidate.file.path)) ||
        (perFile.get(b.candidate.file.path) ?? 0) - (perFile.get(a.candidate.file.path) ?? 0) ||
        b.candidate.guard.end - b.candidate.guard.start - (a.candidate.guard.end - a.candidate.guard.start) ||
        a.index - b.index
    )
    .slice(0, cap);
  return ranked.sort((a, b) => a.index - b.index).map(({ candidate }) => candidate);
}

/** Folders whose code is test material, whatever the file is named: cases, fixtures, test data, agent skills. */
const TEST_FOLDER = /(?:^|\/)(?:cases|fixtures?|__fixtures__|testdata|test-data|skills)\//i;
/** Folders and files of tooling, bots, CI, editor and agent setup, and prose. */
const TOOLING = /(?:^|\/)(?:\.github|\.claude|\.vscode|\.devcontainer|\.husky|scripts?|tools?|ci|bots?|docs?)\/|\.(?:md|mdx|rst|txt)$/i;

/** Whether a path is product source: not a test, test material, tooling, a bot or docs. */
export function productPath(path: string): boolean {
  const kinds = pathFileKinds(path);
  return !kinds.test.value && !kinds.generated.value && !TEST_FOLDER.test(path) && !TOOLING.test(path);
}

export async function detectFences(request: FencesRequest, sources: FenceSources, run: FenceRun): Promise<FencesResult> {
  const caps = { ...FENCE_CAPS, ...run.caps };
  const now = run.now ?? Date.now;
  const deadline = now() + caps.budgetMs;
  let partial = false;
  let capped = false;
  /** Throws Skip once the run is out of time or stopped: what is left is not read. */
  const go = () => {
    if (run.signal?.aborted || now() > deadline) throw new Skip();
  };

  // ── Candidates ──
  // Past the file cap, the files that remove the most lines are read first: a 500-file PR's guards are in its larger
  // rewrites more than in its first files by name.
  const files = fenceFiles(request);
  if (files.length > caps.files) capped = true;
  // Product source before tooling, then the most removed lines.
  const rank = (file: (typeof files)[number]) => (productPath(file.basePath) ? 1 : 0);
  const read = files.length > caps.files ? [...files].sort((a, b) => rank(b) - rank(a) || b.removed.length - a.removed.length).slice(0, caps.files) : files;
  const candidates: { file: (typeof files)[number]; guard: GuardCandidate }[] = [];
  for (const file of read) {
    try {
      go();
      const text = await sources.readBase(file.basePath);
      go();
      if (typeof text !== 'string') continue;
      const guards = await sources.guards(file.basePath, text, file.removed, file.readded);
      for (const guard of guards ?? []) candidates.push({ file, guard });
    } catch (error) {
      if (!(error instanceof Skip)) console.warn(`[fences] Could not read guards in ${file.basePath}.`, error);
      partial = true;
      if (error instanceof Skip) break;
    }
  }
  if (candidates.length > caps.candidates) capped = true;
  const chosen = chooseCandidates(candidates, caps.candidates);

  // ── Each candidate's trail ──
  const follow = async ({ file, guard }: (typeof chosen)[number]): Promise<{ trail: FenceTrail; card?: FenceCard }> => {
    const trail: FenceTrail = { path: file.path, line: guard.start, kind: guard.kind, guard: guard.text, outcome: 'unclear' };
    try {
      let at = { commit: request.baseSha, path: file.basePath, line: guard.anchor, text: guard.text };
      let origin: string | undefined;
      for (let hops = 0; ; hops++) {
        go();
        const hit = await sources.blame(at.commit, at.path, at.line);
        if (!hit) return { trail: { ...trail, outcome: 'no-blame', ...(hops ? { hops } : {}) } };
        go();
        const info = await sources.commit(hit.commit);
        if (!info) return { trail: { ...trail, commit: hit.commit, ...(hops ? { hops } : {}) } };
        const decision = followDecision(info, at.text, hit.path ?? at.path);
        if (decision.kind === 'unclear') return { trail: { ...trail, commit: hit.commit, ...(hops ? { hops } : {}) } };
        if (decision.kind === 'introduced') {
          // A merge (a catch-up of one branch into another) did not write the line, whatever its patch shows: unclear.
          if (info.parents.length !== 1) return { trail: { ...trail, commit: hit.commit, ...(hops ? { hops } : {}) } };
          origin = hit.commit;
          // What the origin changed weighs more than its words: a commit that touched only tests, tooling, bots or
          // docs fixed no product code, whatever its title says.
          if (!info.files.some((changed) => productPath(changed.path))) {
            trail.commit = origin;
            if (hops) trail.hops = hops;
            const pull = originPull((await sources.pulls(origin)) ?? [], origin, run.repo);
            return { trail: { ...trail, outcome: pull ? 'not-fix' : 'no-pr', ...(pull ? { pr: { number: pull.number, title: pull.title } } : {}) } };
          }
          if (hops) trail.hops = hops;
          break;
        }
        // Moved or reformatted: the line is older. Follow it into the parent, unless that is past the cap or a merge.
        if (hops + 1 > caps.hops || info.parents.length !== 1) return { trail: { ...trail, commit: hit.commit, hops: hops + 1 } };
        at = { commit: info.parents[0], ...decision.from };
      }
      trail.commit = origin;
      go();
      const pull = originPull((await sources.pulls(origin)) ?? [], origin, run.repo);
      if (!pull) return { trail: { ...trail, outcome: 'no-pr' } };
      trail.pr = { number: pull.number, title: pull.title };
      const reason = fixReason(pull);
      if (!reason || !pull.mergedAt) return { trail: { ...trail, outcome: 'not-fix' } };
      const card: FenceCard = {
        id: fenceCardId({ path: file.path, line: guard.start, column: guard.column, kind: guard.kind }),
        path: file.path,
        line: guard.start,
        kind: guard.kind,
        guard: guard.text,
        commit: origin,
        origin: {
          number: pull.number,
          title: pull.title,
          url: pull.url,
          ...(pull.author ? { author: pull.author } : {}),
          mergedAt: pull.mergedAt,
          reason,
        },
      };
      return { trail: { ...trail, outcome: 'card' }, card };
    } catch (error) {
      // Not read, not unclear: a failed read or the time limit. The result is partial, so it is not kept.
      if (!(error instanceof Skip)) console.warn(`[fences] Could not follow ${file.path}:${guard.anchor}.`, error);
      partial = true;
      return { trail: { ...trail, outcome: 'skipped' } };
    }
  };
  const outcomes: { trail: FenceTrail; card?: FenceCard }[] = [];
  let next = 0;
  const lane = async () => {
    while (next < chosen.length) {
      const index = next++;
      outcomes[index] = await follow(chosen[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(caps.concurrency, chosen.length)) }, lane));
  const trails = outcomes.map((outcome) => outcome.trail);
  const cards = outcomes.flatMap((outcome) => (outcome.card ? [outcome.card] : []));
  return {
    candidates: chosen.length,
    origins: trails.filter((trail) => trail.pr).length,
    cards,
    ...(capped ? { capped: true } : {}),
    ...(partial ? { partial: true } : {}),
    trails,
  };
}
