import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Octokit } from '@octokit/rest';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { usageTarget } from '../lib/model-usage';
import { withUsageFeature } from '../lib/model-usage-scope';
import { explanationModel } from '../lib/explanation-options';
import { summarizeSections, summaryCacheKey, type SummarySection } from '../lib/since-review-summary';
import type { Provider } from '../lib/models';
import type { Preferences, ReviewGuide } from '../lib/types';
import { parsePrUrl, wholeDiffFiles } from '../lib/github';
import { githubCacheFor } from '../lib/github-client';
import { githubReadSignal } from '../lib/github-scheduler';
import { localClones } from '../lib/local-clone';
import { baselineIsAncestor, isCommitSha, type Interdiff, type InterdiffFile, type InterdiffHunk } from '../lib/since-review';
import { rangeInterdiff, UnreadableText, type PatchEntry, type TextAt } from '../lib/since-review-rebase';

/**
 * Reads the comparison from the reader's review baseline to the PR's head ("Changes since your review",
 * lib/since-review.ts), from the local clone when there is one, else from GitHub's compare. Both ends are commits, so
 * an answer is cached for good. When the PR's fork point moved since the review (a rebase, or a merge from the base),
 * the comparison is of the PR's own patch then and now (lib/since-review-rebase.ts), so the base's changes drop out. A
 * baseline that no longer exists, or a comparison that can't be told, is `rewritten`: the caller falls back to
 * section-level badges.
 */

interface ApiFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/;
export interface InterdiffRequest {
  url: string;
  from: string;
  to: string;
  /**
   * The PR's base commit now: its fork points with the baseline and with the head say whether the base moved under the
   * PR since the review. Without it, the comparison is the straight one.
   */
  baseSha?: string;
}
export function parseInterdiffRequest(value: unknown): InterdiffRequest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { url, from, to, baseSha } = value as Record<string, unknown>;
  if (typeof url !== 'string' || !PR_URL.test(url) || !isCommitSha(from) || !isCommitSha(to)) return undefined;
  if (baseSha !== undefined && !isCommitSha(baseSha)) return undefined;
  // GitHub and Git answer in lower case: one comparison, one cache key, whatever case the request used.
  return { url, from: from.toLowerCase(), to: to.toLowerCase(), ...(baseSha ? { baseSha: baseSha.toLowerCase() } : {}) };
}
export interface BaselineFilesRequest {
  url: string;
  /** The PR's base commit now: its fork point with the baseline is where the PR's changes start. */
  baseSha: string;
  baseline: string;
}
export function parseBaselineFilesRequest(value: unknown): BaselineFilesRequest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { url, baseSha, baseline } = value as Record<string, unknown>;
  if (typeof url !== 'string' || !PR_URL.test(url) || !isCommitSha(baseSha) || !isCommitSha(baseline)) return undefined;
  return { url, baseSha: baseSha.toLowerCase(), baseline: baseline.toLowerCase() };
}
const isPathList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');
// The base is part of the key: a PR retargeted to another base, with no new push, compares against its new base.
const cacheKey = (request: InterdiffRequest) => `since-review:v3:${request.url}:${request.from}:${request.to}:${request.baseSha ?? ''}`;
const isInterdiff = (value: unknown): value is Interdiff =>
  !!value &&
  typeof value === 'object' &&
  ((value as Interdiff).kind === 'rewritten' || ((value as Interdiff).kind === 'files' && Array.isArray((value as { files?: unknown }).files)));

function fileValue(file: ApiFile): InterdiffFile {
  return {
    path: file.filename,
    ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
    status: file.status === 'added' ? 'added' : file.status === 'removed' ? 'deleted' : file.status === 'renamed' ? 'renamed' : 'modified',
    additions: file.additions,
    deletions: file.deletions,
    ...(file.patch !== undefined ? { patch: file.patch } : {}),
  };
}
/** A missing commit (force-pushed away and pruned) answers 404 or 422: the baseline is gone. */
const missingCommit = (error: unknown) => {
  const status = (error as { status?: unknown }).status;
  return status === 404 || status === 422;
};

