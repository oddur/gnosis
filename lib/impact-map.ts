import { parseDiffLines } from './diff-lines';
import type { AffectedSymbol } from './explanation-context';
import type { DependencyGraph } from './dependency-graph';
import { pathFileKinds } from './file-kinds';
import type { ResearchQuestionKind } from './research-questions';

/**
 * The impact map (cross-file research): before planning, for each symbol the PR changes, what code outside the diff
 * it touches, found by searching code without a model:
 * - callers outside the diff (file, the definition they sit in, line);
 * - implementers or overriders of a changed interface, trait, class or base method;
 * - tests that name it;
 * - readers of a changed constant or configuration key;
 * - remaining uses of a removed symbol.
 *
 * Lookups are injected (`ImpactLookups`): the research clone's tools at the PR's commits (lib/impact-lookups.ts), or
 * the PR's own files when there is no clone (`memoryImpactLookups`). A lookup that is unavailable or fails is left out
 * and named as a gap; the map never throws for a lookup. The planner gets a compact section of it, each researcher the
 * part about its topic's files, both in the user message after the shared parts. Everything is capped so prompts stay
 * small: `IMPACT_CAPS`.
 */

export const IMPACT_CAPS = {
  /** Symbols looked up, in the PR's order; the rest are named as a gap. */
  targets: 12,
  /** Sites listed per symbol and relation; the rest are counted. */
  sitesPerSymbol: 8,
  /** Lines of the planner's section, between its tags. */
  lines: 40,
  /** Every lookup, the clone's preparation excluded, ends by this much time. */
  timeMs: 10_000,
};
export type ImpactCaps = typeof IMPACT_CAPS;

/** One place in the code a lookup found. Lines from 1. */
export interface ImpactSite {
  path: string;
  line: number;
  text: string;
  /** The tag capture (`call`, `type`, `implementation`, …) or `text` for a plain text match. */
  kind?: string;
  /** The definition it sits in, or the implementing type, when known. */
  in?: string;
  /** In a hunk of this PR: the planner already sees it. */
  inDiff?: boolean;
}

export interface ImpactLookupResult {
  sites: ImpactSite[];
  /** A cap cut what was searched or returned. */
  truncated?: boolean;
  /** Files that name the symbol in a language that cannot be checked. */
  unchecked?: number;
  /** Why the result is partial, in a few words. */
  note?: string;
}

/**
 * The lookups, at the PR's base or head. Each may throw: the map records a gap and goes on. `signal` aborts when the
 * map's time runs out or the explanation is cancelled: a lookup should not start more work after it.
 */
export interface ImpactLookups {
  /** Where they read: the repository (the research clone) or only the PR's files and their imports. */
  scope: 'repository' | 'pr-files';
  /** Syntax-checked references to an identifier: calls, constructions, type uses. */
  references(name: string, rev: 'base' | 'head', signal?: AbortSignal): Promise<ImpactLookupResult>;
  /** Test files that name an identifier, at head. */
  testsFor(name: string, signal?: AbortSignal): Promise<ImpactLookupResult>;
  /** Lines matching a pattern (POSIX extended and JavaScript at once: `impactPatterns`). */
  search(pattern: string, rev: 'base' | 'head', signal?: AbortSignal): Promise<ImpactLookupResult>;
  /** The innermost definition around a line, as `Owner.name` or `name`. */
  enclosing?(path: string, line: number, rev: 'base' | 'head', signal?: AbortSignal): Promise<string | undefined>;
}

export type ImpactChange = 'modified' | 'removed';

/** A symbol the map looks up, and which relations it wants. */
export interface ImpactTarget {
  /** How the map names it: the symbol's citation, or the key. */
  label: string;
  /** The identifier looked up. */
  name: string;
  path: string;
  /** A definition kind, `constant` or `config key`. */
  kind: string;
  change: ImpactChange;
  /** Its own lines at head, left out of its callers. */
  own?: { start: number; end: number };
  /** The type whose implementers to find: itself for an interface, its owner for a method. */
  implementersOf?: string;
  wants: { callers: boolean; tests: boolean; readers: boolean; dependents: boolean };
}

export interface ImpactEntry {
  label: string;
  name: string;
  path: string;
  kind: string;
  change: ImpactChange;
  callers: ImpactSite[];
  implementers: ImpactSite[];
  tests: ImpactSite[];
  readers: ImpactSite[];
  dependents: ImpactSite[];
  /** Found in all, before the per-symbol cap. */
  totals: { callers: number; implementers: number; tests: number; readers: number; dependents: number };
  /** Tests were looked up (so none found means none). */
  testsChecked: boolean;
  /** References (or a search) were looked up for callers, readers or dependents. */
  usesChecked: boolean;
}

