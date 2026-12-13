import type { Effort } from './effort';
import { findingRefs, splitSentences } from './explanation-grounding';
import type { ModelId, Provider } from './models';
import { QUOTE_MAX_CHARACTERS, QUOTE_MIN_CHARACTERS, quotedIn } from './web-text';

/**
 * Research findings (docs: research design Q3): the claim ledger a per-topic researcher returns, and the citation check
 * Gnosis runs on it in code, with no model call. A finding states one claim, its kind, and the lines that establish it.
 * - The researcher's JSON is parsed strictly: unknown fields are dropped, a malformed finding is rejected whole.
 * - Every citation is checked against the file at its commit: the file must exist there, the lines must be in range.
 *   A finding with any bad citation is dropped. A fact with no citation becomes an open question.
 * - A web citation (an external question's answer) names a page the run fetched and quotes a passage of it: the page
 *   must be one this call read, and the passage must be in its text. Otherwise the finding is dropped.
 * - The checked findings' cited lines become grounding material (lib/explanation-grounding.ts `findings`).
 *
 * The clone and the tools that read it come from elsewhere (the research tools). This module only sees them through
 * two injected functions, `ReadAtRev` and `RunResearch`.
 */

export type FindingKind = 'fact' | 'author-claim' | 'open-question';
export const FINDING_KINDS: readonly FindingKind[] = ['fact', 'author-claim', 'open-question'];

export interface FindingCitation {
  /** `owner/name`. */
  repo: string;
  /** Repository-relative path. */
  path: string;
  /** The commit the lines were read at. */
  rev: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
}

/** A web page a finding cites: its address, as `web_fetch` read it, and a passage of its text. */
export interface WebCitation {
  url: string;
  quote: string;
}

export interface Finding {
  /** `F1`, `F2`, …: unique in an explanation once checked (`renumberFindings`). */
  id: string;
  /** The planned topic it researched (the section id). */
  topicId: string;
  /** One sentence. */
  claim: string;
  kind: FindingKind;
  citations: FindingCitation[];
  /** Web pages it cites, for an external question. Absent when it cites none. */
  web?: WebCitation[];
  /** How the researcher established it. */
  checked: string;
  /** The 1-based number of the open question it answers, in the call's list (the findings cache keys on it). */
  question?: number;
}

/** A file's text at a commit, or undefined when it does not exist there. Injected: the research tools provide it. */
export type ReadAtRev = (repo: string, path: string, rev: string) => Promise<string | undefined>;

/**
 * The blob ids of files at one of a pinned PR's two commits, by path; a path that is not a file there is left out.
 * Injected: the research tools read them from the research clone's trees, without fetching any file contents. The
 * findings cache (lib/research-cache.ts) checks a cached finding's cited files with it.
 */
export type BlobIds = (
  pr: Pick<ResearchPr, 'repo' | 'baseSha' | 'headSha'>,
  rev: string,
  paths: readonly string[],
  signal?: AbortSignal
) => Promise<Map<string, string>>;

/** What one research call returns, before any check. */
export interface RawFindings {
  /** The researcher's answer: its JSON text, or the value already parsed. */
  output: unknown;
  /** Tool uses the call made. */
  lookups: number;
  /** Commits of other repositories the tools returned: citations there may use them. */
  revs?: { repo: string; rev: string }[];
  /** Symbols the `references` tool looked up callers for, for the verification note. */
  callersChecked?: string[];
  /** What the call's web lookups did, when it had them: the pages read (web citations are checked against them). */
  web?: {
    pages: readonly WebPage[];
    searches: number;
    /** Queries and addresses the public-names check refused, and the first one's reason. */
    refused: number;
    /** Each refusal's reason, in order. */
    refusals?: string[];
  };
  /** Why a call with an external question had no web lookups: the provider cannot run checked ones. */
  webSkipped?: string;
}

/** A page a research call read: the address asked for, where it was read after redirects, and its text. */
export interface WebPage {
  url: string;
  finalUrl: string;
  text: string;
}

/** The PR a research run is pinned to. */
export interface ResearchPr {
  /** `owner/name` of the base repository. */
  repo: string;
  baseSha: string;
  headSha: string;
  title: string;
  description?: string;
  url?: string;
  /** The PR's number: the research tools read its discussion. */
  number?: number;
  /** `owner/name` of the head repository, when it is a fork. */
  headRepo?: string;
  /** Every file the PR changes: research searches their folders unless a call asks for the whole repository. */
  touchedPaths?: string[];
}