/** Whether `from` no longer exists in the repository while `to` does. */
async function baselineGone(client: Octokit, owner: string, repo: string, request: InterdiffRequest): Promise<boolean> {
  const exists = (ref: string) =>
    client.repos.getCommit({ owner, repo, ref, per_page: 1 }).then(
      () => true,
      (error: unknown) => {
        if (missingCommit(error)) return false;
        throw error;
      }
    );
  return !(await exists(request.from)) && (await exists(request.to));
}

type LocalClone = Parameters<Parameters<typeof localClones.read>[1]>[0];
type Read = { files: InterdiffFile[]; rebased?: 'rebase' | 'merge' } | 'rewritten';

/** A file's text in the clone, as the replay reads it (lib/since-review-rebase.ts `TextAt`). */
const cloneText =
  (clone: LocalClone): TextAt =>
  async (commit, path) => {
    let bytes: Buffer | null | 'other';
    try {
      bytes = await clone.fileAt(commit, path);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new UnreadableText('too large');
      throw error;
    }
    if (bytes === 'other') throw new UnreadableText('not a file');
    return bytes && bytes.toString('utf8');
  };

/**
 * The comparison from the clone: the straight one while the PR's fork point stayed and the baseline is in the head's
 * history, else the PR's own patch then and now. A clone that can't answer throws, and GitHub is asked instead.
 */
async function readLocal(clone: LocalClone, request: InterdiffRequest): Promise<Read> {
  const { from, to, baseSha } = request;
  const ancestor = (await clone.mergeBase(from, to)).toLowerCase() === from;
  const straight = () => clone.between(from, to);
  if (baseSha) {
    const [oldBase, newBase] = (await Promise.all([clone.mergeBase(baseSha, from), clone.mergeBase(baseSha, to)])).map((sha) => sha.toLowerCase());
    if (rangeWanted({ ancestor, oldBase, newBase, from, to })) {
      const [before, after, upstream] = await Promise.all([clone.between(oldBase, from), clone.between(newBase, to), clone.between(oldBase, newBase)]);
      const files = await rangeInterdiff({ before, after, upstream }, { oldBase, newBase, baseline: from, head: to }, cloneText(clone));
      // "Nothing changed" only when the replay looked at every file of the straight comparison.
      const trusted = files !== 'rewritten' && (files.length > 0 || rangeCovers((await straight()).map((file) => file.filename), { before, after, upstream }));
      if (trusted) return { files, ...rebaseLabel(ancestor, oldBase, newBase) };
      // The replay gave up: a merge keeps the straight comparison, as before; a rebase falls back to the badges.
    }
  }
  if (!ancestor) return 'rewritten';
  return { files: (await straight()).map(fileValue) };
}

/**
 * What the card says moved under the PR: only when the fork point itself moved. With the baseline still in the head's
 * history, the head's fork point can only have moved forward by a merge from the base; without it, by a rebase. An
 * amend or squash force-pushed onto the same fork point has no note: the base's changes were never in the comparison.
 */
export function rebaseLabel(ancestor: boolean, oldBase: string, newBase: string): { rebased?: 'rebase' | 'merge' } {
  if (oldBase === newBase) return {};
  return { rebased: ancestor ? 'merge' : 'rebase' };
}

/**
 * Whether to compare the PR's own patch then and now: the baseline left the head's history (a rebase) or the fork point
 * moved (a merge from the base). Not when the base holds the head or the baseline (a merged PR, or a base past them):
 * then a patch is empty for a reason that is not "nothing changed", and the straight comparison stands.
 */
function rangeWanted(input: { ancestor: boolean; oldBase: string; newBase: string; from: string; to: string }): boolean {
  if (input.newBase === input.to || input.oldBase === input.from) return false;
  return !input.ancestor || input.oldBase !== input.newBase;
}

/**
 * Every file of the straight comparison is one the replay looked at: the base changed it, or a patch of the PR has it.
 * A file in neither differs between the baseline and the head for a reason the replay never saw, so an empty answer
 * can't be trusted.
 */