export interface ImpactMap {
  scope: ImpactLookups['scope'];
  entries: ImpactEntry[];
  /** What was not looked up, and why. */
  gaps: string[];
}

export const emptyImpactMap = (gaps: string[] = [], scope: ImpactMap['scope'] = 'repository'): ImpactMap => ({
  scope,
  entries: [],
  gaps,
});

type Hunk = { filePath: string; hunkHeader: string; content: string };

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const TYPE_KINDS = new Set(['interface', 'trait', 'class', 'struct', 'type', 'enum', 'impl']);
const CALLABLE_KINDS = new Set(['function', 'method', 'property', 'macro']);
const isTestFile = (path: string) => pathFileKinds(path).test.value;

// ── Changed constants and configuration keys ────────────────────────────────────────────────────────────────────

export interface ChangedKey {
  path: string;
  key: string;
  kind: 'constant' | 'config key';
  change: ImpactChange | 'added';
}

const CONFIG_FILE = /\.(json|ya?ml|toml|ini|env|properties|conf)$|(^|\/)\.env(\.[\w.-]+)?$/i;
/** `const MAX_RETRIES = 3`, `export const RETRY_LIMIT: number =`, `MAX_RETRIES = 3` (Python), `static final int X =`. */
const CONSTANT =
  /^\s*(?!(?:if|elif|else|while|for|return|assert|case|and|or|not|yield|await)\b)(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:(?:const|let|var|static|final|readonly|public|private|protected|internal)\s+)*(?:[\w<>[\]]+\s+)?([A-Z][A-Z0-9_]{2,})\b\s*(?::[^=]+)?=(?!=)/;
/** `"maxAttempts": 3`, `max_attempts: 3`, `MAX_ATTEMPTS=3`, `max_attempts = 3`. */
const CONFIG_KEY = /^\s*(?:-\s+)?["']?([A-Za-z_][\w.-]{2,})["']?\s*[:=]/;

/** Lockfiles: every key in them is generated. */
const LOCKFILE =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.ya?ml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum|[^/]*\.lock)$/i;
/** Fixtures, snapshots and test data: their keys are test inputs, not settings. */
const FIXTURE = /(^|\/)(fixtures?|__fixtures__|__snapshots__|testdata|test-data|mocks?|__mocks__)\//i;
/** Package manifests: scripts, metadata and dependency maps. */
const MANIFEST = /(^|\/)(package\.json|composer\.json|Cargo\.toml|pyproject\.toml|Pipfile|deno\.json|bower\.json)$/i;

/** CI and workflow files: their keys (`name`, `steps`, `on`) are the CI's, not settings code reads. */
const CI_FILE =
  /(^|\/)(\.github|\.circleci|\.buildkite|\.gitlab)\/|(^|\/)(\.gitlab-ci|azure-pipelines|bitbucket-pipelines|\.travis|appveyor)\.ya?ml$/i;

/** A file whose keys and constants can be settings: not a test, fixture, generated file, lockfile, CI file or manifest. */
const keyFile = (path: string) => {
  const kinds = pathFileKinds(path);
  return (
    !kinds.test.value &&
    !kinds.generated.value &&
    !LOCKFILE.test(path) &&
    !FIXTURE.test(path) &&
    !CI_FILE.test(path) &&
    // A manifest's keys are scripts, metadata and dependencies, not settings.
    !MANIFEST.test(path)
  );
};

/**
 * A configuration key shaped like a setting: dotted (`retry.max`), camelCase (`maxAttempts`), snake_case
 * (`max_attempts`) or UPPER_SNAKE (`MAX_ATTEMPTS`). A plain word such as `name`, `steps` or `description` is not.
 */
const SETTING_KEY = /\.|[a-z][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]/;

/**
 * The constants and configuration keys a PR's hunks change: an UPPER_CASE constant in code, or a key in a
 * configuration file, with whether it was added, modified (on both sides) or removed. In the hunks' order, once each.
 */
export function changedKeys(hunks: readonly Hunk[]): ChangedKey[] {
  const sides = new Map<
    string,
    { path: string; key: string; kind: ChangedKey['kind']; added: boolean; removed: boolean }
  >();
  for (const hunk of hunks) {
    const config = CONFIG_FILE.test(hunk.filePath);
    if (!keyFile(hunk.filePath)) continue;
    for (const line of parseDiffLines(hunk.hunkHeader, hunk.content)) {
      if (line.type !== 'add' && line.type !== 'remove') continue;
      const match = (config ? CONFIG_KEY : CONSTANT).exec(line.text);
      const key = match?.[1];
      if (!key) continue;
      if (config && !SETTING_KEY.test(key)) continue;
      // A configuration key's last segment is what code reads: `retry.maxAttempts` → `maxAttempts`.
      const name = config ? (key.split('.').at(-1) ?? key) : key;
      if (!IDENTIFIER.test(name) || name.length < 3) continue;
      const id = `${hunk.filePath}\0${name}`;
      const entry = sides.get(id) ?? {
        path: hunk.filePath,
        key: name,
        kind: config ? 'config key' : 'constant',
        added: false,
        removed: false,
      };
      if (line.type === 'add') entry.added = true;
      else entry.removed = true;
      sides.set(id, entry);
    }
  }
  return [...sides.values()].map(({ path, key, kind, added, removed }) => ({
    path,
    key,
    kind,
    change: added && removed ? 'modified' : added ? 'added' : 'removed',
  }));
}

