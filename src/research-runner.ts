import type { Octokit } from '@octokit/rest';
import type { GenerateOptions } from '../lib/provider';
import {
  ResearchUnavailableError,
  type BlobIds,
  type RawFindings,
  type ReadAtRev,
  type ResearchRunOptions,
  type RunResearch,
} from '../lib/research-findings';
import type { ResearchDeps } from '../lib/research-pipeline';
import { cloneImpactLookups } from '../lib/impact-lookups';
import { createResearchTools, repoPath, type ResearchGit } from '../lib/research-tools';
import type { SyntaxDefinition, SyntaxReference } from '../lib/syntax-scope';
import { FILE_BYTE_LIMIT, type ResearchBudget, type ResearchToolName } from '../lib/research-tools-types';
import type { Provider } from '../lib/models';
import type { ResearchRepos } from './research-repo';
import { webLookupSupport, type ResearchCallDetail, type ResearchService } from './research-service';
import { CLAUDE_WEB_SEARCH, webSearchQuery } from '../lib/research-mcp-server';

/**
 * The research step's two injected functions (lib/research-pipeline.ts `ResearchDeps`), built on the research service
 * (src/research-service.ts):
 * - `runResearch` starts one run pinned to the PR's base and head, calls the explanation's provider with only the
 *   research tools, and returns the researcher's JSON with what the tools saw: lookups, revisions and the symbols whose
 *   callers were looked up. The run is always disposed.
 * - `readAtRev` reads a cited file for the citation check: at a pinned PR's base or head from its research clone, or
 *   at another repository's commit a tool returned, from GitHub. Anything else is missing.
 * - `blobIds` reads files' blob ids at a PR's base or head from the clone's trees, with no file contents, for the
 *   findings cache (lib/research-cache.ts). It pins the PR, so `readAtRev` can then check reused findings.
 */

/** Bytes of tool results one researcher call may read. */
export const RESEARCH_RESULT_BYTES = 512 * 1024;
/** A call's time budget when no deadline is given: inside the research step's 2-minute limit. */
export const RESEARCH_CALL_WALL_MS = 100_000;
/** Time kept back before the step's deadline, so the researcher can write its findings once its tools stop. */
export const RESEARCH_WRITE_MARGIN_MS = 15_000;
const MIN_WALL_MS = 1_000;
/** Pinned PRs and other-repository commits remembered for `readAtRev`. */
const PIN_LIMIT = 50;
const OTHER_REV_LIMIT = 500;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REV = /^[0-9a-f]{7,40}$/i;
const FULL_SHA = /^[0-9a-f]{40}$/;
/** Paths per `ls-tree` call, to keep its command line short. */
const BLOB_ID_BATCH = 200;
const NUL = 0;

export interface ResearchRunnerDeps {
  service: Pick<ResearchService, 'startRun'>;
  repos: Pick<ResearchRepos, 'ensureResearchRepo'>;
  /** A GitHub client with the signed-in token, for files in other repositories. */
  github: () => Octokit;
  /** The provider layer's generate (lib/provider.ts `getProvider`), or undefined when there is no such provider. */
  generate: (provider: Provider) => ((options: GenerateOptions) => Promise<string>) | undefined;
  now?: () => number;
  /** Every tool call a topic's run made, as the main process saw it: for diagnostics (the research eval's dumps). */
  onToolCall?: (topicId: string, call: ResearchToolCall) => void;
  /** Tree-sitter references, for the impact map's lookups on the clone. Without it, there are none. */
  references?: (path: string, text: string, symbol: string) => Promise<SyntaxReference[] | undefined>;
  /** Tree-sitter definitions: the impact map names the definition each caller sits in. */
  definitions?: (path: string, text: string) => Promise<SyntaxDefinition[] | undefined>;
}

/** One tool call: its input, its outcome, and its result or the error the researcher was sent. */
export interface ResearchToolCall {
  tool: ResearchToolName;
  outcome: 'ok' | 'error' | 'refused';
  input: unknown;
  result?: unknown;
  error?: string;
}

/**
 * A web call's pages and searches, scaled with its lookups (the research tier): 3 pages for a small PR's call or a
 * routine topic, up to 6 for a large risky one; 2 or 3 searches.
 */
export function webCaps(lookups: number): { webPages: number; webSearches: number } {
  const webPages = Math.min(6, Math.max(3, Math.round(lookups / 4)));
  return { webPages, webSearches: webPages >= 5 ? 3 : 2 };
}

/**
 * The research budget for one call: its tool uses, result bytes and the time left before the step's deadline, and
 * its web pages and searches when it has web lookups.
 */
