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
 * The findings cache: checked research findings kept across PRs and regenerations, so a question research already
 * answered is not researched again. It is the step's big cost saver.
 *
 * - A record holds what one research call found for one open question, at one PR's base and head: the repository,
 *   both commits, the question (normalized), the topic's files, and each finding with the blob id of every file it
 *   cites, on the side (base or head) it cites.
 * - A cached finding is reused only when every file it cites has the same blob at the current PR's commit on the same
 *   side. Its citations then move to the current commits, and it is checked again with `checkFindings`, exactly like
 *   a new finding: a bad citation drops it (fail closed). A finding with no citation (an open question, an uncited
 *   author claim) is reused only at the very same two commits.
 * - A question counts as answered when at least one of its cached findings survives, or when it was researched at the
 *   same two commits (even with nothing found). Only unanswered questions go to the model.
 * - Regenerating at the same commits may plan the questions in other words. When none of a topic's questions match, a
 *   record at the same two commits for a topic with exactly the same files answers the topic.
 * - Findings citing another repository are never cached: their commits cannot be checked the same way.
 *
 * Least recently used records go first past `maxRecords` or `maxBytes`. Storage is injected (src/main.ts keeps it in
 * the app's data folder); Settings › Research clones › Clear empties it.
 */

export const FINDINGS_CACHE_MAX_RECORDS = 2000;
export const FINDINGS_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const VERSION = 1;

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
const recordKey = (r: Pick<CacheRecord, 'repo' | 'base' | 'head' | 'question'>) =>
  `${r.repo}\0${r.base}\0${r.head}\0${r.question}`;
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
  return { repo: r.repo, base: r.base, head: r.head, question: r.question, files: r.files, findings };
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
    /** The records for a question in a repository, the most recently used first. */
    async forQuestion(repo: string, question: string): Promise<CacheRecord[]> {
      await load();
      const wanted = normalizeQuestion(question);
      const key = repo.toLowerCase();
      return [...records.values()]
        .map((entry) => entry.record)
        .filter((record) => record.repo === key && record.question === wanted)
        .reverse();
    },
    /** Records at exactly these two commits for a topic with exactly these files. */
    async forTopic(repo: string, base: string, head: string, files: readonly string[]): Promise<CacheRecord[]> {
      await load();
      const key = repo.toLowerCase();
      const wanted = sortedFiles(files);
      return [...records.values()]
        .map((entry) => entry.record)
        .filter((r) => r.repo === key && r.base === base && r.head === head && sameFiles(r.files, wanted))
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
  /** The whole topic was answered by a record at the same commits for the same files. */
  byTopic: boolean;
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
 * What the cache answers for each topic's questions, checked against the current commits. Never throws for a cache
 * problem: a failure reads as no answer.
 */
export async function cachedAnswers(
  ctx: CacheContext,
  topics: readonly { id: string; files: readonly string[]; questions: readonly string[] }[]
): Promise<Map<string, CachedTopicAnswer>> {
  const { base, head } = revs(ctx.pr);
  const repo = ctx.pr.repo.toLowerCase();
  const exact = (record: CacheRecord) => record.base === base && record.head === head;
  // Every candidate record per topic and question, and per topic for the same-files fallback.
  const byQuestion = new Map<string, CacheRecord[][]>();
  const byTopic = new Map<string, CacheRecord[]>();
  const wanted = { base: new Set<string>(), head: new Set<string>() };
  const want = (record: CacheRecord) =>
    record.findings.forEach((finding) => finding.citations.forEach((c) => wanted[c.side].add(c.path)));
  for (const topic of topics) {
    const lists = await Promise.all(topic.questions.map((question) => ctx.cache.forQuestion(repo, question)));
    byQuestion.set(topic.id, lists);
    lists.flat().forEach(want);
    const same = await ctx.cache.forTopic(repo, base, head, topic.files);
    byTopic.set(topic.id, same);
    same.forEach(want);
  }
  const blobs = await currentBlobs(ctx, wanted);
  /** A cached finding whose cited files are unchanged, moved to the current commits; undefined when any changed. */
  const current = (record: CacheRecord, finding: CachedFinding): CachedFinding | undefined => {
    if (!finding.citations.length) return exact(record) ? finding : undefined;
    const moved: CachedCitation[] = [];
    for (const c of finding.citations) {
      if (c.repo.toLowerCase() !== repo || blobs[c.side].get(c.path) !== c.blob) return undefined;
      moved.push({ ...c, rev: c.side === 'base' ? base : head });
    }
    return { ...finding, citations: moved };
  };

  const used: CacheRecord[] = [];
  const out = new Map<string, CachedTopicAnswer>();
  for (const topic of topics) {
    // Per question: the most recent record with a usable finding, or one researched at these very commits.
    const picks: { index: number; record: CacheRecord; findings: CachedFinding[]; stale: number }[] = [];
    (byQuestion.get(topic.id) ?? []).forEach((candidates, index) => {
      for (const record of candidates) {
        const usable = record.findings.map((finding) => current(record, finding));
        const kept = usable.filter((finding): finding is CachedFinding => !!finding);
        if (kept.length || exact(record)) {
          picks.push({ index, record, findings: kept, stale: usable.length - kept.length });
          return;
        }
      }
    });
    let topicWide = false;
    if (!picks.length && topic.questions.length) {
      const same = byTopic.get(topic.id) ?? [];
      if (same.length) {
        topicWide = true;
        for (const record of same)
          picks.push({
            index: -1,
            record,
            findings: record.findings.map((f) => current(record, f)).filter((f): f is CachedFinding => !!f),
            stale: 0,
          });
      }
    }
    // One candidate per distinct finding, then the same citation check as new findings.
    const seen = new Map<string, { finding: Finding; questions: Set<number> }>();
    let next = 1;
    for (const pick of picks) {
      for (const cached of pick.findings) {
        const key = JSON.stringify([
          cached.claim,
          cached.kind,
          cached.citations.map((c) => [c.path, c.side, c.startLine, c.endLine]),
        ]);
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
    let topicUsed = false;
    for (const pick of picks) {
      const alive = candidates.some(
        (candidate) => candidate.questions.has(pick.index) && survived.has(candidate.finding.id)
      );
      // Researched here with nothing found still answers it; anything else needs a finding that survived.
      if (alive || (exact(pick.record) && !pick.record.findings.length)) {
        if (pick.index >= 0) answered.add(pick.index);
        used.push(pick.record);
        topicUsed = true;
      }
    }
    const all = topicWide && topicUsed;
    if (all) topic.questions.forEach((_, index) => answered.add(index));
    out.set(topic.id, {
      answered,
      byTopic: all,
      findings: checked.findings,
      sources: checked.sources,
      stale: picks.reduce((sum, pick) => sum + pick.stale, 0) + checked.counts.dropped,
    });
  }
  await ctx.cache.used(used).catch(() => undefined);
  return out;
}

/**
 * Records what one research call found, per question it asked, so later runs can reuse it. `asked` lists the call's
 * questions in order (a finding's `question` is a 1-based index into it). A finding without a question number goes
 * with its topic's first question. A question is not recorded when any of its findings cannot be cached (it cites
 * another repository, or a cited file's blob id is unknown), so it is researched again rather than half-answered.
 */
export async function recordAnswers(
  ctx: CacheContext,
  asked: readonly { topicId: string; files: readonly string[]; question: string }[],
  findings: readonly Finding[]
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
  const groups = asked.map(() => ({ findings: [] as CachedFinding[], bad: false }));
  for (const finding of findings) {
    let at = finding.question !== undefined ? finding.question - 1 : -1;
    if (!asked[at] || asked[at].topicId !== finding.topicId)
      at = asked.findIndex((question) => question.topicId === finding.topicId);
    if (at < 0) continue;
    const citations: CachedCitation[] = [];
    let bad = false;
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
            files: sortedFiles(question.files),
            findings: groups[index].findings,
          },
        ]
  );
  await ctx.cache.put(list.filter((record) => record.question));
}