/** The model a researcher runs on: the explanation's own provider, model and effort. */
export interface ResearchModel {
  provider: Provider;
  model: ModelId;
  effort?: Effort;
}

/** A planned topic, as the researcher sees it. */
export interface ResearchTopic {
  /** The section id it becomes (`slide-N`). */
  id: string;
  title: string;
  narrativeBrief: string;
  /** The files its hunks change. */
  files: string[];
}

export interface ResearchRunOptions {
  pr: ResearchPr;
  signal: AbortSignal;
  /** Tool uses allowed for this call (research design Q2). */
  maxLookups: number;
  /** The researcher's system prompt and message (lib/research-prompt.ts). */
  systemPrompt: string;
  content: string;
  /** The explanation's model. Without one, research is unavailable. */
  model?: ResearchModel;
  /** When the whole research step must end (ms since the epoch): a call's time budget stays inside it. */
  deadline?: number;
  /** The call has an external question: it may look things up on the web, when its provider can. */
  web?: boolean;
}

/** Runs one per-topic researcher with the research tools. Injected: the research tools provide it. */
export type RunResearch = (
  topic: ResearchTopic,
  questions: readonly string[],
  options: ResearchRunOptions
) => Promise<RawFindings>;

/** Thrown by `RunResearch` (or seen as its error name) when research cannot run: no clone, no tools, repo too large. */
export class ResearchUnavailableError extends Error {
  constructor(message = 'Research is unavailable') {
    super(message);
    this.name = 'ResearchUnavailableError';
  }
}

// ── Parsing ─────────────────────────────────────────────────────────────────

export class ResearchOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResearchOutputError';
  }
}

export const MAX_FINDINGS_PER_TOPIC = 12;
export const MAX_CITATIONS_PER_FINDING = 6;
export const MAX_WEB_CITATIONS_PER_FINDING = 3;
/** The longest cited range, in lines: a citation is evidence for one claim, not a whole file. */
export const MAX_CITED_LINES = 200;
const MAX_CLAIM = 400;
const MAX_CHECKED = 300;

const REPO = /^[\w.-]+\/[\w.-]+$/;
const SHA = /^[0-9a-f]{7,64}$/i;

function parseCitation(value: unknown): FindingCitation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const c = value as Record<string, unknown>;
  const { repo, path, rev, startLine, endLine } = c;
  if (typeof repo !== 'string' || !REPO.test(repo)) return undefined;
  if (typeof rev !== 'string' || !SHA.test(rev)) return undefined;
  if (typeof path !== 'string' || !path || path.length > 300) return undefined;
  // Repository-relative, forward slashes, nothing that climbs out.
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    return undefined;
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) return undefined;
  const start = startLine as number;
  const end = endLine as number;
  if (start < 1 || end < start || end - start + 1 > MAX_CITED_LINES) return undefined;
  return { repo, path, rev: rev.toLowerCase(), startLine: start, endLine: end };
}

function parseWebCitation(value: unknown): WebCitation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { url, quote } = value as Record<string, unknown>;
  if (typeof url !== 'string' || url.length > 2000 || typeof quote !== 'string') return undefined;
  try {
    if (new URL(url).protocol !== 'https:') return undefined;
  } catch {
    return undefined;
  }
  const passage = quote.replace(/\s+/g, ' ').trim();
  if (passage.length < QUOTE_MIN_CHARACTERS || passage.length > QUOTE_MAX_CHARACTERS) return undefined;
  return { url, quote: passage };
}

