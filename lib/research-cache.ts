import {
  checkFindings,
  type BlobIds,
  type Finding,
  type FindingCitation,
  type FindingKind,
  type FindingSource,
  type ReadAtRev,
  type ResearchPr,
} from './research-findings';

/**
 * The findings cache: checked research findings from the previous run at the same commits, so Regenerate and retries
 * do not research again. It is the step's big cost saver.
 *
 * - A record holds what one research call found for one open question of one topic: the repository, the PR's base
 *   and head commits, the topic's id and files, the question (normalized), and each finding with the blob id of every
 *   file it cites, on the side (base or head) it cites.
 * - Reuse is at the same repository, base and head only. A question like "who calls X" depends on files a finding
 *   does not cite, so an unchanged cited file does not prove the finding still holds on another commit. The blob ids
 *   stay in the records so that a safer rule across PRs can come later; today they are checked again too.
 * - A record is reused only on an exact match of repository, base, head, topic id, the topic's sorted files and the
 *   normalized question. A reworded or reordered question is researched again, and a finding never attaches to
 *   another topic, even one with the same files.
 * - A reused finding is checked again with `checkFindings`, exactly like a new finding: a bad citation drops it
 *   (fail closed).
 * - A question counts as answered when its record has at least one finding that survives, or was researched with
 *   nothing found. Only unanswered questions go to the model.
 * - A question is not recorded when the parser rejected or the citation check dropped any of its findings, and
 *   findings citing another repository or a web page are never cached: such questions are researched again.
 *
 * Least recently used records go first past `maxRecords` or `maxBytes`. Storage is injected (src/main.ts keeps it in
 * the app's data folder); Settings › Research clones › Clear empties it.
 */

export const FINDINGS_CACHE_MAX_RECORDS = 2000;
export const FINDINGS_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const VERSION = 3;

export type CacheSide = 'base' | 'head';

export interface CachedCitation extends FindingCitation {
  side: CacheSide;
  /** The cited file's blob id at that commit. */
  blob: string;
}

export interface CachedFinding {
  claim: string;
  kind: FindingKind;
  checked: string;
  citations: CachedCitation[];
}

export interface CacheRecord {
  /** `owner/name`, lower case. */
  repo: string;
  base: string;
  head: string;
  /** `normalizeQuestion`. */
  question: string;
  /** The topic's files, sorted. */
  files: string[];
  /** The topic's id (the section id). */
  topic: string;
  findings: CachedFinding[];
}

export interface FindingsStorage {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
}