export function rangeCovers(paths: readonly string[], input: { before: readonly PatchEntry[]; after: readonly PatchEntry[]; upstream: readonly PatchEntry[] }): boolean {
  const seen = new Set([...input.before, ...input.after, ...input.upstream].flatMap((entry) => [entry.filename, ...(entry.previous_filename ? [entry.previous_filename] : [])]));
  return paths.every((path) => seen.has(path));
}

/** A comparison lists at most this many files: a list that long may be cut, so the replay can't trust it. */
const COMPARE_FILE_LIMIT = 300;

/** A file's text on GitHub, as the replay reads it: 404 is a file not there; a file too large to send has no lines. */
const githubText =
  (client: Octokit, owner: string, repo: string): TextAt =>
  async (commit, path) => {
    try {
      const { data } = await client.repos.getContent({ owner, repo, path, ref: commit });
      if (Array.isArray(data) || data.type !== 'file') throw new UnreadableText('not a file');
      const file = data as { encoding?: string; content?: string; size?: number };
      // Past 1 MB the contents API sends no content ("none" encoding): its lines can't be read here.
      if (file.encoding !== 'base64' || (file.size && !file.content)) throw new UnreadableText('too large');
      return Buffer.from(file.content ?? '', 'base64').toString('utf8');
    } catch (error) {
      if (error instanceof UnreadableText) throw error;
      if ((error as { status?: unknown }).status === 404) return null;
      throw error;
    }
  };

/** The comparison from GitHub's compare, as `readLocal` reads it from a clone. */
/** A read the reader stopped, or the app did: not an answer, so nothing falls back on it. */
const aborted = (error: unknown) => !!githubReadSignal()?.aborted || (error instanceof Error && /abort/i.test(error.name + error.message));

/**
 * The comparison from GitHub's compare, as `readLocal` reads it from a clone. `keep` is false for an answer that fell
 * back because a read of the PR's patches failed (a rate limit, a refusal, the network): it stands for now, and is not
 * kept for good.
 */
async function readGitHub(client: Octokit, owner: string, repo: string, request: InterdiffRequest): Promise<{ value: Interdiff; keep: boolean }> {
  const base = { url: request.url, from: request.from, to: request.to };
  const compare = async (from: string, to: string) => (await client.repos.compareCommits({ owner, repo, base: from, head: to, per_page: 1 })).data;
  const data = await compare(request.from, request.to);
  const ancestor = baselineIsAncestor({ status: data.status, mergeBase: data.merge_base_commit.sha }, request.from);
  let keep = true;
  if (request.baseSha) {
    try {
      const range = await rangeFromGitHub(client, owner, repo, request, ancestor, data, compare);
      if (range) return range;
    } catch (error) {
      if (aborted(error)) throw error;
      // The replay's reads failed: the straight comparison stands, as the clone's does, until the next read.
      console.warn('[since-review] Comparing the PR’s own change failed:', error instanceof Error ? error.message : error);
      keep = false;
    }
  }
  if (!ancestor) return { value: { kind: 'rewritten', ...base }, keep };
  let files = (data.files ?? []) as ApiFile[];
  // A comparison lists at most 300 files; the whole diff of the same commits has every one.
  if (files.length >= COMPARE_FILE_LIMIT) {
    const whole = await wholeDiffFiles(client, owner, repo, request.from, request.to, files);
    if (whole) files = whole.files.map((file) => ({ ...file, status: file.status === 'deleted' ? 'removed' : file.status }));
  }
  return { value: { kind: 'files', ...base, files: files.map(fileValue) }, keep };
}