/** One finding, strictly: undefined when any field is malformed. */
function parseFinding(value: unknown, topicId: string): Finding | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const f = value as Record<string, unknown>;
  if (typeof f.id !== 'string' || !/^F[1-9]\d{0,2}$/.test(f.id)) return undefined;
  if (typeof f.kind !== 'string' || !FINDING_KINDS.includes(f.kind as FindingKind)) return undefined;
  if (typeof f.claim !== 'string') return undefined;
  const claim = f.claim.replace(/\s+/g, ' ').trim();
  // One sentence, and no reference to another finding: a claim stands alone.
  if (!claim || claim.length > MAX_CLAIM || splitSentences(claim).length !== 1 || /\[F\d+/.test(claim))
    return undefined;
  if (f.checked !== undefined && typeof f.checked !== 'string') return undefined;
  const checked = typeof f.checked === 'string' ? f.checked.replace(/\s+/g, ' ').trim() : '';
  if (checked.length > MAX_CHECKED) return undefined;
  if (f.citations !== undefined && !Array.isArray(f.citations)) return undefined;
  const raw = (f.citations as unknown[] | undefined) ?? [];
  if (raw.length > MAX_CITATIONS_PER_FINDING) return undefined;
  const citations: FindingCitation[] = [];
  for (const item of raw) {
    const citation = parseCitation(item);
    if (!citation) return undefined;
    citations.push(citation);
  }
  if (f.web !== undefined && !Array.isArray(f.web)) return undefined;
  const rawWeb = (f.web as unknown[] | undefined) ?? [];
  if (rawWeb.length > MAX_WEB_CITATIONS_PER_FINDING) return undefined;
  const web: WebCitation[] = [];
  for (const item of rawWeb) {
    const citation = parseWebCitation(item);
    if (!citation) return undefined;
    web.push(citation);
  }
  // Optional: which open question it answers. Anything but a small positive integer is left out, not rejected.
  const question = Number.isSafeInteger(f.question) && (f.question as number) >= 1 && (f.question as number) <= 99 ? (f.question as number) : undefined;
  return {
    id: f.id,
    topicId,
    claim,
    kind: f.kind as FindingKind,
    citations,
    ...(web.length ? { web } : {}),
    checked,
    ...(question ? { question } : {}),
  };
}

/** The JSON value of a researcher's answer: the text as JSON, or inside one ```json fence. Nothing is repaired. */
function jsonValue(output: unknown): unknown {
  if (typeof output !== 'string') return output;
  const text = output.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(text);
  try {
    return JSON.parse(fenced ? fenced[1] : text);
  } catch {
    throw new ResearchOutputError('The research answer is not JSON');
  }
}

/**
 * The researcher's findings, strictly: `{"findings": [...]}` and nothing else counts. Unknown fields are dropped. A
 * malformed finding or a duplicate id is rejected and counted in `rejected`; a well-formed one past `cap` is left out
 * and counted in `capped`. Throws `ResearchOutputError` when the answer as a whole is malformed.
 */
export function parseFindings(
  output: unknown,
  topicId: string,
  cap = MAX_FINDINGS_PER_TOPIC
): { findings: Finding[]; rejected: number; capped: number } {
  const value = jsonValue(output);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ResearchOutputError('The research answer is not a JSON object');
  const list = (value as Record<string, unknown>).findings;
  if (!Array.isArray(list)) throw new ResearchOutputError('The research answer has no findings list');
  const findings: Finding[] = [];
  const ids = new Set<string>();
  let rejected = 0;
  let capped = 0;
  for (const item of list) {
    const finding = parseFinding(item, topicId);
    if (!finding || ids.has(finding.id)) {
      rejected++;
      continue;
    }
    ids.add(finding.id);
    if (findings.length >= cap) capped++;
    else findings.push(finding);
  }
  return { findings, rejected, capped };
}

// ── The citation check ──────────────────────────────────────────────────────

/** A finding's cited lines: code material for the grounding check, with the file they come from. */
export interface FindingSource {
  id: string;
  kind: FindingKind;
  path?: string;
  /** A web citation's page: `text` is its quoted passage. */
  url?: string;
  text: string;
}

export interface FindingCounts {
  kept: number;
  dropped: number;
  downgraded: number;
}

export interface CheckedFindings {
  findings: Finding[];
  counts: FindingCounts;
  /** Each kept finding's cited lines, one entry per citation; a finding with no citation has one empty entry. */
  sources: FindingSource[];
  /** What happened to each finding, in input order, and why: for diagnostics (the research eval's dumps). */
  verdicts: FindingVerdict[];
}

export interface FindingVerdict {
  id: string;
  outcome: 'kept' | 'dropped' | 'downgraded';
  /** Why it was dropped or downgraded. */
  reason?: string;
}

export interface CitationCheckOptions {
  readAtRev: ReadAtRev;
  pr: Pick<ResearchPr, 'repo' | 'baseSha' | 'headSha'>;
  /** Commits of other repositories the tools returned. */
  revs?: readonly { repo: string; rev: string }[];
  /** Pages the call read: a web citation must quote one of them. Without them, every web citation is bad. */
  webPages?: readonly WebPage[];
}

/** An address as the web check compares it: parsed, without its fragment. */
const pageKey = (url: string) => {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return url;
  }
};