export function researchCallBudget(
  options: Pick<ResearchRunOptions, 'maxLookups' | 'deadline'> & { web?: boolean },
  now: number
): ResearchBudget {
  const left =
    options.deadline === undefined ? RESEARCH_CALL_WALL_MS : options.deadline - now - RESEARCH_WRITE_MARGIN_MS;
  const toolUses = Math.max(1, Math.floor(options.maxLookups));
  return {
    toolUses,
    resultBytes: RESEARCH_RESULT_BYTES,
    wallMs: Math.max(MIN_WALL_MS, Math.min(RESEARCH_CALL_WALL_MS, left)),
    ...(options.web ? webCaps(toolUses) : {}),
  };
}

/** Every `{repo, rev}` a tool result carries: file locations, search matches, references, gh_file's commit. */
export function resultRevs(result: unknown, found: { repo: string; rev: string }[] = [], depth = 0) {
  if (!result || typeof result !== 'object' || depth > 6) return found;
  if (Array.isArray(result)) {
    for (const item of result) resultRevs(item, found, depth + 1);
    return found;
  }
  const value = result as Record<string, unknown>;
  if (typeof value.repo === 'string' && REPO.test(value.repo) && typeof value.rev === 'string' && REV.test(value.rev))
    found.push({ repo: value.repo, rev: value.rev.toLowerCase() });
  for (const child of Object.values(value)) if (child && typeof child === 'object') resultRevs(child, found, depth + 1);
  return found;
}

const WEB_FLAGS_UNKNOWN = 'This CLI version cannot run checked web searches.';

/** Whether a provider error says research cannot run with this CLI: it is missing, or it does not know the flags. */
function unavailableReason(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (/CLI not found/i.test(message)) return message.slice(0, 200);
  const unknownFlag = /unknown|unexpected|unrecognized|not supported|invalid option/i.test(message);
  if (unknownFlag && /--settings|permission-prompts/i.test(message)) return WEB_FLAGS_UNKNOWN;
  if (unknownFlag && /mcp|--tools|allowedTools|-c\b/i.test(message))
    return 'This CLI version cannot use the research tools.';
  return undefined;
}

/** A file's text at a commit in a research clone, or undefined for a folder, a missing, binary or oversized file. */
async function blobText(git: ResearchGit, rev: string, file: string): Promise<string | undefined> {
  const object = `${rev}:${file}`;
  const type = await git(['cat-file', '-t', object], { allowed: [0, 128] });
  if (type.code !== 0 || type.stdout.toString('utf8').trim() !== 'blob') return undefined;
  const size = Number((await git(['cat-file', '-s', object])).stdout.toString('utf8').trim());
  if (!Number.isFinite(size) || size > FILE_BYTE_LIMIT) return undefined;
  const data = (await git(['cat-file', 'blob', object])).stdout;
  return data.includes(0) ? undefined : data.toString('utf8');
}

/** Insertion order as recency: a key set again moves to the end, and the oldest go past `limit`. */
function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value as K);
}