/** A question as the cache keys it: lower case, without quotes, code marks or sentence punctuation, spaces collapsed. */
export function normalizeQuestion(question: string): string {
  return question
    .toLowerCase()
    .replace(/[`'"“”‘’]/g, '')
    .replace(/[?!,;:()[\]{}]+/g, ' ')
    .replace(/\.(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SHA = /^[0-9a-f]{40,64}$/;
const recordKey = (r: Pick<CacheRecord, 'repo' | 'base' | 'head' | 'topic' | 'files' | 'question'>) =>
  `${r.repo}\0${r.base}\0${r.head}\0${r.topic}\0${r.files.join('\n')}\0${r.question}`;
const sameFiles = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((file, index) => file === b[index]);
const sortedFiles = (files: readonly string[]) => [...new Set(files)].sort();

/** A stored record, checked when read: anything malformed is left out. */
function readRecord(value: unknown): CacheRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const r = value as Partial<CacheRecord>;
  if (typeof r.repo !== 'string' || typeof r.question !== 'string' || !r.question) return undefined;
  if (typeof r.base !== 'string' || !SHA.test(r.base) || typeof r.head !== 'string' || !SHA.test(r.head))
    return undefined;
  if (!Array.isArray(r.files) || !r.files.every((file) => typeof file === 'string')) return undefined;
  if (typeof r.topic !== 'string' || !r.topic) return undefined;
  if (!Array.isArray(r.findings)) return undefined;
  const findings: CachedFinding[] = [];
  for (const item of r.findings as unknown[]) {
    const f = item as Partial<CachedFinding> | null;
    if (!f || typeof f.claim !== 'string' || typeof f.checked !== 'string') return undefined;
    if (f.kind !== 'fact' && f.kind !== 'author-claim' && f.kind !== 'open-question') return undefined;
    if (!Array.isArray(f.citations)) return undefined;
    const citations: CachedCitation[] = [];
    for (const c of f.citations as (Partial<CachedCitation> | null)[]) {
      if (!c || typeof c.repo !== 'string' || typeof c.path !== 'string' || typeof c.rev !== 'string') return undefined;
      if (c.side !== 'base' && c.side !== 'head') return undefined;
      if (typeof c.blob !== 'string' || !/^[0-9a-f]{40,64}$/.test(c.blob)) return undefined;
      if (!Number.isSafeInteger(c.startLine) || !Number.isSafeInteger(c.endLine)) return undefined;
      citations.push({
        repo: c.repo,
        path: c.path,
        rev: c.rev,
        startLine: c.startLine as number,
        endLine: c.endLine as number,
        side: c.side,
        blob: c.blob,
      });
    }
    findings.push({ claim: f.claim, kind: f.kind, checked: f.checked, citations });
  }
  return {
    repo: r.repo,
    base: r.base,
    head: r.head,
    question: r.question,
    files: r.files,
    topic: r.topic,
    findings,
  };
}

export interface FindingsCacheOptions {
  maxRecords?: number;
  maxBytes?: number;
}

export function createFindingsCache(storage: FindingsStorage | undefined, options: FindingsCacheOptions = {}) {
  const maxRecords = options.maxRecords ?? FINDINGS_CACHE_MAX_RECORDS;
  const maxBytes = options.maxBytes ?? FINDINGS_CACHE_MAX_BYTES;
  /** Insertion order is recency: the oldest first. */
  const records = new Map<string, { record: CacheRecord; bytes: number }>();
  let bytes = 0;
  let loaded: Promise<void> | undefined;
  let writing: Promise<void> = Promise.resolve();

  const remove = (key: string) => {
    const entry = records.get(key);
    if (!entry) return;
    records.delete(key);
    bytes -= entry.bytes;
  };
  const add = (record: CacheRecord) => {
    const key = recordKey(record);
    remove(key);
    const size = JSON.stringify(record).length;
    if (size > maxBytes) return;
    records.set(key, { record, bytes: size });
    bytes += size;
    while (records.size > maxRecords || bytes > maxBytes) remove(records.keys().next().value as string);
  };
  const touch = (record: CacheRecord) => {
    const key = recordKey(record);
    const entry = records.get(key);
    if (!entry) return;
    records.delete(key);
    records.set(key, entry);
  };

  function load() {
    loaded ??= (async () => {
      try {
        const text = await storage?.read();
        if (!text) return;
        const data = JSON.parse(text) as { version?: unknown; records?: unknown };
        if (data.version !== VERSION || !Array.isArray(data.records)) return;
        for (const item of data.records) {
          const record = readRecord(item);
          if (record) add(record);
        }
      } catch {
        // A cache that cannot be read is an empty cache.
      }
    })();
    return loaded;
  }

  /** Writes after the previous write; a failed write only costs reuse later. */
  function save() {
    if (!storage) return Promise.resolve();
    const text = JSON.stringify({ version: VERSION, records: [...records.values()].map((entry) => entry.record) });
    writing = writing.then(() => storage.write(text)).catch(() => undefined);
    return writing;
  }

  return {
    /** Records at exactly these two commits for this topic id with exactly these files, the most recently used first. */
    async forTopic(
      repo: string,
      base: string,
      head: string,
      topic: string,
      files: readonly string[]
    ): Promise<CacheRecord[]> {
      await load();
      const key = repo.toLowerCase();
      const wanted = sortedFiles(files);
      return [...records.values()]
        .map((entry) => entry.record)
        .filter(
          (r) => r.repo === key && r.base === base && r.head === head && r.topic === topic && sameFiles(r.files, wanted)
        )
        .reverse();
    },
    async put(list: readonly CacheRecord[]) {
      await load();
      for (const record of list) add(record);
      if (list.length) await save();
    },
    /** Marks records used: they are evicted last. */
    async used(list: readonly CacheRecord[]) {
      await load();
      list.forEach(touch);
      if (list.length) await save();
    },
    async clear() {
      await load();
      records.clear();
      bytes = 0;
      await save();
    },
    async stats() {
      await load();
      return { records: records.size, bytes };
    },
  };
}

export type FindingsCache = ReturnType<typeof createFindingsCache>;

// ── Reuse ────────────────────────────────────────────────────────────────────

export interface CacheContext {
  cache: FindingsCache;
  blobIds: BlobIds;
  readAtRev: ReadAtRev;
  pr: Pick<ResearchPr, 'repo' | 'baseSha' | 'headSha'>;
  signal?: AbortSignal;
}

export interface CachedTopicAnswer {
  /** Indexes of the topic's questions the cache answered. */
  answered: Set<number>;
  /** By cached finding id: the indexes of the answered questions it answers (what research covered, per question). */
  questionsOf?: Map<string, number[]>;
  /** Checked again against the current commits, with ids `R1`, `R2`, … until the step numbers them. */
  findings: Finding[];
  sources: FindingSource[];
  /** Cached findings the check dropped, or whose cited files changed. */
  stale: number;
}

const revs = (pr: CacheContext['pr']) => ({ base: pr.baseSha.toLowerCase(), head: pr.headSha.toLowerCase() });

/** The blob ids of every path at the PR's base and head. Unreadable sides read as empty. */
async function currentBlobs(ctx: CacheContext, paths: { base: Set<string>; head: Set<string> }) {
  const { base, head } = revs(ctx.pr);
  const read = (rev: string, wanted: Set<string>) =>
    wanted.size
      ? ctx.blobIds(ctx.pr, rev, [...wanted], ctx.signal).catch(() => new Map<string, string>())
      : Promise.resolve(new Map<string, string>());
  const [atBase, atHead] = await Promise.all([read(base, paths.base), read(head, paths.head)]);
  return { base: atBase, head: atHead };
}

/**
 * What the previous run at these commits answers for each topic's questions, checked again. Never throws for a cache
 * problem: a failure reads as no answer.
 */
export async function cachedAnswers(
  ctx: CacheContext,
  topics: readonly { id: string; files: readonly string[]; questions: readonly string[] }[]
): Promise<Map<string, CachedTopicAnswer>> {
  const { base, head } = revs(ctx.pr);
  const repo = ctx.pr.repo.toLowerCase();
  // Only records at these very commits, for a topic with these very files.
  const byTopic = new Map<string, CacheRecord[]>();
  const wanted = { base: new Set<string>(), head: new Set<string>() };
  for (const topic of topics) {
    const same = await ctx.cache.forTopic(repo, base, head, topic.id, topic.files);
    byTopic.set(topic.id, same);
    same.forEach((record) =>
      record.findings.forEach((finding) => finding.citations.forEach((c) => wanted[c.side].add(c.path)))
    );
  }
  const blobs = await currentBlobs(ctx, wanted);
  /** A cached finding whose cited files still have their blobs; undefined when any differs or cannot be read. */
  const current = (finding: CachedFinding): CachedFinding | undefined =>
    finding.citations.every((c) => c.repo.toLowerCase() === repo && blobs[c.side].get(c.path) === c.blob)
      ? finding
      : undefined;

  const used: CacheRecord[] = [];
  const out = new Map<string, CachedTopicAnswer>();
  for (const topic of topics) {
    const records = byTopic.get(topic.id) ?? [];
    // Per question: only the record with exactly the same question.
    const picks: { index: number; record: CacheRecord }[] = [];
    topic.questions.forEach((question, index) => {
      const normal = normalizeQuestion(question);
      const record = records.find((item) => item.question === normal);
      if (record) picks.push({ index, record });
    });
    // One candidate per distinct finding, then the same citation check as new findings.
    const seen = new Map<string, { finding: Finding; questions: Set<number> }>();
    let next = 1;
    // Counted once per distinct finding, as the candidates are.
    const stale = new Set<string>();
    for (const pick of picks) {
      for (const cached of pick.record.findings) {
        const key = JSON.stringify([
          cached.claim,
          cached.kind,
          cached.citations.map((c) => [c.path, c.side, c.startLine, c.endLine]),
        ]);
        if (!current(cached)) {
          stale.add(key);
          continue;
        }
        const known = seen.get(key);
        if (known) {
          known.questions.add(pick.index);
          continue;
        }
        seen.set(key, {
          questions: new Set([pick.index]),
          finding: {
            id: `R${next++}`,
            topicId: topic.id,
            claim: cached.claim,
            kind: cached.kind,
            checked: cached.checked,
            citations: cached.citations.map(({ repo: r, path, rev, startLine, endLine }) => ({
              repo: r,
              path,
              rev,
              startLine,
              endLine,
            })),
          },
        });
      }
    }
    const candidates = [...seen.values()];
    const checked = candidates.length
      ? await checkFindings(
          candidates.map((candidate) => candidate.finding),
          { readAtRev: ctx.readAtRev, pr: ctx.pr }
        )
      : { findings: [], sources: [], counts: { kept: 0, dropped: 0, downgraded: 0 }, verdicts: [] };
    const survived = new Set(checked.findings.map((finding) => finding.id));
    const answered = new Set<number>();
    for (const pick of picks) {
      const alive = candidates.some(
        (candidate) => candidate.questions.has(pick.index) && survived.has(candidate.finding.id)
      );
      // Researched with nothing found answers the same question; anything else needs a finding that survived.
      if (alive || !pick.record.findings.length) {
        answered.add(pick.index);
        used.push(pick.record);
      }
    }
    // Only findings of answered questions are kept: the rest go to the model with their question.
    const keep = new Set(
      candidates
        .filter((candidate) => [...candidate.questions].some((index) => answered.has(index)))
        .map((candidate) => candidate.finding.id)
    );
    const findings = checked.findings.filter((finding) => keep.has(finding.id));
    const questionsOf = new Map(
      candidates
        .filter((candidate) => keep.has(candidate.finding.id))
        .map((candidate) => [candidate.finding.id, [...candidate.questions].filter((index) => answered.has(index))] as const)
    );
    out.set(topic.id, {
      answered,
      questionsOf,
      findings,
      sources: checked.sources.filter((source) => keep.has(source.id)),
      stale: stale.size + checked.counts.dropped,
    });
  }
  await ctx.cache.used(used).catch(() => undefined);
  return out;
}

/**
 * Records what one research call found, per question it asked, so a later run at the same commits can reuse it.
 * `asked` lists the call's questions in order (a finding's `question` is a 1-based index into it). A finding without a
 * question number goes with its topic's first question. A question is not recorded when it is in `dropped` (1-based:
 * the parser rejected or the citation check dropped one of its findings), or when any of its findings cannot be
 * cached (it cites another repository, or a cited file's blob id is unknown): it is researched again rather than
 * half-answered.
 */
export async function recordAnswers(
  ctx: CacheContext,
  asked: readonly { topicId: string; files: readonly string[]; question: string }[],
  findings: readonly Finding[],
  dropped: ReadonlySet<number> = new Set()
): Promise<void> {
  const { base, head } = revs(ctx.pr);
  const repo = ctx.pr.repo.toLowerCase();
  const sideOf = (rev: string): CacheSide | undefined => (rev === head ? 'head' : rev === base ? 'base' : undefined);
  const wanted = { base: new Set<string>(), head: new Set<string>() };
  for (const finding of findings)
    for (const c of finding.citations) {
      const side = sideOf(c.rev.toLowerCase());
      if (side && c.repo.toLowerCase() === repo) wanted[side].add(c.path);
    }
  const blobs = await currentBlobs(ctx, wanted);
  const groups = asked.map((_, index) => ({ findings: [] as CachedFinding[], bad: dropped.has(index + 1) }));
  for (const finding of findings) {
    let at = finding.question !== undefined ? finding.question - 1 : -1;
    if (!asked[at] || asked[at].topicId !== finding.topicId)
      at = asked.findIndex((question) => question.topicId === finding.topicId);
    if (at < 0) continue;
    const citations: CachedCitation[] = [];
    // A web page can change, and its text is not kept: a finding that cites one is researched again.
    let bad = !!finding.web?.length;
    for (const c of finding.citations) {
      const side = sideOf(c.rev.toLowerCase());
      const blob = side && c.repo.toLowerCase() === repo ? blobs[side].get(c.path) : undefined;
      if (!side || !blob) {
        bad = true;
        break;
      }
      citations.push({ ...c, rev: c.rev.toLowerCase(), side, blob });
    }
    if (bad) groups[at].bad = true;
    else groups[at].findings.push({ claim: finding.claim, kind: finding.kind, checked: finding.checked, citations });
  }
  const list = asked.flatMap((question, index) =>
    groups[index].bad
      ? []
      : [
          {
            repo,
            base,
            head,
            question: normalizeQuestion(question.question),
            topic: question.topicId,
            files: sortedFiles(question.files),
            findings: groups[index].findings,
          },
        ]
  );
  await ctx.cache.put(list.filter((record) => record.question));
}