/** Two commit ids name the same commit: equal, or one a prefix (7+ characters) of the other. */
const sameRev = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

/**
 * The commit a citation names, as research may cite it: the PR's base or head, or a commit of another repository the
 * tools returned, written out in full. Undefined for any other commit.
 */
export function citableRev(
  citation: Pick<FindingCitation, 'repo' | 'rev'>,
  options: Omit<CitationCheckOptions, 'readAtRev'>
): string | undefined {
  const known =
    citation.repo.toLowerCase() === options.pr.repo.toLowerCase()
      ? [options.pr.baseSha, options.pr.headSha]
      : (options.revs ?? [])
          .filter((rev) => rev.repo.toLowerCase() === citation.repo.toLowerCase())
          .map((rev) => rev.rev);
  const matches = [...new Set(known.filter((rev) => sameRev(citation.rev, rev)).map((rev) => rev.toLowerCase()))];
  // A short id that names two known commits is ambiguous.
  if (matches.length !== 1) return undefined;
  // The longer of the two ids: the full one when either is.
  return matches[0].length >= citation.rev.length ? matches[0] : citation.rev.toLowerCase();
}

/** The lines of a file, without the empty line after a final newline. */
function fileLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * Checks every citation in code, then keeps, drops or downgrades each finding. Pure apart from `readAtRev`; a read that
 * fails counts as a missing file (fail closed). Each file is read once per commit.
 */
export async function checkFindings(
  findings: readonly Finding[],
  options: CitationCheckOptions
): Promise<CheckedFindings> {
  const reads = new Map<string, Promise<string[] | undefined>>();
  const read = (citation: FindingCitation) => {
    const key = `${citation.repo.toLowerCase()}\0${citation.rev}\0${citation.path}`;
    let lines = reads.get(key);
    if (!lines) {
      lines = options
        .readAtRev(citation.repo, citation.path, citation.rev)
        .then((text) => (typeof text === 'string' ? fileLines(text) : undefined))
        .catch(() => undefined);
      reads.set(key, lines);
    }
    return lines;
  };
  /** The cited text, or why the citation is bad. Its commit is written out in full first. */
  const cited = async (citation: FindingCitation): Promise<{ text: string } | { bad: string }> => {
    const where = `${citation.repo}:${citation.path}:${citation.startLine}-${citation.endLine} @ ${citation.rev}`;
    const rev = citableRev(citation, options);
    if (!rev) return { bad: `${where}: the commit is not the PR's base or head, or one the tools returned` };
    citation.rev = rev;
    const lines = await read(citation);
    if (!lines) return { bad: `${where}: no such file at that commit` };
    if (citation.endLine > lines.length) return { bad: `${where}: the file has ${lines.length} lines` };
    return { text: lines.slice(citation.startLine - 1, citation.endLine).join('\n') };
  };

  /** A web citation's problem, or undefined when its page was read and holds the passage. */
  const badWeb = (citation: WebCitation): string | undefined => {
    const key = pageKey(citation.url);
    const pages = (options.webPages ?? []).filter((page) => pageKey(page.url) === key || pageKey(page.finalUrl) === key);
    if (!pages.length) return `${citation.url}: not a page this research call read`;
    if (!pages.some((page) => quotedIn(citation.quote, page.text))) return `${citation.url}: the quoted passage is not on the page`;
    return undefined;
  };

  const counts: FindingCounts = { kept: 0, dropped: 0, downgraded: 0 };
  const kept: Finding[] = [];
  const sources: FindingSource[] = [];
  const verdicts: FindingVerdict[] = [];
  // Copies: the check writes each citation's commit out in full.
  const copies = findings.map((finding) => ({
    ...finding,
    citations: finding.citations.map((citation) => ({ ...citation })),
    ...(finding.web ? { web: finding.web.map((citation) => ({ ...citation })) } : {}),
  }));
  const results = await Promise.all(copies.map((finding) => Promise.all(finding.citations.map(cited))));
  copies.forEach((finding, index) => {
    const checked = results[index];
    const bad = [
      ...checked.flatMap((result) => ('bad' in result ? [result.bad] : [])),
      ...(finding.web ?? []).flatMap((citation) => badWeb(citation) ?? []),
    ];
    if (bad.length) {
      counts.dropped++;
      verdicts.push({ id: finding.id, outcome: 'dropped', reason: bad.join('; ') });
      return;
    }
    const texts = checked.map((result) => ('text' in result ? result.text : ''));
    let kind = finding.kind;
    if (kind === 'fact' && !finding.citations.length && !finding.web?.length) {
      kind = 'open-question';
      counts.downgraded++;
      verdicts.push({
        id: finding.id,
        outcome: 'downgraded',
        reason: 'a fact with no citation: kept as an open question',
      });
    } else verdicts.push({ id: finding.id, outcome: 'kept' });
    counts.kept++;
    const out = { ...finding, kind };
    kept.push(out);
    if (!out.citations.length && !out.web?.length) sources.push({ id: out.id, kind, text: '' });
    out.citations.forEach((citation, at) =>
      sources.push({ id: out.id, kind, path: citation.path, text: texts[at] ?? '' })
    );
    for (const citation of out.web ?? []) sources.push({ id: out.id, kind, url: citation.url, text: citation.quote });
  });
  return { findings: kept, counts, sources, verdicts };
}