type Compare = Awaited<ReturnType<Octokit['repos']['compareCommits']>>['data'];
/** The PR's own patch then and now, from GitHub; undefined when it gives up (the straight comparison then stands). */
async function rangeFromGitHub(
  client: Octokit,
  owner: string,
  repo: string,
  request: InterdiffRequest & { baseSha?: string },
  ancestor: boolean,
  data: Compare,
  compare: (from: string, to: string) => Promise<Compare>
): Promise<{ value: Interdiff; keep: boolean } | undefined> {
  const base = { url: request.url, from: request.from, to: request.to };
  if (!request.baseSha) return undefined;
  // Three dots: each comparison runs from the fork point of the base and its head, so its files are the PR's patch.
  const [then, now] = await Promise.all([compare(request.baseSha, request.from), compare(request.baseSha, request.to)]);
  const oldBase = then.merge_base_commit.sha.toLowerCase(),
    newBase = now.merge_base_commit.sha.toLowerCase();
  if (!rangeWanted({ ancestor, oldBase, newBase, from: request.from, to: request.to })) return undefined;
  const upstream = await compare(oldBase, newBase);
  // The base itself rewritten (its old fork point no longer in it), or a list that may be cut: can't be told.
  const cut = [then, now, upstream].some((one) => (one.files?.length ?? 0) >= COMPARE_FILE_LIMIT);
  if (cut || !baselineIsAncestor({ status: upstream.status, mergeBase: upstream.merge_base_commit.sha }, oldBase)) return undefined;
  const entries = (one: Compare) => (one.files ?? []) as PatchEntry[];
  const input = { before: entries(then), after: entries(now), upstream: entries(upstream) };
  const files = await rangeInterdiff(input, { oldBase, newBase, baseline: request.from, head: request.to }, githubText(client, owner, repo));
  // "Nothing changed" only when the replay looked at every file of the straight comparison. GitHub lists the straight
  // files only when the baseline is in the head's history; after a rebase, an empty answer stands on the patches alone.
  const straightCut = (data.files?.length ?? 0) >= COMPARE_FILE_LIMIT;
  const trusted = files !== 'rewritten' && (files.length > 0 || !ancestor || (!straightCut && rangeCovers((data.files ?? []).map((file) => file.filename), input)));
  // The replay gave up: a merge keeps the straight comparison, as before; a rebase falls back to the badges.
  return trusted ? { value: { kind: 'files', ...base, files, ...rebaseLabel(ancestor, oldBase, newBase) }, keep: true } : undefined;
}

export function createSinceReviewService(clones = localClones) {
  const memory = new Map<string, Interdiff>();
  const pending = new Map<string, Promise<Interdiff>>();
  async function read(client: Octokit, request: InterdiffRequest): Promise<Interdiff> {
    const key = cacheKey(request);
    const known = memory.get(key) ?? githubCacheFor(client)?.get(key, isInterdiff)?.value;
    if (known) return known;
    const running = pending.get(key);
    if (running) return running;
    const job = (async (): Promise<Interdiff> => {
      const { owner, repo } = parsePrUrl(request.url);
      const base = { url: request.url, from: request.from, to: request.to };
      const local = await clones.read(`${owner}/${repo}`, (clone) => readLocal(clone, request));
      let value: Interdiff;
      let keep = true;
      if (local === 'rewritten') value = { kind: 'rewritten', ...base };
      else if (local) value = { kind: 'files', ...base, files: local.files, ...(local.rebased ? { rebased: local.rebased } : {}) };
      else {
        try {
          ({ value, keep } = await readGitHub(client, owner, repo, request));
        } catch (error) {
          // A 404 or 422 is a rewrite only when the baseline commit itself is gone and the head is there: otherwise
          // (a head not pushed yet, a repository out of reach) the read fails, is not cached, and is tried again.
          if (!missingCommit(error) || !(await baselineGone(client, owner, repo, request))) throw error;
          value = { kind: 'rewritten', ...base };
        }
      }
      // A fallback from a failed read answers this request only: the next one (another visit) compares again.
      if (!keep) return value;
      memory.set(key, value);
      while (memory.size > 100) memory.delete(memory.keys().next().value as string);
      githubCacheFor(client)?.set(key, value);
      return value;
    })().finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }
  /**
   * The PR's changed files at the baseline: the comparison from the fork point of the base and the baseline commit
   * (`baseSha...baseline`, three dots) to the baseline, from the local clone or GitHub. Cached per PR and baseline. Null
   * when the list can't be read whole: the caller then lists no reverted files.
   */
  const baselineMemory = new Map<string, string[] | null>();
  async function baselineFiles(client: Octokit, request: BaselineFilesRequest): Promise<string[] | null> {
    const key = `since-review-baseline-files:v1:${request.url}:${request.baseline}`;
    const known = baselineMemory.get(key) ?? githubCacheFor(client)?.get(key, isPathList)?.value;
    if (known) return known;
    const { owner, repo } = parsePrUrl(request.url);
    const paths = (files: readonly { filename: string; previous_filename?: string }[]) => [
      ...new Set(files.flatMap((file) => [file.filename, ...(file.previous_filename ? [file.previous_filename] : [])])),
    ];
    let value: string[] | null = null;
    const local = await clones.read(`${owner}/${repo}`, (clone) => clone.changes(request.baseSha, request.baseline));
    if (local) value = paths(local.files);
    else {
      try {
        const { data } = await client.repos.compareCommits({ owner, repo, base: request.baseSha, head: request.baseline, per_page: 1 });
        let files = (data.files ?? []) as ApiFile[];
        if (files.length >= 300) {
          const whole = await wholeDiffFiles(client, owner, repo, data.merge_base_commit.sha, request.baseline, files);
          if (!whole) return null;
          files = whole.files;
        }
        value = paths(files);
      } catch (error) {
        console.warn('[since-review] The PR files at the baseline are unavailable:', error instanceof Error ? error.message : error);
        return null;
      }
    }
    baselineMemory.set(key, value);
    githubCacheFor(client)?.set(key, value);
    return value;
  }
  return { read, baselineFiles };
}