// ── Targets ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What the map looks up, in the PR's order, at most `limit`: changed and removed definitions (never added ones: their
 * callers are in the diff), then changed and removed constants and keys not already a definition. Tests and names that
 * are not identifiers are skipped. Returns the targets and the labels left out by the cap.
 */
export function impactTargets(
  symbols: readonly AffectedSymbol[],
  keys: readonly ChangedKey[],
  limit = IMPACT_CAPS.targets
): { targets: ImpactTarget[]; skipped: string[] } {
  const all: ImpactTarget[] = [];
  const seen = new Set<string>();
  for (const symbol of symbols) {
    if (symbol.change === 'added' || symbol.kind === 'test' || symbol.kind === 'key') continue;
    if (!IDENTIFIER.test(symbol.name) || isTestFile(symbol.path)) continue;
    const id = `${symbol.path}\0${symbol.owner ?? ''}\0${symbol.name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const removed = symbol.change === 'removed';
    const type = TYPE_KINDS.has(symbol.kind);
    const owner =
      symbol.kind === 'method' && symbol.owner && /^[A-Z]/.test(symbol.owner) && IDENTIFIER.test(symbol.owner)
        ? symbol.owner
        : undefined;
    all.push({
      label: symbol.cite,
      name: symbol.name,
      path: symbol.path,
      kind: symbol.kind,
      change: removed ? 'removed' : 'modified',
      ...(!removed && symbol.side === 'after' ? { own: { start: symbol.start, end: symbol.end } } : {}),
      ...(!removed && type && symbol.kind !== 'enum'
        ? { implementersOf: symbol.name }
        : !removed && owner
          ? { implementersOf: owner }
          : {}),
      wants: {
        callers: !removed && (CALLABLE_KINDS.has(symbol.kind) || type),
        tests: !removed && CALLABLE_KINDS.has(symbol.kind),
        readers: false,
        dependents: removed,
      },
    });
  }
  // A method whose owner type is a target too: the owner's entry lists the implementers once.
  for (const target of all)
    if (
      target.kind === 'method' &&
      target.implementersOf &&
      all.some(
        (other) => other !== target && other.name === target.implementersOf && other.implementersOf === other.name
      )
    )
      delete target.implementersOf;
  const names = new Set(all.map((target) => target.name));
  for (const key of keys) {
    if (key.change === 'added' || names.has(key.key)) continue;
    names.add(key.key);
    const removed = key.change === 'removed';
    all.push({
      label: key.key,
      name: key.key,
      path: key.path,
      kind: key.kind,
      change: removed ? 'removed' : 'modified',
      wants: { callers: false, tests: false, readers: !removed, dependents: removed },
    });
  }
  return { targets: all.slice(0, limit), skipped: all.slice(limit).map((target) => target.label) };
}

// ── Patterns: POSIX extended (git grep -E) and JavaScript alike ────────────────────────────────────────────────

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Space or tab, written so both engines read it (no `\s` or `[[:space:]]`). */
const SPACE = '[ \t]';
const EDGE_BEFORE = '(^|[^A-Za-z0-9_$])';
const EDGE_AFTER = '([^A-Za-z0-9_$]|$)';

export const impactPatterns = {
  /** The name as a whole word. */
  word: (name: string) => `${EDGE_BEFORE}${escapeRegExp(name)}${EDGE_AFTER}`,
  /**
   * A type that implements or extends `name`: `class A implements B`, `class A extends B`, `interface A extends B`,
   * `impl B for A`, `class A(B)`, `class A : B`.
   */
  implementers: (name: string) => {
    const n = escapeRegExp(name);
    const after = `([^{]*[^A-Za-z0-9_$])?${n}${EDGE_AFTER}`;
    return [
      `(implements|extends)${SPACE}+${after}`,
      `impl(<[^>]*>)?${SPACE}+([A-Za-z0-9_]+::)*${n}(<[^>]*>)?${SPACE}+for${SPACE}`,
      `class${SPACE}+[A-Za-z0-9_]+${SPACE}*\\(([^)]*[^A-Za-z0-9_$])?${n}${EDGE_AFTER}`,
      `(class|struct|record)${SPACE}+[A-Za-z0-9_]+[^{(]*:${SPACE}*([^{]*,${SPACE}*)?${n}${EDGE_AFTER}`,
    ].join('|');
  },
};

/** The implementing type a line declares: `class A`, `impl B for A`, `struct A`. */
export function implementerName(text: string): string | undefined {
  const impl = /\bimpl\b(?:<[^>]*>)?\s+[\w:]+(?:<[^>]*>)?\s+for\s+([A-Za-z_][\w]*)/.exec(text);
  if (impl) return impl[1];
  return /\b(?:class|interface|struct|record|object)\s+([A-Za-z_$][\w$]*)/.exec(text)?.[1];
}

// ── Building an entry: filter, cap ──────────────────────────────────────────────────────────────────────────────

/** Each file's head lines a hunk shows: the planner sees those already. */
export function diffLinesByFile(hunks: readonly Hunk[]): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const hunk of hunks) {
    const lines = out.get(hunk.filePath) ?? new Set<number>();
    for (const line of parseDiffLines(hunk.hunkHeader, hunk.content))
      if (line.headLineNumber !== null) lines.add(line.headLineNumber);
    out.set(hunk.filePath, lines);
  }
  return out;
}

/** What the lookups returned for one target, before filtering. */
export interface RawImpact {
  references?: ImpactLookupResult;
  tests?: ImpactLookupResult;
  implementers?: ImpactLookupResult;
  readers?: ImpactLookupResult;
}

const siteKey = (site: Pick<ImpactSite, 'path' | 'line'>) => `${site.path}:${site.line}`;
const unique = (sites: readonly ImpactSite[]) => {
  const seen = new Set<string>();
  return sites.filter((site) => {
    const key = siteKey(site);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
const sorted = (sites: readonly ImpactSite[]) =>
  [...sites].sort((a, b) => Number(!!a.inDiff) - Number(!!b.inDiff) || a.path.localeCompare(b.path) || a.line - b.line);
/** A lookup that answered, and did not stop before listing anything. */
const listed = (result: ImpactLookupResult | undefined) => !!result && !(result.truncated && !result.sites.length);
const IMPORT_LINE =
  /^\s*(import\b|export\s+\{[^}]*\}\s+from\b|export\s+\*|from\s+\S+\s+import\b|use\s|#include\b|require\(|const\s+\{[^}]*\}\s*=\s*require\()/;

/**
 * One target's entry from what its lookups returned: callers are references outside the diff and outside its own
 * lines, not in tests and not imports; readers likewise, outside its own file; dependents of a removed symbol are every
 * use left at head, in the diff or not; implementers are declarations that name it. Each list is capped at
 * `perSymbol`, the totals kept.
 */
export function impactEntry(
  target: ImpactTarget,
  raw: RawImpact,
  diffLines: ReadonlyMap<string, ReadonlySet<number>>,
  perSymbol = IMPACT_CAPS.sitesPerSymbol
): ImpactEntry {
  const mark = (site: ImpactSite): ImpactSite =>
    diffLines.get(site.path)?.has(site.line) ? { ...site, inDiff: true } : site;
  const own = (site: ImpactSite) =>
    site.path === target.path && !!target.own && site.line >= target.own.start && site.line <= target.own.end;
  const uses = unique((raw.references?.sites ?? []).map(mark)).filter((site) => !own(site));
  const callers = target.wants.callers
    ? uses.filter((site) => !site.inDiff && !isTestFile(site.path) && !IMPORT_LINE.test(site.text))
    : [];
  // Every use left at head breaks once the symbol is gone, a test's too, and an import or re-export of it most of all.
  const dependents = target.wants.dependents ? uses : [];
  const readers = target.wants.readers
    ? unique((raw.readers?.sites ?? []).map(mark)).filter(
        (site) => !site.inDiff && site.path !== target.path && !IMPORT_LINE.test(site.text) && !isTestFile(site.path)
      )
    : [];
  const implementers = unique((raw.implementers?.sites ?? []).map(mark))
    .filter((site) => !own(site))
    .map((site) => ({ ...site, in: site.in ?? implementerName(site.text) }))
    .filter((site) => site.in !== target.implementersOf);
  const tests = unique((raw.tests?.sites ?? []).map(mark));
  // One test site per file: which tests name it matters, not every line.
  const testFiles = tests.filter((site, index) => tests.findIndex((other) => other.path === site.path) === index);
  const cap = (sites: readonly ImpactSite[]) => sorted(sites).slice(0, perSymbol);
  return {
    label: target.label,
    name: target.name,
    path: target.path,
    kind: target.kind,
    change: target.change,
    callers: cap(callers),
    implementers: cap(implementers),
    tests: cap(testFiles),
    readers: cap(readers),
    dependents: cap(dependents),
    totals: {
      callers: callers.length,
      implementers: implementers.length,
      tests: testFiles.length,
      readers: readers.length,
      dependents: dependents.length,
    },
    testsChecked: target.wants.tests && !!raw.tests,
    // A lookup cut off before it listed anything (a symbol named in too many files) did not check its uses.
    usesChecked:
      target.wants.callers || target.wants.dependents
        ? listed(raw.references)
        : target.wants.readers
          ? listed(raw.readers)
          : false,
  };
}

/**
 * Callers the dependency graph knows that the lookups did not find (lib/dependency-graph.ts): call edges into a changed
 * definition from a definition outside the diff. Ids are `path#Qualified.name`.
 */
export function graphCallers(
  graph: Pick<DependencyGraph, 'calls'> | undefined,
  target: Pick<ImpactTarget, 'name' | 'path'>,
  diffLines: ReadonlyMap<string, ReadonlySet<number>>
): ImpactSite[] {
  if (!graph) return [];
  const nodes = new Map(graph.calls.nodes.map((node) => [node.id, node]));
  const out: ImpactSite[] = [];
  for (const edge of graph.calls.edges) {
    if (edge.status === 'removed') continue;
    const [toPath, toName] = edge.to.split('#');
    if (toPath !== target.path || !toName || toName.split('.').at(-1)?.replace(/\(\)$/, '') !== target.name) continue;
    const from = nodes.get(edge.from);
    if (!from?.path || !from.line || from.status !== 'context') continue;
    if (diffLines.get(from.path)?.has(from.line)) continue;
    out.push({ path: from.path, line: from.line, text: '', kind: 'call', in: from.label.replace(/\(\)$/, '') });
  }
  return out;
}

// ── Collecting ──────────────────────────────────────────────────────────────────────────────────────────────────

class OutOfTime extends Error {}

/**
 * Builds the map: picks the targets, runs their lookups within `caps.timeMs`, and assembles the entries. Fail soft: a
 * lookup that throws or runs out of time is a gap, never an error. Throws only when `signal` aborts.
 */
export async function collectImpact(input: {
  symbols: readonly AffectedSymbol[];
  hunks: readonly Hunk[];
  lookups: ImpactLookups;
  graph?: Pick<DependencyGraph, 'calls'>;
  caps?: Partial<ImpactCaps>;
  /** Gaps known before any lookup, such as why there is no clone. */
  gaps?: string[];
  signal?: AbortSignal;
  /** A lookup still running when the time ran out or the map was cancelled: release the clone only once it settles. */
  onPending?: (work: Promise<unknown>) => void;
  now?: () => number;
}): Promise<ImpactMap> {
  const caps = { ...IMPACT_CAPS, ...input.caps };
  const now = input.now ?? Date.now;
  const deadline = now() + caps.timeMs;
  const { lookups, signal } = input;
  const gaps = [...(input.gaps ?? [])];
  const { targets, skipped } = impactTargets(input.symbols, changedKeys(input.hunks), caps.targets);
  if (skipped.length)
    gaps.push(`${skipped.length} more changed symbols were not looked up (the cap is ${caps.targets}).`);
  const diffLines = diffLinesByFile(input.hunks);
  const failures = new Map<string, number>();
  const notes = new Set<string>();
  let unchecked = 0;

  /**
   * One lookup within the time left; undefined when it failed. Its signal aborts when the time runs out or `signal`
   * does, and a lookup still running then is handed to `onPending`, so its caller releases the clone only once it
   * settles.
   */
  const within = async <T>(what: string, run: (lookup: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    signal?.throwIfAborted();
    const left = deadline - now();
    if (left <= 0) throw new OutOfTime();
    const stop = new AbortController();
    const cancel = () => stop.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onStop = () => {};
    let settled = false;
    let work: Promise<T> | undefined;
    try {
      // Started inside the try and the promise chain: a lookup that throws at once is a failed lookup, not a failed
      // explanation.
      work = Promise.resolve()
        .then(() => run(stop.signal))
        .finally(() => {
          settled = true;
        });
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new OutOfTime()), left);
          // Cancelling stops the wait at once, whether or not the lookup honours its signal.
          onStop = () => reject(new OutOfTime());
          stop.signal.addEventListener('abort', onStop, { once: true });
        }),
      ]);
    } catch (error) {
      if (work && !settled) {
        stop.abort(new OutOfTime());
        input.onPending?.(work.catch(() => undefined));
      }
      signal?.throwIfAborted();
      if (error instanceof OutOfTime) throw error;
      failures.set(what, (failures.get(what) ?? 0) + 1);
      return undefined;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      stop.signal.removeEventListener('abort', onStop);
    }
  };
  const noted = (result: ImpactLookupResult | undefined) => {
    if (result?.note) notes.add(result.note);
    unchecked += result?.unchecked ?? 0;
    return result;
  };

  const entries: ImpactEntry[] = [];
  let stoppedAt = -1;
  for (const [index, target] of targets.entries()) {
    try {
      const raw: RawImpact = {};
      // A constant or key is read as text, not called: a text search finds its remaining uses.
      const textual = target.kind === 'constant' || target.kind === 'config key';
      if (target.wants.callers || target.wants.dependents)
        raw.references = noted(
          textual
            ? await within('search', (stop) => lookups.search(impactPatterns.word(target.name), 'head', stop))
            : await within('references', (stop) => lookups.references(target.name, 'head', stop))
        );
      if (target.wants.readers)
        raw.readers = noted(
          await within('search', (stop) => lookups.search(impactPatterns.word(target.name), 'head', stop))
        );
      if (target.implementersOf) {
        const found = noted(
          await within('search', (stop) =>
            lookups.search(impactPatterns.implementers(target.implementersOf as string), 'head', stop)
          )
        );
        // A method's overriders are its owner's implementers.
        raw.implementers = found && {
          ...found,
          sites: found.sites.map((site) => ({ ...site, kind: 'implementation' })),
        };
      }
      if (target.wants.tests) raw.tests = noted(await within('tests', (stop) => lookups.testsFor(target.name, stop)));
      const entry = impactEntry(target, raw, diffLines, caps.sitesPerSymbol);
      // The dependency graph's callers the lookups missed (only callers: it reads one hop of imports, not importers).
      if (target.wants.callers) {
        const extra = graphCallers(input.graph, target, diffLines).filter(
          (site) => !entry.callers.some((known) => known.path === site.path && known.line === site.line)
        );
        if (extra.length) {
          entry.totals.callers += extra.length;
          entry.callers = sorted([...entry.callers, ...extra]).slice(0, caps.sitesPerSymbol);
        }
      }
      entries.push(entry);
    } catch (error) {
      if (!(error instanceof OutOfTime)) throw error;
      stoppedAt = index;
      break;
    }
  }
  if (stoppedAt >= 0)
    gaps.push(
      `Stopped after ${Math.round(caps.timeMs / 1000)} s: ${targets
        .slice(stoppedAt)
        .map((target) => target.label)
        .join(', ')} not looked up.`
    );

  // The definitions callers sit in, within the time left: best effort.
  if (lookups.enclosing && now() < deadline) {
    const enclosing = lookups.enclosing.bind(lookups);
    try {
      for (const entry of entries)
        for (const site of [...entry.callers, ...entry.readers, ...entry.dependents]) {
          if (site.in) continue;
          const name = await within('enclosing', (stop) => enclosing(site.path, site.line, 'head', stop));
          if (name) site.in = name;
        }
    } catch (error) {
      if (!(error instanceof OutOfTime)) throw error;
    }
  }
  for (const [what, count] of failures)
    if (what !== 'enclosing')
      gaps.push(`${count} ${what} ${count === 1 ? 'lookup' : 'lookups'} failed; those relations are not listed.`);
  if (unchecked) gaps.push(`${unchecked} files name a changed symbol in a language that cannot be checked.`);
  for (const note of notes) gaps.push(note);
  if (targets.some((target) => target.implementersOf) && input.hunks.some((hunk) => hunk.filePath.endsWith('.go')))
    gaps.push('Go types satisfy interfaces without naming them: their implementers are not found.');
  if (lookups.scope === 'pr-files')
    gaps.push('Searched only the PR’s files and the files they import, not the whole repository.');
  return { scope: lookups.scope, entries, gaps };
}

// ── The sections ────────────────────────────────────────────────────────────────────────────────────────────────

const siteText = (site: ImpactSite) =>
  `${site.path}:${site.line}${site.in ? ` ${site.in}` : ''}${site.inDiff ? ' (in this PR)' : ''}`;
const list = (sites: readonly ImpactSite[], total: number) =>
  `${sites.map(siteText).join(' · ')}${total > sites.length ? ` · +${total - sites.length} more` : ''}`;

/** An entry's lines: its header, then one line per relation it found; [] when it found nothing worth a line. */
function entryLines(entry: ImpactEntry): string[] {
  const rows: string[] = [];
  const { totals } = entry;
  // A type is used, not called; a method's name matches calls on any type that has a method of that name.
  const uses = TYPE_KINDS.has(entry.kind)
    ? 'used outside the diff'
    : entry.kind === 'method'
      ? `calls to a method named ${entry.name} outside the diff (on any type)`
      : 'callers outside the diff';
  if (totals.callers) rows.push(`  ${uses} (${totals.callers}): ${list(entry.callers, totals.callers)}`);
  // For a method, these are the types that extend or implement its owner: whether each overrides it is not checked.
  const implementersLabel =
    entry.kind === 'method' ? `subclasses or implementers of its type (may override ${entry.name})` : 'implementers';
  if (totals.implementers)
    rows.push(`  ${implementersLabel} (${totals.implementers}): ${list(entry.implementers, totals.implementers)}`);
  if (totals.readers) rows.push(`  read outside the diff (${totals.readers}): ${list(entry.readers, totals.readers)}`);
  if (entry.change === 'removed' && entry.usesChecked)
    rows.push(
      totals.dependents
        ? `  still used at head (${totals.dependents}): ${list(entry.dependents, totals.dependents)}`
        : '  no uses left at head'
    );
  if (entry.testsChecked)
    rows.push(totals.tests ? `  tests: ${list(entry.tests, totals.tests)}` : '  tests: none name it');
  // No test naming a changed function is a signal too: it points the planner at a `tested` question.
  const untested = entry.testsChecked && !totals.tests ? 1 : 0;
  const relations =
    totals.callers +
    totals.implementers +
    totals.readers +
    (entry.change === 'removed' && entry.usesChecked ? 1 : 0) +
    untested;
  if (!relations) return [];
  return [`\`${entry.label}\` ${entry.kind}, ${entry.change}, ${entry.path}`, ...rows];
}

/**
 * The map as prompt lines, at most `maxLines`: entries with something outside the diff first in the PR's order, then
 * one line naming the checked symbols with nothing outside it, then the gaps. Entries past the cap are counted.
 */
export function impactLines(map: ImpactMap, maxLines = IMPACT_CAPS.lines): string[] {
  const lines: string[] = [];
  let left = 0;
  for (const entry of map.entries) {
    const rows = entryLines(entry);
    if (!rows.length) continue;
    if (lines.length + rows.length > maxLines - 2) {
      left++;
      continue;
    }
    lines.push(...rows);
  }
  if (left) lines.push(`${left} more changed symbols with uses outside the diff were left out to keep this short.`);
  const quiet = map.entries
    .filter((entry) => !entryLines(entry).length && entry.usesChecked)
    .map((entry) => `\`${entry.label}\``);
  if (quiet.length && lines.length < maxLines)
    lines.push(`No callers or readers outside the diff: ${quiet.join(', ')}.`);
  for (const gap of map.gaps) {
    if (lines.length >= maxLines) break;
    lines.push(`Not checked: ${gap}`);
  }
  return lines.slice(0, maxLines);
}

const SCOPE_WORDS: Record<ImpactMap['scope'], string> = {
  repository: 'the repository at the PR’s head',
  'pr-files': 'the PR’s files and their imports',
};

/** The planner's section: the whole map, compact. Empty when the map has nothing to say. */
export function impactPromptSection(map: ImpactMap | undefined, maxLines = IMPACT_CAPS.lines): string {
  if (!map) return '';
  const lines = impactLines(map, maxLines);
  if (!lines.length) return '';
  return `<impact_map>
Code outside this diff that the changed symbols touch, found in ${SCOPE_WORDS[map.scope]} without a model. These are leads for open questions, not findings: never state them as facts.
${lines.join('\n')}
</impact_map>`;
}

/** The part of the map about a topic's files, for its researcher; empty when none of its symbols has an entry. */
export function topicImpactMap(map: ImpactMap | undefined, files: readonly string[]): ImpactMap | undefined {
  if (!map) return undefined;
  const wanted = new Set(files);
  const entries = map.entries.filter((entry) => wanted.has(entry.path));
  return entries.length ? { ...map, entries, gaps: [] } : undefined;
}

/** A researcher's `<impact>` block for one topic: where to start looking. */
export function topicImpactSection(map: ImpactMap | undefined, files: readonly string[], maxLines = 20): string {
  const own = topicImpactMap(map, files);
  if (!own) return '';
  const lines = impactLines(own, maxLines);
  if (!lines.length) return '';
  return `<impact>
Found without a model in ${SCOPE_WORDS[own.scope]}: start from these, and cite only lines you read.
${lines.join('\n')}
</impact>`;
}

/** Lines of a writer's `<impact>` block: a topic's slice stays short. */
export const WRITER_IMPACT_LINES = 12;

/**
 * A writer's `<impact>` block for its topic (cross-file research): the map's lines about the topic's files, with the
 * map's gaps, at most WRITER_IMPACT_LINES. It goes in the writer's user message, after the shared parts. Empty when the
 * map says nothing about the topic.
 */
export function writerImpactSection(
  map: ImpactMap | undefined,
  files: readonly string[],
  maxLines = WRITER_IMPACT_LINES
): string {
  const own = topicImpactMap(map, files);
  if (!own || !map) return '';
  const lines = impactLines({ ...own, gaps: map.gaps }, maxLines);
  if (!lines.length) return '';
  return `\n\n<impact>
Code outside this diff that this section's symbols touch, found by searching ${SCOPE_WORDS[own.scope]}:
${lines.join('\n')}
</impact>`;
}

/** The writers' shared directive for `<impact>` (system prompt, one line, the same for every writer). */
export const IMPACT_WRITER_DIRECTIVE =
  'IMPACT: <impact>, when present, lists code outside the diff that search found, with file:line. You may state those relations as facts, naming the file:line given. Raise an effect on that code that neither the diff, a finding nor <impact> confirms as an open question in reviewChecks. Never name a caller, implementer or test that is not listed or shown. A type listed as "may override" extends the type; say it overrides the method only when code shows it.';

/** What the map says about a topic's files: uses outside the diff, and the question kinds they point to. */
export function topicImpactSignals(
  map: ImpactMap | undefined,
  files: readonly string[]
): { outside: number; flagged: ResearchQuestionKind[] } {
  const own = topicImpactMap(map, files);
  if (!own) return { outside: 0, flagged: [] };
  let outside = 0;
  const flagged = new Set<ResearchQuestionKind>();
  for (const entry of own.entries) {
    const { totals } = entry;
    outside += totals.callers + totals.implementers + totals.readers + totals.dependents;
    if (totals.callers || totals.implementers) flagged.add('callers-contract');
    if (totals.readers) flagged.add('config-readers');
    if (entry.change === 'removed' && totals.dependents) flagged.add('removed-dependents');
    if (entry.testsChecked && !totals.tests) flagged.add('tested');
  }
  return { outside, flagged: [...flagged] };
}

// ── Lookups over files in memory ────────────────────────────────────────────────────────────────────────────────

/**
 * Lookups over texts already in memory, for when there is no research clone: the PR's changed files at base and head
 * and the files they import. References are tree-sitter checked when `references` can check the file, else whole-word
 * matches outside import lines. `definitions` names the enclosing definition.
 */
export function memoryImpactLookups(input: {
  base: Readonly<Record<string, string>>;
  head: Readonly<Record<string, string>>;
  /** Files the PR deletes: at base only, never at head. */
  deleted?: readonly string[];
  references?: (path: string, text: string, name: string) => Promise<{ line: number; kind: string }[] | undefined>;
  definitions?: (
    path: string,
    text: string
  ) => Promise<readonly { name: string; start: number; end: number }[] | undefined>;
}): ImpactLookups {
  const gone = new Set(input.deleted ?? []);
  const headFiles = Object.fromEntries(
    Object.entries({ ...input.base, ...input.head }).filter(([path]) => !gone.has(path))
  );
  const side = (rev: 'base' | 'head') => (rev === 'base' ? input.base : headFiles);
  const linesOf = (text: string) => text.split(/\r?\n/);
  const grep = (files: Readonly<Record<string, string>>, test: (line: string) => boolean): ImpactSite[] => {
    const out: ImpactSite[] = [];
    for (const [path, text] of Object.entries(files))
      linesOf(text).forEach((line, index) => {
        if (test(line)) out.push({ path, line: index + 1, text: line.trim().slice(0, 300), kind: 'text' });
      });
    return out;
  };
  const wordTest = (name: string) => {
    const word = new RegExp(impactPatterns.word(name));
    return (line: string) => word.test(line);
  };
  return {
    scope: 'pr-files',
    async references(name, rev) {
      const files = side(rev);
      const sites: ImpactSite[] = [];
      for (const [path, text] of Object.entries(files)) {
        if (!wordTest(name)(text)) continue;
        const found = input.references ? await input.references(path, text, name) : undefined;
        const lines = linesOf(text);
        if (found)
          for (const reference of found)
            sites.push({
              path,
              line: reference.line,
              text: (lines[reference.line - 1] ?? '').trim().slice(0, 300),
              kind: reference.kind,
            });
        // Imports included: a removed symbol's import is a use; callers and readers leave them out (`impactEntry`).
        else sites.push(...grep({ [path]: text }, wordTest(name)));
      }
      return { sites };
    },
    testsFor(name) {
      const files = Object.fromEntries(Object.entries(side('head')).filter(([path]) => isTestFile(path)));
      return Promise.resolve({ sites: grep(files, wordTest(name)) });
    },
    search(pattern, rev) {
      const regex = new RegExp(pattern);
      return Promise.resolve({ sites: grep(side(rev), (line) => regex.test(line)) });
    },
    async enclosing(path, line, rev) {
      const text = side(rev)[path];
      if (text === undefined || !input.definitions) return undefined;
      const definitions = await input.definitions(path, text);
      let best: { name: string; start: number; end: number } | undefined;
      for (const definition of definitions ?? [])
        if (
          definition.start <= line &&
          definition.end >= line &&
          (!best || definition.end - definition.start < best.end - best.start)
        )
          best = definition;
      return best?.name;
    },
  };
}