export function createResearchRunner(
  deps: ResearchRunnerDeps
): Required<Pick<ResearchDeps, 'runResearch' | 'readAtRev' | 'blobIds'>> & Pick<ResearchDeps, 'impactLookups'> {
  const now = deps.now ?? Date.now;
  /** PRs research ran on, by `repo\0base\0head`: their two commits are readable from their clone. */
  const pins = new Map<string, { repo: string; baseSha: string; headSha: string }>();
  /** Other repositories' commits the tools returned, by `repo\0rev`. */
  const otherRevs = new Map<string, { repo: string; rev: string }>();

  /** One researcher call, with web lookups or without. */
  const runOnce = async (
    topic: Parameters<RunResearch>[0],
    options: Parameters<RunResearch>[2],
    web: boolean
  ): Promise<RawFindings> => {
    const { pr, signal } = options;
    signal.throwIfAborted();
    if (!options.model) throw new ResearchUnavailableError('No model is selected for research.');
    const generate = deps.generate(options.model.provider);
    if (!generate) throw new ResearchUnavailableError(`${options.model.provider} cannot run research.`);
    const baseSha = pr.baseSha.toLowerCase();
    const headSha = pr.headSha.toLowerCase();
    /** What the tools returned: every revision, and the symbols whose callers were looked up. */
    const revs = new Map<string, { repo: string; rev: string }>();
    const callers = new Set<string>();
    const run = await deps.service.startRun({
      spec: {
        repo: pr.repo,
        ...(pr.headRepo && pr.headRepo.toLowerCase() !== pr.repo.toLowerCase() ? { headRepo: pr.headRepo } : {}),
        number: pr.number ?? 0,
        baseSha,
        headSha,
        touchedPaths: pr.touchedPaths?.length ? pr.touchedPaths : topic.files,
      },
      // Read once the clone is ready: preparing it must not eat into the researcher's time.
      budget: () => researchCallBudget({ ...options, web }, now()),
      provider: options.model.provider,
      signal,
      ...(web ? { web: { message: options.content, ...(pr.description ? { description: pr.description } : {}) } } : {}),
      ...(deps.onToolCall
        ? {
            onCall: (tool: ResearchToolName, outcome: ResearchToolCall['outcome'], detail: ResearchCallDetail) => {
              if (outcome !== 'ok') deps.onToolCall?.(topic.id, { tool, outcome, ...detail });
            },
          }
        : {}),
      onResult: (tool: ResearchToolName, input: unknown, result: unknown) => {
        deps.onToolCall?.(topic.id, { tool, outcome: 'ok', input, result });
        if (tool === 'references') {
          const symbol = (input as { symbol?: unknown } | null)?.symbol;
          if (typeof symbol === 'string' && symbol) callers.add(symbol);
        }
        for (const found of resultRevs(result)) revs.set(`${found.repo.toLowerCase()}\0${found.rev}`, found);
      },
    });
    if (run.status !== 'ready') {
      signal.throwIfAborted();
      throw new ResearchUnavailableError(run.reason);
    }
    remember(pins, `${pr.repo.toLowerCase()}\0${baseSha}\0${headSha}`, { repo: pr.repo, baseSha, headSha }, PIN_LIMIT);
    // Every WebSearch the stream shows, and whether it returned a result: each must be a query the check allowed.
    const searches = new Map<string, { query: string | undefined; ran: boolean }>();
    try {
      let output: string;
      try {
        output = await generate({
          usageKind: 'research',
          content: options.content,
          systemPrompt: options.systemPrompt,
          model: options.model.model,
          effort: options.model.effort,
          thinking: false,
          isolated: true,
          researchTools: run.tools,
          signal,
          onToolCall: (call) => {
            if (call.name === CLAUDE_WEB_SEARCH && call.id)
              // A search with any input beside its query has no allowed query: if it ran, the backstop catches it.
              searches.set(call.id, { query: webSearchQuery(call.input), ran: false });
          },
          onToolResult: (result) => {
            const search = searches.get(result.id);
            if (!search || result.isError) return;
            search.ran = true;
            // A checked search's results are where web_fetch may go next.
            if (search.query !== undefined && run.web()?.searches.includes(search.query)) run.searchResults(result.output);
          },
        });
      } catch (error) {
        signal.throwIfAborted();
        const reason = unavailableReason(error);
        if (reason) throw new ResearchUnavailableError(reason);
        throw error;
      }
      const log = run.web();
      // The backstop: a search that ran without the check allowing its query means the hook did not hold. The call's
      // answer is thrown away, so nothing it found reaches the explanation.
      const allowed = log?.searches ?? [];
      const unchecked = [...searches.values()].filter(
        (search) => search.ran && (search.query === undefined || !allowed.includes(search.query))
      );
      if (unchecked.length) {
        console.warn(`[research] ${topic.id}: ${unchecked.length} web searches ran without Gnosis's check.`);
        throw new Error('A web search ran without Gnosis’s check, so this call’s findings were discarded');
      }
      const found = [...revs.values()];
      for (const rev of found)
        if (rev.repo.toLowerCase() !== pr.repo.toLowerCase() && FULL_SHA.test(rev.rev))
          remember(otherRevs, `${rev.repo.toLowerCase()}\0${rev.rev}`, rev, OTHER_REV_LIMIT);
      const raw: RawFindings = {
        output,
        lookups: run.used().toolUses,
        revs: found,
        callersChecked: [...callers],
        ...(log
          ? {
              web: {
                pages: log.pages,
                searches: log.searches.length,
                refused: log.refused.length,
                ...(log.refused.length ? { refusals: [...log.refused] } : {}),
              },
            }
          : {}),
      };
      return raw;
    } finally {
      await run.dispose();
    }
  };

  const runResearch: RunResearch = async (topic, _questions, options) => {
    // Web lookups only for a call with an external question, and only on a provider whose searches Gnosis checks.
    if (!options.web || !options.model) return runOnce(topic, options, false);
    const support = webLookupSupport(options.model.provider);
    if (!support.available) return { ...(await runOnce(topic, options, false)), webSkipped: support.reason };
    try {
      return await runOnce(topic, options, true);
    } catch (error) {
      // A CLI too old for the web run's flags fails before any model call: research goes on without the web.
      if (!(error instanceof ResearchUnavailableError) || options.signal.aborted) throw error;
      if (error.message !== WEB_FLAGS_UNKNOWN) throw error;
      return {
        ...(await runOnce(topic, options, false)),
        webSkipped: 'this Claude version cannot run checked web searches',
      };
    }
  };

  const readAtRev: ReadAtRev = async (repo, file, rev) => {
    let normal: string;
    try {
      normal = repoPath(file);
    } catch {
      return undefined;
    }
    if (!normal || !REPO.test(repo)) return undefined;
    const sha = rev.toLowerCase();
    const pin = [...pins.values()].find(
      (entry) => entry.repo.toLowerCase() === repo.toLowerCase() && (entry.baseSha === sha || entry.headSha === sha)
    );
    try {
      if (pin) {
        const [owner, name] = pin.repo.split('/');
        // A read for the citation check never evicts other clones.
        const clone = await deps.repos.ensureResearchRepo(owner, name, pin.baseSha, pin.headSha, undefined, {
          evict: false,
        });
        if (clone.status !== 'ready') return undefined;
        try {
          return await blobText(clone.git, sha, normal);
        } finally {
          clone.release();
        }
      }
      const other = otherRevs.get(`${repo.toLowerCase()}\0${sha}`);
      if (!other) return undefined;
      const [owner, name] = other.repo.split('/');
      const { data } = await deps.github().rest.repos.getContent({ owner, repo: name, path: normal, ref: other.rev });
      if (Array.isArray(data) || data.type !== 'file' || data.size > FILE_BYTE_LIMIT) return undefined;
      if (!('content' in data) || typeof data.content !== 'string') return undefined;
      const bytes = Buffer.from(data.content, 'base64');
      return bytes.includes(0) ? undefined : bytes.toString('utf8');
    } catch {
      return undefined;
    }
  };

  const blobIds: BlobIds = async (pr, rev, paths, signal) => {
    const found = new Map<string, string>();
    const baseSha = pr.baseSha.toLowerCase();
    const headSha = pr.headSha.toLowerCase();
    const sha = rev.toLowerCase();
    if (!REPO.test(pr.repo) || (sha !== baseSha && sha !== headSha)) return found;
    const wanted = [
      ...new Set(
        paths.flatMap((file) => {
          try {
            const normal = repoPath(file);
            return normal ? [normal] : [];
          } catch {
            return [];
          }
        })
      ),
    ];
    if (!wanted.length) return found;
    const [owner, name] = pr.repo.split('/');
    const clone = await deps.repos.ensureResearchRepo(owner, name, baseSha, headSha, signal);
    if (clone.status !== 'ready') return found;
    remember(pins, `${pr.repo.toLowerCase()}\0${baseSha}\0${headSha}`, { repo: pr.repo, baseSha, headSha }, PIN_LIMIT);
    try {
      for (let at = 0; at < wanted.length; at += BLOB_ID_BATCH) {
        // Trees only: a blobless clone fetches no file contents for this. Paths are literal, never patterns.
        const listing = await clone.git([
          '--literal-pathspecs',
          'ls-tree',
          '-z',
          '--full-tree',
          sha,
          '--',
          ...wanted.slice(at, at + BLOB_ID_BATCH),
        ]);
        let start = 0;
        const out = listing.stdout;
        for (let i = 0; i <= out.length; i++) {
          if (i < out.length && out[i] !== NUL) continue;
          const entry = out.subarray(start, i).toString('utf8');
          start = i + 1;
          const match = /^\d+ blob ([0-9a-f]{40,64})\t(.+)$/s.exec(entry);
          if (match && wanted.includes(match[2])) found.set(match[2], match[1]);
        }
      }
    } finally {
      clone.release();
    }
    return found;
  };

  /**
   * The impact map's lookups (lib/impact-map.ts) on the PR's clone: the research tools called directly, with no model
   * and no tool budget. The clone stays held until `release`.
   */
  const references = deps.references;
  const impactLookups: ResearchDeps['impactLookups'] = references
    ? async (pr, signal) => {
        const baseSha = pr.baseSha.toLowerCase();
        const headSha = pr.headSha.toLowerCase();
        if (!REPO.test(pr.repo)) return { unavailable: 'The repository name is not valid.' };
        const [owner, name] = pr.repo.split('/');
        const clone = await deps.repos.ensureResearchRepo(owner, name, baseSha, headSha, signal);
        if (clone.status !== 'ready') return { unavailable: clone.reason };
        remember(pins, `${pr.repo.toLowerCase()}\0${baseSha}\0${headSha}`, { repo: pr.repo, baseSha, headSha }, PIN_LIMIT);
        const tools = createResearchTools({
          spec: {
            repo: pr.repo,
            number: pr.number ?? 0,
            baseSha,
            headSha,
            touchedPaths: pr.touchedPaths ?? [],
          },
          git: clone.git,
          prefetch: clone.prefetch,
          references,
        });
        return {
          lookups: cloneImpactLookups({
            tools,
            baseSha,
            headSha,
            text: (rev, file) => blobText(clone.git, rev, file),
            ...(deps.definitions ? { definitions: deps.definitions } : {}),
          }),
          release: clone.release,
        };
      }
    : undefined;

  return { runResearch, readAtRev, blobIds, ...(impactLookups ? { impactLookups } : {}) };
}