/** A request for the generated summary of the changed sections (lib/since-review-summary.ts), from the renderer. */
export interface SummaryRequest {
  reviewId: string;
  subject: string;
  /** The baseline commits and the heads, each one string (a stack's, comma-joined). */
  baseline: string;
  head: string;
  sections: SummarySection[];
}
const REVIEW_ID = /^[a-zA-Z0-9-]{1,100}$/;
const MAX_SECTIONS = 60;
const isHunk = (value: unknown): value is InterdiffHunk => {
  if (!value || typeof value !== 'object') return false;
  const hunk = value as Record<string, unknown>;
  return (
    ['oldStart', 'oldLines', 'newStart', 'newLines'].every((key) => Number.isInteger(hunk[key])) &&
    typeof hunk.context === 'string' &&
    Array.isArray(hunk.rows) &&
    hunk.rows.length <= 4_000 &&
    hunk.rows.every((row: unknown) => !!row && typeof row === 'object' && ['+', '-', ' '].includes((row as { type?: unknown }).type as string) && typeof (row as { text?: unknown }).text === 'string')
  );
};
export function parseSummaryRequest(value: unknown): SummaryRequest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.reviewId !== 'string' || !REVIEW_ID.test(raw.reviewId) || typeof raw.subject !== 'string' || typeof raw.baseline !== 'string' || typeof raw.head !== 'string') return undefined;
  if (!Array.isArray(raw.sections) || raw.sections.length > MAX_SECTIONS) return undefined;
  const sections: SummarySection[] = [];
  for (const entry of raw.sections) {
    if (!entry || typeof entry !== 'object') return undefined;
    const section = entry as Record<string, unknown>;
    if (typeof section.id !== 'string' || typeof section.title !== 'string' || typeof section.text !== 'string' || !Array.isArray(section.hunks)) return undefined;
    const hunks = section.hunks.flatMap((one: unknown) => {
      const item = one as { path?: unknown; hunk?: unknown } | null;
      return item && typeof item.path === 'string' && isHunk(item.hunk) ? [{ path: item.path, hunk: item.hunk }] : [];
    });
    if (hunks.length !== section.hunks.length) return undefined;
    sections.push({ id: section.id, title: section.title, text: section.text, hunks });
  }
  return { reviewId: raw.reviewId, subject: raw.subject, baseline: raw.baseline, head: raw.head, sections };
}

interface SummaryDependencies {
  reviewsDir: () => string;
  preferences: () => Preferences;
  /** Where summaries are kept between runs. */
  cacheFile: string;
  provider?: typeof getProvider;
  installed: (provider: Provider) => boolean;
  paused: (provider: Provider) => string | undefined;
  repositoryModel?: (review: ReviewGuide) => Parameters<typeof explanationModel>[2];
  /** How long the one call may take before the facts line stands alone. */
  timeoutMs?: number;
}
/** What a summary request answers per section: a checked sentence, "Can't tell", or nothing (facts only). */
export type SummaryAnswer = Record<string, { kind: 'ready'; text: string } | { kind: 'cant-tell' }>;
/**
 * The answer, and why sections are missing from it when no model could run: the explanation's provider is not
 * installed, or is paused. Then the card shows the facts alone, with nothing to retry; a section missing for any other
 * reason (a failed or partial answer) is a failure the reader can retry.
 */