/**
 * Gives findings from several topics ids unique in the explanation, F1 upward in order. Their sources follow. The
 * researcher's own ids are only unique per topic.
 */
export function renumberFindings(
  topics: readonly { findings: readonly Finding[]; sources: readonly FindingSource[] }[],
  first = 1
): { findings: Finding[]; sources: FindingSource[] }[] {
  let next = first;
  return topics.map((topic) => {
    const ids = new Map<string, string>();
    const findings = topic.findings.map((finding) => {
      const id = `F${next++}`;
      ids.set(finding.id, id);
      return { ...finding, id };
    });
    const sources = topic.sources.flatMap((source) => {
      const id = ids.get(source.id);
      return id ? [{ ...source, id }] : [];
    });
    return { findings, sources };
  });
}

// ── Saved findings, for the reader ─────────────────────────────────────────

/** A finding as saved with the explanation: what a citation chip needs. Open questions are saved as open points. */
export type SavedFinding = Pick<Finding, 'id' | 'kind' | 'claim' | 'citations' | 'web'>;

export const savedFinding = (finding: Finding): SavedFinding => ({
  id: finding.id,
  kind: finding.kind,
  claim: finding.claim,
  citations: finding.citations.map((citation) => ({ ...citation })),
  ...(finding.web?.length ? { web: finding.web.map((citation) => ({ ...citation })) } : {}),
});

/** Saved findings, checked when read: anything malformed is left out (fail closed). */
export function readSavedFindings(value: unknown): SavedFinding[] {
  if (!Array.isArray(value)) return [];
  const out: SavedFinding[] = [];
  for (const item of value) {
    const finding = parseFinding(item, '');
    if (finding && finding.kind !== 'open-question' && !out.some((other) => other.id === finding.id))
      out.push(savedFinding(finding));
  }
  return out;
}

export { FINDING_REF, findingRefs } from './explanation-grounding';

/**
 * A local Update keeps sections whose code did not change (src/main.ts `previousLocalSections`). The findings their text
 * references come with them under the same ids, so their chips still open the same lines; new findings are numbered
 * after the highest carried id (`nextFindingNumber`).
 */
export function carriedFindings(
  previous: unknown,
  kept: readonly { title?: string; narrative: string; details?: string; reviewFocus?: string | null }[]
): SavedFinding[] {
  const used = new Set(kept.flatMap((slide) => findingRefs(keptText(slide))));
  return readSavedFindings(previous).filter((finding) => used.has(finding.id));
}

/**
 * The number the next new finding gets: one past the highest id the previous explanation used, among its saved
 * findings (any kind) and every `[F#]` in the text it keeps, so a new finding never takes a kept reference's id.
 */
export function nextFindingNumber(previous: unknown, keptTexts: readonly string[] = []): number {
  const ids = [
    ...(Array.isArray(previous) ? previous : []).flatMap((item: unknown) =>
      item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
        ? [(item as { id: string }).id]
        : []
    ),
    ...keptTexts.flatMap((text) => findingRefs(text)),
  ];
  return ids.reduce((most, id) => Math.max(most, /^F\d+$/.test(id) ? Number(id.slice(1)) : 0), 0) + 1;
}

/** The text of kept sections (and a reused summary) that may reference findings. */
export const keptText = (slide: { title?: string; narrative: string; details?: string; reviewFocus?: string | null }) =>
  [slide.title ?? '', slide.narrative, slide.details ?? '', slide.reviewFocus ?? ''].join('\n');