export interface SummaryResult {
  sections: SummaryAnswer;
  unavailable?: 'no-provider';
}
const CACHE_LIMIT = 500;

/**
 * Summaries with the explanation's own provider and model, cached by the subject, the comparison and the section's
 * stable id (lib/since-review-summary.ts `summaryCacheKey`). One request runs per comparison at a time; a second
 * request for the same sections shares it.
 */
export function createSinceReviewSummaries(deps: SummaryDependencies) {
  let cache: Map<string, SummaryAnswer[string]> | undefined;
  const load = () => {
    if (cache) return cache;
    cache = new Map();
    try {
      const saved = JSON.parse(fs.readFileSync(deps.cacheFile, 'utf8')) as unknown;
      if (Array.isArray(saved))
        for (const entry of saved)
          if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[1] && typeof entry[1] === 'object') cache.set(entry[0], entry[1] as SummaryAnswer[string]);
    } catch {
      /* No cache yet, or an unreadable one: summaries are written again. */
    }
    return cache;
  };
  const save = () => {
    const entries = [...load()].slice(-CACHE_LIMIT);
    const temp = `${deps.cacheFile}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(deps.cacheFile), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(entries), { mode: 0o600 });
      fs.renameSync(temp, deps.cacheFile);
    } catch (error) {
      console.warn('[since-review] Could not save summaries:', error instanceof Error ? error.message : error);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  };
  const running = new Map<string, Promise<SummaryResult>>();
  async function run(request: SummaryRequest): Promise<SummaryResult> {
    const key = (section: string) => summaryCacheKey({ subject: request.subject, baseline: request.baseline, head: request.head, section });
    const known = load();
    const answer: SummaryAnswer = {};
    const missing = request.sections.filter((section) => {
      const saved = known.get(key(section.id));
      if (saved) answer[section.id] = saved;
      return !saved;
    });
    if (!missing.length) return { sections: answer };
    const review = JSON.parse(fs.readFileSync(path.join(deps.reviewsDir(), `${request.reviewId}.json`), 'utf8')) as ReviewGuide;
    const prefs = deps.preferences();
    // The explanation's own provider, model and effort, as Write Brief uses.
    const { provider, model, effort } = explanationModel(
      { ...(review.explanationOptions ?? {}), ...(review.generatedWith ?? {}) },
      { provider: prefs.provider, model: prefs.model, effort: prefs.effort, thinking: prefs.thinking },
      deps.repositoryModel?.(review)
    );
    if (!deps.installed(provider) || deps.paused(provider)) return { sections: answer, unavailable: 'no-provider' };
    const signal = AbortSignal.timeout(deps.timeoutMs ?? 120_000);
    const outcomes = await summarizeSections(missing, {
      model,
      effort,
      signal,
      generate: (options: GenerateOptions) => withUsageFeature('since-review', usageTarget(review.prUrl), () => (deps.provider ?? getProvider)(provider).generate(options)),
    });
    for (const [id, outcome] of outcomes) {
      // A section the answer left out shows its facts alone, and is asked again next time.
      if (outcome.kind === 'cant-tell' && outcome.reason === 'missing') continue;
      const value = outcome.kind === 'ready' ? { kind: 'ready' as const, text: outcome.text } : { kind: 'cant-tell' as const };
      answer[id] = value;
      known.delete(key(id));
      known.set(key(id), value);
    }
    save();
    return { sections: answer };
  }
  return {
    summarize(request: SummaryRequest): Promise<SummaryResult> {
      const id = JSON.stringify([request.subject, request.baseline, request.head, request.sections.map((section) => section.id)]);
      const active = running.get(id);
      if (active) return active;
      const job = run(request).finally(() => running.delete(id));
      running.set(id, job);
      return job;
    },
  };
}
