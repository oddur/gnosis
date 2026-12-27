import { changeBlocks, keptOpen, SENSITIVE_REASON, type NoiseBlock } from './semantic-noise';
import { hasHiddenCharacters, sensitiveChange, setAsideOf } from './noise-safety';

/**
 * Dependency bumps in one line: a lockfile's diff read into "react 18.2.0 → 18.3.1 · 3 transitive updated · 1 removed",
 * with the lockfile's lines folded under it (the `dependencies` noise switch), and what matters for security always
 * open.
 *
 * It reads the patch alone, as GitHub sends it, so Changes and the Explanation read the same thing. Each changed line
 * must belong to a package entry the patch shows (its header in the hunk), or be a line that needs none (a dependency
 * range, a closing bracket, the lockfile's format version). Any other changed line, an entry whose name or version the
 * patch does not show, or a format it does not know: the lockfile is not understood, and nothing folds. No patch (a
 * diff too large for GitHub) is never understood.
 *
 * Always open, never folded, each with a chip that goes to its line:
 * - a package new to the lockfile, direct or transitive;
 * - a changed registry for a package (the whole registry source, not only its host), or one other than the
 *   ecosystem's default when the old one is out of view;
 * - an alias: a package entry whose name changed, or whose tarball or resolution names another package;
 * - a changed integrity hash or checksum for the same version;
 * - a new install script (`hasInstallScript`, pnpm's `requiresBuild`);
 * - a Git, URL or path dependency (a local path, `link:`, `file:`, a patched package, a Go `replace`).
 *
 * Formats: npm (package-lock.json and npm-shrinkwrap.json, versions 2 and 3), pnpm (pnpm-lock.yaml, versions 6 to 9),
 * Yarn classic and Yarn 2+ (yarn.lock), Cargo (Cargo.lock), Go (go.sum, and go.mod for its summary only, never folded),
 * uv (uv.lock) and Poetry (poetry.lock).
 */

export type DependencyFormat = 'npm' | 'pnpm' | 'yarn' | 'cargo' | 'go-sum' | 'go-mod' | 'uv' | 'poetry';
export type RiskKind = 'new-package' | 'source' | 'integrity' | 'install-script' | 'git' | 'url' | 'path' | 'alias';

export interface DependencyChange {
  name: string;
  from?: string;
  to?: string;
  /** A dependency of the project itself, when the lockfile says so; undefined when it does not tell. */
  direct?: boolean;
}
export interface DependencyRisk {
  kind: RiskKind;
  name: string;
  version?: string;
  /** Plain words: "New package: left-pad 1.0.0". */
  label: string;
  /** Where its line is, to go to it. */
  side: 'before' | 'after';
  line: number;
}
export interface DependencySummary {
  format: DependencyFormat;
  updated: DependencyChange[];
  added: DependencyChange[];
  removed: DependencyChange[];
  risks: DependencyRisk[];
  /** The changed lines the risks hold, as `a12` and `b7`: never folded. */
  riskLines: ReadonlySet<string>;
  /** The one line: "react 18.2.0 → 18.3.1 · 3 transitive updated · 1 removed". */
  line: string;
  /** The lockfile folds under the summary: false for a manifest (go.mod), which is only summed up. */
  folds: boolean;
}

/** The format a path's dependency file is in, or undefined. */
export function dependencyFormat(path: string): DependencyFormat | undefined {
  const name = (path.split('/').at(-1) ?? '').toLowerCase();
  switch (name) {
    case 'package-lock.json':
    case 'npm-shrinkwrap.json':
      return 'npm';
    case 'pnpm-lock.yaml':
      return 'pnpm';
    case 'yarn.lock':
      return 'yarn';
    case 'cargo.lock':
      return 'cargo';
    case 'go.sum':
      return 'go-sum';
    case 'go.mod':
      return 'go-mod';
    case 'uv.lock':
      return 'uv';
    case 'poetry.lock':
      return 'poetry';
    default:
      return undefined;
  }
}

// ── Patch rows ───────────────────────────────────────────────────────────────

interface Row {
  type: ' ' | '+' | '-';
  text: string;
  /** The line on the side it is on; a context row has both. */
  oldLine?: number;
  newLine?: number;
  /** A new hunk starts here: entries never carry across hunks. */
  first: boolean;
}

/** A patch's rows with their line numbers; undefined for a patch that does not parse. */
function patchRows(patch: string): Row[] | undefined {
  const rows: Row[] = [];
  let oldLine = 0,
    newLine = 0,
    first = false,
    any = false;
  for (const line of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]) + (header[2] === '0' ? 1 : 0);
      newLine = Number(header[3]) + (header[4] === '0' ? 1 : 0);
      first = true;
      any = true;
      continue;
    }
    if (!any || line.startsWith('\\')) continue;
    const sign = line[0];
    if (sign === '+') rows.push({ type: '+', text: line.slice(1), newLine: newLine++, first });
    else if (sign === '-') rows.push({ type: '-', text: line.slice(1), oldLine: oldLine++, first });
    else if (sign === ' ' || line === '') rows.push({ type: ' ', text: line.slice(1), oldLine: oldLine++, newLine: newLine++, first });
    else return undefined;
    first = false;
  }
  return any ? rows : undefined;
}

type Side = 'before' | 'after';
const sidesOf = (row: Row): Side[] => (row.type === ' ' ? ['before', 'after'] : row.type === '-' ? ['before'] : ['after']);
const lineOf = (row: Row, side: Side) => (side === 'before' ? row.oldLine : row.newLine) ?? 0;
const lineKey = (side: Side, line: number) => `${side === 'before' ? 'b' : 'a'}${line}`;

// ── Entries ──────────────────────────────────────────────────────────────────

type Source = { kind: 'registry' | 'git' | 'url' | 'path'; host?: string; text: string; /** Yarn 2+: the package its resolution names. */ resolves?: string };

interface Entry {
  side: Side;
  kind: 'package' | 'project';
  name?: string;
  version?: string;
  /** The entry's header changed on this side: it is new, or gone, here. */
  headerChanged: boolean;
  /** Changed lines on its side. */
  changed: number[];
  /** Its header's line, else its first line the patch shows. */
  line: number;
  source?: { value: Source; line: number; changed: boolean };
  hash?: { value: string; line: number; changed: boolean };
  script?: { line: number; changed: boolean };
  /** Names its dependency lists changed: for a project's own entry, the direct dependencies. */
  dependencyNames: string[];
}

interface Parsed {
  entries: Entry[];
  /** Changed rows that need no entry but carry a risk of their own (a path in a pnpm importer, a Go replace). */
  looseRisks: DependencyRisk[];
  /** Artifacts by URL or file name, with their hash, on each side (uv, Poetry). */
  artifacts: { side: Side; key: string; hash: string; host?: string; line: number; changed: boolean; entry?: Entry }[];
  /** Direct names the lockfile states outside any entry (pnpm importers, go.mod). */
  direct: Set<string>;
  /** Names whose lines the lockfile marks indirect (go.mod `// indirect`). */
  indirect: Set<string>;
}

/** Thrown inside a reader: a changed line it does not understand. The lockfile then does not fold. */
class NotUnderstood extends Error {}
function fail(why: string): never {
  throw new NotUnderstood(why);
}

const unquote = (text: string) => text.trim().replace(/,$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
const indentOf = (text: string) => /^ */.exec(text)?.[0].length ?? 0;
const closing = (text: string) => /^\s*[}\]][,]?\s*$/.test(text);

/**
 * The ecosystems' default registries, as whole sources: npm and Yarn tarball bases, Yarn 2+'s configured `npm:`
 * registry, crates.io's index (Git and sparse) and PyPI. Compared as whole text, so another index on the same host
 * (`registry+https://github.com/someone/index`) is another registry.
 */
const DEFAULT_REGISTRIES = new Set([
  'https://registry.npmjs.org',
  'https://registry.yarnpkg.com',
  'npm:',
  'registry+https://github.com/rust-lang/crates.io-index',
  'sparse+https://index.crates.io',
  'https://pypi.org/simple',
]);
/** Hosts a uv or Poetry artifact may come from without a chip of its own: PyPI's. */
const ARTIFACT_HOSTS = new Set(['pypi.org', 'files.pythonhosted.org']);

/** A Python package or file name, as PEP 503 compares them: lowercase, with runs of `-`, `_` and `.` the same. */
const pep503 = (text: string) => text.toLowerCase().replace(/[-_.]+/g, '-');
/** A registry tarball URL's package name and registry base: `https://r.example/@s/n/-/n-1.0.0.tgz`. */
function registryTarball(url: string): { name: string; file: string; base: string } | undefined {
  const clean = url.split(/[#?]/)[0];
  const at = clean.indexOf('/-/');
  if (at < 0) return undefined;
  const parts = clean.slice(0, at).split('/');
  let name = decodeURIComponentSafe(parts.pop() ?? '');
  if (parts.at(-1)?.startsWith('@')) name = `${parts.pop()}/${name}`;
  return { name, file: clean.slice(at + 3), base: parts.join('/') };
}
function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
/** The package a registry source names, when it names one: a tarball's path, a Yarn 2+ resolution's name. */
function namedPackage(source: Source): string | undefined {
  if (source.kind !== 'registry') return undefined;
  if (source.resolves) return source.resolves;
  return registryTarball(source.text)?.name;
}
/** Whether a registry source names another package than its entry: an alias, even from the same registry. */
function aliased(source: Source, name: string | undefined): boolean {
  if (source.kind !== 'registry' || !name) return false;
  const named = namedPackage(source);
  if (named !== undefined && named !== name) return true;
  const tarball = registryTarball(source.text);
  return !!tarball && !tarball.file.startsWith(`${name.split('/').at(-1)}-`);
}
/** A registry source as one comparable text: a tarball's registry base, else the source as written. */
function registryOf(source: Source): string {
  if (source.resolves !== undefined) return 'npm:';
  const tarball = registryTarball(source.text);
  return (tarball ? tarball.base : source.text).trim().replace(/\/+$/, '');
}

function hostOf(url: string): string | undefined {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]+@)?([^/\s:?#]+)/i.exec(url);
  return match?.[1].toLowerCase();
}

/** Where an npm-style `resolved` or Yarn `resolved`/`resolution` value points. */
function npmSource(value: string): Source {
  const text = value.trim();
  if (/^(?:git\+|git:|github:|gitlab:|bitbucket:)/i.test(text) || /\.git(?:#|$)/.test(text)) return { kind: 'git', host: hostOf(text.replace(/^git\+/, '')), text };
  if (/^(?:file:|link:|portal:|\.{0,2}\/)/.test(text)) return { kind: 'path', text };
  if (/^https?:\/\//i.test(text)) {
    // A registry tarball lives under `/-/`; any other URL is a URL dependency.
    return { kind: /\/-\/[^/]+\.tgz(?:[#?].*)?$/.test(text) ? 'registry' : 'url', host: hostOf(text), text };
  }
  return { kind: 'url', text };
}

const DEPENDENCY_LISTS = new Set(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'requires', 'bundleDependencies', 'bundledDependencies']);

// ── npm: package-lock.json, versions 2 and 3 ─────────────────────────────────

/** Fields of a package-lock entry the reader understands; any other changed field is not understood. */
const NPM_FIELDS = new Set([
  'version',
  'resolved',
  'integrity',
  'link',
  'dev',
  'optional',
  'devOptional',
  'peer',
  'inBundle',
  'hasInstallScript',
  'hasShrinkwrap',
  'license',
  'name',
  'deprecated',
  'extraneous',
  'engines',
  'funding',
  'bin',
  'cpu',
  'os',
  'libc',
  'workspaces',
  'peerDependenciesMeta',
  ...DEPENDENCY_LISTS,
]);
/** Objects inside an entry whose keys are not entries. */
const NPM_OBJECTS = new Set(['engines', 'funding', 'bin', 'peerDependenciesMeta', 'workspaces', 'cpu', 'os', 'libc', ...DEPENDENCY_LISTS]);
/** Keys of the lockfile itself, at the top. */
const NPM_TOP = new Set(['name', 'version', 'lockfileVersion', 'requires', 'packages', 'dependencies']);

function readNpm(rows: readonly Row[]): Parsed {
  const parsed: Parsed = { entries: [], looseRisks: [], artifacts: [], direct: new Set(), indirect: new Set() };
  type Frame = { entry: Entry; indent: number; nested?: { key: string; indent: number } };
  let stacks: Record<Side, Frame[]> = { before: [], after: [] };
  for (const row of rows) {
    if (row.first) stacks = { before: [], after: [] };
    const changed = row.type !== ' ';
    const text = row.text;
    if (!text.trim()) {
      if (changed) fail('blank line');
      continue;
    }
    const indent = indentOf(text);
    const pair = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.*?)\s*,?\s*$/.exec(text);
    for (const side of sidesOf(row)) {
      const stack = stacks[side];
      const line = lineOf(row, side);
      // Leave every frame this row is not inside.
      while (stack.length && indent <= stack[stack.length - 1].indent) {
        const top = stack[stack.length - 1];
        if (indent === top.indent && closing(text)) break;
        stack.pop();
      }
      const top = stack.at(-1);
      if (top && indent === top.indent && closing(text)) {
        stack.pop();
        if (changed) top.entry.changed.push(line);
        continue;
      }
      if (top?.nested && indent <= top.nested.indent) {
        if (indent === top.nested.indent && closing(text)) {
          top.nested = undefined;
          if (changed) top.entry.changed.push(line);
          continue;
        }
        top.nested = undefined;
      }
      const inObject = top?.nested && NPM_OBJECTS.has(top.nested.key) && top.nested.key !== 'dependencies';
      // An object of an entry (its dependencies, engines…) is never an entry, even when the entry is out of view; inside
      // a legacy entry's dependencies, objects are nested entries.
      const header = pair && pair[2] === '{' && !inObject && ((!!top && indent > top.indent + 2) || !NPM_OBJECTS.has(pair[1])) && !(indent <= 2 && NPM_TOP.has(pair[1]));
      if (pair && header) {
        const key = pair[1];
        const project = key === '' || (!key.includes('node_modules/') && key.includes('/') && !key.startsWith('@'));
        const name = key.includes('node_modules/') ? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length) : key;
        const entry: Entry = { side, kind: project ? 'project' : 'package', name: project ? key : name, headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] };
        parsed.entries.push(entry);
        stack.push({ entry, indent });
        continue;
      }
      if (!top) {
        // Outside any entry the patch shows: a dependency range, the lockfile's own keys, or a closing bracket.
        if (!changed) continue;
        if (closing(text)) continue;
        if (pair && indent <= 2 && NPM_TOP.has(pair[1])) continue;
        // A range in a dependency list sits below an entry's fields: never at a field's depth.
        if (pair && indent >= 8 && !NPM_FIELDS.has(pair[1]) && /^"[^"]*"$/.test(pair[2])) continue;
        if (/^\s*"[^"]*",?\s*$/.test(text) && indent >= 8) continue;
        fail(`npm: a changed line outside any entry: ${text.trim()}`);
      }
      const entry = top.entry;
      if (changed) entry.changed.push(line);
      if (top.nested) {
        // Inside a list or object of the entry.
        if (DEPENDENCY_LISTS.has(top.nested.key) && pair && changed) entry.dependencyNames.push(pair[1]);
        continue;
      }
      if (indent !== top.indent + 2) {
        if (changed) fail(`npm: a line at an unexpected depth: ${text.trim()}`);
        continue;
      }
      if (!pair) {
        if (changed) fail(`npm: not a field: ${text.trim()}`);
        continue;
      }
      const [, key, raw] = pair;
      if (!NPM_FIELDS.has(key)) {
        if (changed) fail(`npm: an unknown field: ${key}`);
        continue;
      }
      if (raw === '{' || raw === '[') {
        top.nested = { key, indent };
        continue;
      }
      const value = unquote(raw);
      // An entry's own `name` is an alias's real package: a changed one installs another package under this path.
      if (key === 'name' && changed && entry.kind === 'package') parsed.looseRisks.push(aliasRisk(entry.name ?? 'a package', value, side, line));
      if (key === 'version' && entry.kind === 'package') entry.version = value;
      else if (key === 'resolved') entry.source = { value: npmSource(value), line, changed };
      else if (key === 'link' && value === 'true') entry.source = { value: { kind: 'path', text: 'link' }, line, changed };
      else if (key === 'integrity') entry.hash = { value, line, changed };
      else if (key === 'hasInstallScript' && value === 'true') entry.script = { line, changed };
    }
  }
  for (const entry of parsed.entries) if (entry.kind === 'project' && entry.changed.length) for (const name of entry.dependencyNames) parsed.direct.add(name);
  return parsed;
}

// ── pnpm: pnpm-lock.yaml, versions 6 to 9 ────────────────────────────────────

const PNPM_FIELDS = new Set([
  'resolution',
  'engines',
  'cpu',
  'os',
  'libc',
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'transitivePeerDependencies',
  'dev',
  'optional',
  'requiresBuild',
  'hasBin',
  'deprecated',
  'bundledDependencies',
  'name',
  'version',
  'id',
]);
const PNPM_TOP = new Set(['lockfileVersion', 'importers', 'packages', 'snapshots', 'dependencies', 'devDependencies', 'optionalDependencies']);
/** A pnpm package key: `/name@1.0.0`, `name@1.0.0`, `'@scope/name@1.0.0(peer@2.0.0)'`. */
const PNPM_KEY = /^ {2}['"]?\/?((?:@[^@/\s'"]+\/)?[^@/\s'"(]+)@([^(\s'":]+)(?:\([^'"]*\))?['"]?:\s*$/;

/** The parts of pnpm's inline `{integrity: …, tarball: …}`. */
function pnpmResolution(value: string): { integrity?: string; source?: Source } {
  const fields = new Map<string, string>();
  for (const part of value.replace(/^\{|\}$/g, '').split(','))
    if (part.includes(':')) {
      const at = part.indexOf(':');
      fields.set(part.slice(0, at).trim(), unquote(part.slice(at + 1)));
    }
  const integrity = fields.get('integrity');
  if (fields.get('type') === 'git' || fields.has('repo') || fields.has('commit')) return { integrity, source: { kind: 'git', host: hostOf(fields.get('repo') ?? ''), text: value } };
  if (fields.has('directory') || fields.get('type') === 'directory') return { integrity, source: { kind: 'path', text: value } };
  const tarball = fields.get('tarball');
  if (tarball) return { integrity, source: /^(?:file:|\.{0,2}\/)/.test(tarball) ? { kind: 'path', text: tarball } : { kind: 'url', host: hostOf(tarball), text: tarball } };
  return { integrity };
}
/** A version written in a pnpm importer or dependency list that points outside the registry. */
function pnpmVersionSource(value: string): Source | undefined {
  const text = unquote(value);
  if (/^(?:link:|file:|workspace:)/.test(text)) return { kind: 'path', text };
  if (/^(?:git|github:|https?:)/.test(text) || text.includes('://')) return { kind: /git/.test(text) ? 'git' : 'url', host: hostOf(text), text };
  return undefined;
}

function readPnpm(rows: readonly Row[]): Parsed {
  const parsed: Parsed = { entries: [], looseRisks: [], artifacts: [], direct: new Set(), indirect: new Set() };
  type State = { entry?: Entry; section?: string; nested?: string; importerName?: string };
  // Nothing carries across hunks: a section the patch does not show is not known.
  let state: Record<Side, State> = { before: {}, after: {} };
  const versionRisk = (value: string, name: string | undefined, side: Side, line: number) => {
    const source = pnpmVersionSource(value);
    if (source) parsed.looseRisks.push(sourceRisk(source, name ?? 'a dependency', undefined, side, line));
    // An alias: `evil@2.0.0` or `npm:evil@2.0.0` under another name.
    const target = /^(?:npm:)?(@?[^@\s'"(]+)@[^\s]/.exec(unquote(value))?.[1];
    if (!source && target && target !== name) parsed.looseRisks.push(aliasRisk(name ?? 'a dependency', target, side, line));
  };
  for (const row of rows) {
    if (row.first) state = { before: {}, after: {} };
    const changed = row.type !== ' ';
    const text = row.text;
    if (!text.trim()) {
      for (const side of sidesOf(row)) state[side].entry = undefined;
      continue;
    }
    const indent = indentOf(text);
    const pair = /^\s*['"]?([^'":]+?)['"]?:(?:\s+(.*?))?\s*$/.exec(text);
    const value = pair?.[2] ?? '';
    for (const side of sidesOf(row)) {
      const st = state[side];
      const line = lineOf(row, side);
      if (indent === 0) {
        st.entry = undefined;
        st.importerName = undefined;
        st.section = pair?.[1];
        if (!changed) continue;
        // A section's own line, or the lockfile's version.
        if (pair && pair[1] === 'lockfileVersion') continue;
        if (pair && PNPM_TOP.has(pair[1]) && !value) continue;
        fail(`pnpm: a changed top-level line: ${text}`);
      }
      const directSection = st.section === 'dependencies' || st.section === 'devDependencies' || st.section === 'optionalDependencies';
      const key = PNPM_KEY.exec(text);
      if (indent === 2 && key && st.section !== 'importers' && !directSection) {
        const entry: Entry = { side, kind: 'package', name: key[1], version: key[2], headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] };
        parsed.entries.push(entry);
        st.entry = entry;
        st.nested = undefined;
        continue;
      }
      if (indent === 2) {
        st.entry = undefined;
        if (!pair || value) {
          if (changed) fail(`pnpm: ${text.trim()}`);
          continue;
        }
        // A single project's direct dependency (pnpm 6's top-level `dependencies:`), or an importer's path.
        st.importerName = directSection ? pair[1] : undefined;
        if (changed && directSection) parsed.direct.add(pair[1]);
        continue;
      }
      const entry = st.entry;
      if (entry) {
        if (changed) entry.changed.push(line);
        if (indent === 4) {
          if (!pair || !PNPM_FIELDS.has(pair[1])) {
            if (changed) fail(`pnpm: an unknown field: ${text.trim()}`);
            continue;
          }
          st.nested = value ? undefined : pair[1];
          if (pair[1] === 'resolution') {
            const resolution = pnpmResolution(value);
            if (resolution.integrity) entry.hash = { value: resolution.integrity, line, changed };
            if (resolution.source) entry.source = { value: resolution.source, line, changed };
          } else if (pair[1] === 'name' && changed) parsed.looseRisks.push(aliasRisk(entry.name ?? 'a package', unquote(value), side, line));
          else if (pair[1] === 'requiresBuild' && value === 'true') entry.script = { line, changed };
          else if (pair[1] === 'version' && value) entry.version = unquote(value);
          continue;
        }
        // A dependency list's `name: version`, and the lines of engines, cpu and the like.
        if (changed && pair && st.nested && /ependencies$/.test(st.nested)) versionRisk(value, pair[1], side, line);
        continue;
      }
      // No entry the patch shows: an importer's or a project's dependency lines, or a package's dependency list.
      if (!changed) {
        if (pair && !value && indent === 6) st.importerName = pair[1];
        continue;
      }
      if (indent === 4 && pair && directSection && (pair[1] === 'specifier' || pair[1] === 'version')) {
        if (st.importerName) parsed.direct.add(st.importerName);
        versionRisk(value, st.importerName, side, line);
        continue;
      }
      if (indent === 4 && pair && !value && /^(?:dependencies|devDependencies|optionalDependencies)$/.test(pair[1])) continue;
      if (indent === 6 && pair && !value) {
        st.importerName = pair[1];
        parsed.direct.add(pair[1]);
        continue;
      }
      if (indent === 6 && pair && value && !/^[{[]/.test(value)) {
        versionRisk(value, pair[1], side, line);
        continue;
      }
      if (indent === 6 && /^\s*- [^\s:]+$/.test(text)) continue;
      if (indent === 8 && pair && (pair[1] === 'specifier' || pair[1] === 'version')) {
        if (st.importerName) parsed.direct.add(st.importerName);
        versionRisk(value, st.importerName, side, line);
        continue;
      }
      fail(`pnpm: a changed line outside any entry: ${text.trim()}`);
    }
  }
  return parsed;
}

// ── Yarn: yarn.lock, classic and 2+ ──────────────────────────────────────────

const YARN_FIELDS = new Set(['version', 'resolved', 'integrity', 'dependencies', 'optionalDependencies', 'uid']);
const BERRY_FIELDS = new Set(['version', 'resolution', 'dependencies', 'peerDependencies', 'dependenciesMeta', 'peerDependenciesMeta', 'bin', 'checksum', 'languageName', 'linkType', 'conditions', 'cacheKey']);

/** A Yarn entry header's first spec's package name: `"@babel/core@^7.0.0", …:` gives `@babel/core`. */
function yarnName(header: string): string | undefined {
  const first = unquote(header.replace(/:\s*$/, '').split(',')[0]);
  const at = first.indexOf('@', 1);
  return at > 0 ? first.slice(0, at) : undefined;
}

/** A dependency's spec in a Yarn list that points outside the registry: a Git, URL, path or patch dependency. */
function yarnSpecRisk(parsed: Parsed, name: string, spec: string, side: Side, line: number) {
  const alias = /^npm:(@?[^@\s]+)@/.exec(spec)?.[1];
  if (alias && alias !== name) {
    parsed.looseRisks.push(aliasRisk(name, alias, side, line));
    return;
  }
  if (/^(?:npm:)?[\^~<>=*\dxX|\s.-]/.test(spec) || /^npm:/.test(spec) || /^workspace:/.test(spec) || /^[a-z]+$/i.test(spec)) return;
  const source = /^patch:/.test(spec) ? { kind: 'path' as const, text: spec } : npmSource(spec);
  if (source.kind !== 'registry') parsed.looseRisks.push(sourceRisk(source, name, undefined, side, line));
}

function readYarn(rows: readonly Row[]): Parsed {
  const berry = rows.some((row) => /^ {2}(?:version|resolution|checksum|languageName|linkType):/.test(row.text) || /^__metadata:/.test(row.text));
  const classic = rows.some((row) => /^ {2}(?:version|resolved|integrity) "?/.test(row.text) && !/^ {2}version:/.test(row.text));
  if (berry && classic) fail('yarn: both formats');
  const parsed: Parsed = { entries: [], looseRisks: [], artifacts: [], direct: new Set(), indirect: new Set() };
  let state: Record<Side, { entry?: Entry; nested?: string }> = { before: {}, after: {} };
  for (const row of rows) {
    if (row.first) state = { before: {}, after: {} };
    const changed = row.type !== ' ';
    const text = row.text;
    if (!text.trim()) {
      for (const side of sidesOf(row)) state[side] = {};
      continue;
    }
    if (/^#/.test(text)) continue;
    const indent = indentOf(text);
    for (const side of sidesOf(row)) {
      const st = state[side];
      const line = lineOf(row, side);
      if (indent === 0) {
        if (!text.endsWith(':')) {
          if (changed) fail(`yarn: ${text}`);
          continue;
        }
        if (text === '__metadata:') {
          const entry: Entry = { side, kind: 'project', name: '__metadata', headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] };
          parsed.entries.push(entry);
          st.entry = entry;
          continue;
        }
        const name = yarnName(text);
        if (!name && changed) fail(`yarn: a header without a name: ${text}`);
        const workspace = /@workspace:/.test(text);
        const entry: Entry = { side, kind: workspace ? 'project' : 'package', name, headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] };
        parsed.entries.push(entry);
        st.entry = entry;
        st.nested = undefined;
        continue;
      }
      const entry = st.entry;
      if (!entry) {
        // A dependency range of an entry the patch does not show.
        const dep = indent >= 4 ? /^\s+("[^"]+"|[^\s:"]+):? +("?[^\s"]+"?)\s*$/.exec(text) : null;
        if (changed && !dep) fail(`yarn: a changed line outside any entry: ${text.trim()}`);
        if (changed && dep) yarnSpecRisk(parsed, unquote(dep[1]), unquote(dep[2]), side, line);
        continue;
      }
      if (changed) entry.changed.push(line);
      if (indent === 2) {
        const field = berry ? /^ {2}(\w+):\s*(.*)$/.exec(text) : /^ {2}(\w+)(?::\s*$| +(.*))$/.exec(text);
        if (!field || !(berry ? BERRY_FIELDS : YARN_FIELDS).has(field[1])) {
          if (changed) fail(`yarn: an unknown field: ${text.trim()}`);
          continue;
        }
        const [, key, raw = ''] = field;
        const value = unquote(raw);
        st.nested = value ? undefined : key;
        if (key === 'version' && entry.kind === 'package') entry.version = value;
        else if (key === 'resolved') entry.source = { value: npmSource(value), line, changed };
        else if (key === 'resolution') {
          const at = value.indexOf('@', 1);
          const spec = at > 0 ? value.slice(at + 1) : value;
          const source: Source = /^npm:/.test(spec)
            ? { kind: 'registry', text: spec, resolves: at > 0 ? value.slice(0, at) : undefined }
            : /^workspace:/.test(spec)
              ? { kind: 'registry', text: spec }
              : /^patch:/.test(spec)
                ? { kind: 'path', text: spec }
                : npmSource(spec);
          entry.source = { value: source, line, changed };
        } else if (key === 'integrity' || key === 'checksum') entry.hash = { value, line, changed };
        continue;
      }
      if (st.nested && /ependencies$/.test(st.nested)) {
        const dep = /^\s+("[^"]+"|[^\s:"]+):? +(.*)$/.exec(text);
        if (dep && changed) {
          entry.dependencyNames.push(unquote(dep[1]));
          yarnSpecRisk(parsed, unquote(dep[1]), unquote(dep[2]), side, line);
        }
        continue;
      }
      if (changed && !st.nested) fail(`yarn: a line at an unexpected depth: ${text.trim()}`);
    }
  }
  for (const entry of parsed.entries) if (entry.kind === 'project' && entry.changed.length) for (const name of entry.dependencyNames) parsed.direct.add(name);
  return parsed;
}

// ── TOML lockfiles: Cargo.lock, uv.lock, poetry.lock ─────────────────────────

/** A table header in a TOML lockfile. */
const TABLE = /^\[\[?([^\]]+)\]\]?\s*$/;

function cargoSource(value: string): Source {
  if (/^registry\+|^sparse\+/.test(value)) return { kind: 'registry', host: hostOf(value.replace(/^(?:registry|sparse)\+/, '')), text: value };
  if (/^git\+/.test(value)) return { kind: 'git', host: hostOf(value.slice(4)), text: value };
  if (/^path\+/.test(value)) return { kind: 'path', text: value };
  return { kind: 'url', host: hostOf(value), text: value };
}
/** uv's inline `source = { registry = "…" }`. */
function uvSource(value: string): Source | undefined {
  const match = /\{\s*(\w+)\s*=\s*"([^"]*)"/.exec(value);
  if (!match) return undefined;
  const [, kind, where] = match;
  if (kind === 'registry') return { kind: 'registry', host: hostOf(where), text: where };
  if (kind === 'git') return { kind: 'git', host: hostOf(where), text: where };
  if (kind === 'url') return { kind: 'url', host: hostOf(where), text: where };
  if (kind === 'editable' || kind === 'virtual') return { kind: 'path', text: `${kind} ${where}` };
  return { kind: 'path', text: where };
}
/** An artifact line of uv or Poetry: `{ url = "…", hash = "sha256:…" }` or `{file = "…", hash = "…"}`. */
function artifactOf(text: string): { key: string; hash: string; host?: string } | undefined {
  const hash = /\bhash\s*=\s*"([^"]+)"/.exec(text)?.[1];
  const url = /\burl\s*=\s*"([^"]+)"/.exec(text)?.[1];
  const file = /\bfile\s*=\s*"([^"]+)"/.exec(text)?.[1];
  if (!hash || !(url || file)) return undefined;
  const key = url ?? file;
  if (!key) return undefined;
  return { key, hash, host: url ? hostOf(url) : undefined };
}

const CARGO_FIELDS = new Set(['name', 'version', 'source', 'checksum', 'dependencies', 'replace']);
const UV_FIELDS = new Set(['name', 'version', 'source', 'dependencies', 'optional-dependencies', 'dev-dependencies', 'sdist', 'wheels', 'resolution-markers', 'marker', 'metadata']);
const POETRY_FIELDS = new Set(['name', 'version', 'description', 'optional', 'python-versions', 'files', 'groups', 'markers', 'develop', 'category', 'extras']);
/** The lockfile's own keys, outside any package. */
const TOML_TOP = new Set(['version', 'revision', 'requires-python', 'resolution-markers', 'supported-markers', 'lock-version', 'python-versions', 'content-hash']);

function readToml(rows: readonly Row[], format: 'cargo' | 'uv' | 'poetry'): Parsed {
  const parsed: Parsed = { entries: [], looseRisks: [], artifacts: [], direct: new Set(), indirect: new Set() };
  const fields = format === 'cargo' ? CARGO_FIELDS : format === 'uv' ? UV_FIELDS : POETRY_FIELDS;
  const tables = format === 'cargo' ? [] : format === 'uv' ? ['options', 'manifest'] : ['metadata', 'metadata.files'];
  let state: Record<Side, { entry?: Entry; table?: string; list?: string }> = { before: {}, after: {} };
  for (const row of rows) {
    if (row.first) state = { before: {}, after: {} };
    const changed = row.type !== ' ';
    const text = row.text;
    for (const side of sidesOf(row)) {
      const st = state[side];
      const line = lineOf(row, side);
      if (!text.trim()) {
        st.list = undefined;
        continue;
      }
      if (/^\s*#/.test(text)) continue;
      const artifact = format !== 'cargo' ? artifactOf(text) : undefined;
      if (artifact) {
        // An artifact belongs to its package: a changed one outside any package the patch shows is not understood.
        if (changed && !st.entry) fail(`${format}: a changed file outside any package: ${text.trim()}`);
        parsed.artifacts.push({ side, ...artifact, line, changed, entry: st.entry });
        if (st.entry && changed) st.entry.changed.push(line);
        continue;
      }
      const table = TABLE.exec(text);
      if (table) {
        st.list = undefined;
        const name = table[1].trim();
        st.table = name;
        if (name === 'package') {
          const entry: Entry = { side, kind: 'package', headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] };
          parsed.entries.push(entry);
          st.entry = entry;
          continue;
        }
        // A package's own subtables: its dependencies, extras, metadata, and Poetry's source.
        if (/^package\./.test(name) && st.entry) {
          if (changed) st.entry.changed.push(line);
          continue;
        }
        st.entry = undefined;
        if (changed && !tables.includes(name)) fail(`${format}: a changed table: ${name}`);
        continue;
      }
      const pair = /^\s*([\w.-]+|"[^"]+")\s*=\s*(.*?)\s*$/.exec(text);
      // `name` is the first key of every package: with the table header out of view, it starts the entry.
      if (!st.entry && !st.table && /^name\s*=\s*"[^"]+"\s*$/.test(text)) {
        const entry: Entry = { side, kind: 'package', headerChanged: changed, changed: [], line, dependencyNames: [] };
        parsed.entries.push(entry);
        st.entry = entry;
        st.table = 'package';
      }
      const entry = st.entry;
      if (!entry) {
        if (!changed) continue;
        // The lockfile's own keys, and lines of its metadata and manifest tables.
        // The format's own version is a number; a package's version is a string, and needs its entry.
        if (pair && TOML_TOP.has(pair[1]) && !st.table && (pair[1] !== 'version' || /^\d+$/.test(pair[2]))) continue;
        if (st.table && tables.includes(st.table)) continue;
        // A dependency list's item: `"serde",`, `{ name = "idna" },`, or its closing bracket.
        if (/^\s+(?:"[^"]+"|\{[^}]*\}),?\s*$/.test(text) || closing(text)) continue;
        fail(`${format}: a changed line outside any package: ${text.trim()}`);
      }
      const current = entry;
      if (changed) current.changed.push(line);
      if (st.list) {
        if (closing(text)) st.list = undefined;
        else if (changed && /ependencies|requires-dist|^dev$/.test(st.list)) {
          const name = /"([^"\s]+)/.exec(text)?.[1] ?? /name\s*=\s*"([^"]+)"/.exec(text)?.[1];
          if (name) current.dependencyNames.push(name);
        }
        continue;
      }
      if (st.table && st.table !== 'package') {
        // Inside a subtable of the package.
        if (st.table === 'package.source' && pair) {
          const value = unquote(pair[2]);
          if (pair[1] === 'type') current.source = { value: { kind: value === 'git' ? 'git' : value === 'url' ? 'url' : value === 'legacy' ? 'registry' : 'path', text: value }, line, changed };
          else if (pair[1] === 'url' && current.source) current.source = { value: { ...current.source.value, host: hostOf(value), text: value }, line, changed: changed || current.source.changed };
        } else if (changed && pair && /dependencies|requires-dist|requires-dev/.test(st.table)) current.dependencyNames.push(unquote(pair[1]));
        if (pair && /^\[/.test(pair[2]) && !/\]\s*,?$/.test(pair[2])) st.list = pair[1];
        continue;
      }
      if (!pair || !fields.has(pair[1])) {
        if (changed) fail(`${format}: an unknown field: ${text.trim()}`);
        continue;
      }
      const [, key, raw] = pair;
      const value = unquote(raw);
      if (/^\[/.test(raw) && !/\]\s*,?$/.test(raw)) st.list = key;
      if (key === 'name') current.name = value;
      else if (key === 'version') current.version = value;
      else if (key === 'checksum') current.hash = { value, line, changed };
      else if (key === 'source') {
        const source = format === 'cargo' ? cargoSource(value) : uvSource(raw);
        if (source) current.source = { value: source, line, changed };
        if (source && format === 'uv' && /^(?:editable|virtual) \.$/.test(source.text)) current.kind = 'project';
      }
    }
  }
  for (const entry of parsed.entries) if (entry.kind === 'project' && entry.changed.length) for (const name of entry.dependencyNames) parsed.direct.add(name);
  return parsed;
}

// ── Go: go.sum and go.mod ────────────────────────────────────────────────────

const GO_SUM = /^(\S+) (v[^\s/]+)(\/go\.mod)? (h1:\S+)$/;

function readGoSum(rows: readonly Row[]): Parsed {
  const parsed: Parsed = { entries: [], looseRisks: [], artifacts: [], direct: new Set(), indirect: new Set() };
  for (const row of rows) {
    const changed = row.type !== ' ';
    if (!row.text.trim()) {
      if (changed) fail('go.sum: blank line');
      continue;
    }
    const match = GO_SUM.exec(row.text);
    if (!match) {
      if (changed) fail(`go.sum: ${row.text}`);
      continue;
    }
    const [, module, version, mod, hash] = match;
    for (const side of sidesOf(row)) {
      const line = lineOf(row, side);
      // Each line is its own entry; its hash is the module's own, or its go.mod's.
      parsed.entries.push({ side, kind: 'package', name: module, version, headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] });
      parsed.artifacts.push({ side, key: `${module}@${version}${mod ?? ''}`, hash, line, changed });
    }
  }
  return parsed;
}

function readGoMod(rows: readonly Row[]): Parsed {
  const parsed: Parsed = { entries: [], looseRisks: [], artifacts: [], direct: new Set(), indirect: new Set() };
  const block: Record<Side, string | undefined> = { before: undefined, after: undefined };
  for (const row of rows) {
    // A block the hunk does not open is not known.
    if (row.first) block.before = block.after = undefined;
    const changed = row.type !== ' ';
    const text = row.text.replace(/\s+$/, '');
    for (const side of sidesOf(row)) {
      const line = lineOf(row, side);
      if (!text.trim() || /^\s*\/\//.test(text)) continue;
      const open = /^(require|replace|exclude|retract|godebug|tool|ignore)\s*\($/.exec(text);
      if (open) {
        block[side] = open[1];
        continue;
      }
      if (text === ')') {
        block[side] = undefined;
        continue;
      }
      const single = /^(require|replace|exclude|retract|godebug|tool|ignore)\s+(.*)$/.exec(text);
      const body = (single ? single[2] : text).trim();
      // Any changed `=>` is a replacement, whatever block it is in; an indented line in a block out of view is not known.
      const kind = changed && body.includes('=>') ? 'replace' : single ? single[1] : /^\s/.test(text) ? block[side] : undefined;
      if (!kind && /^\s/.test(text)) {
        if (changed) fail(`go.mod: a line in a block the patch does not open: ${text.trim()}`);
        continue;
      }
      if (!kind) {
        if (/^(?:module|go|toolchain)\s/.test(text)) continue;
        if (changed) fail(`go.mod: ${text}`);
        continue;
      }
      if (!changed && kind !== 'require') continue;
      if (kind === 'replace') {
        const target = /=>\s*(\S+)(?:\s+(\S+))?/.exec(body);
        if (!target) fail(`go.mod: ${text}`);
        const name = body.split(/\s+/)[0];
        const path = /^(?:\.{1,2}\/|\/)/.test(target[1]);
        parsed.looseRisks.push({
          kind: path ? 'path' : 'source',
          name,
          label: path ? `Replaced with a local path: ${name} => ${target[1]}` : `Replaced with another module: ${name} => ${target[1]}${target[2] ? ` ${target[2]}` : ''}`,
          side,
          line,
        });
        continue;
      }
      if (kind !== 'require') continue;
      const req = /^(\S+)\s+(v\S+)(\s*\/\/\s*indirect\b)?/.exec(body);
      if (!req) {
        if (changed) fail(`go.mod: ${text}`);
        continue;
      }
      parsed.entries.push({ side, kind: 'package', name: req[1], version: req[2], headerChanged: changed, changed: changed ? [line] : [], line, dependencyNames: [] });
      if (req[3]) parsed.indirect.add(req[1]);
      else if (changed) parsed.direct.add(req[1]);
    }
  }
  return parsed;
}

// ── The summary ──────────────────────────────────────────────────────────────

function aliasRisk(name: string, target: string, side: Side, line: number): DependencyRisk {
  return { kind: 'alias', name, label: `Alias: ${name} installs ${target}`, side, line };
}
function sourceRisk(source: Source, name: string, version: string | undefined, side: Side, line: number): DependencyRisk {
  const what = version ? `${name} ${version}` : name;
  switch (source.kind) {
    case 'git':
      return { kind: 'git', name, version, label: `Git dependency: ${what}`, side, line };
    case 'path':
      return { kind: 'path', name, version, label: `Local or patched dependency: ${what}`, side, line };
    case 'url':
      return { kind: 'url', name, version, label: `URL dependency: ${what}${source.host ? ` from ${source.host}` : ''}`, side, line };
    default:
      return { kind: 'source', name, version, label: `New source: ${what} from ${source.host ?? source.text}`, side, line };
  }
}

/** Versions in the order first seen. */
const versionsOf = (entries: readonly Entry[]) => [...new Set(entries.map((entry) => entry.version).filter((v): v is string => !!v))];

function summarize(format: DependencyFormat, parsed: Parsed): DependencySummary {
  const risks: DependencyRisk[] = [...parsed.looseRisks];
  const riskLines = new Set<string>();
  const changedEntries = parsed.entries.filter((entry) => entry.kind === 'package' && entry.changed.length);
  for (const entry of changedEntries) {
    if (!entry.name) fail('a changed entry whose name the patch does not show');
    if (!entry.version) fail(`${entry.name}: a changed entry whose version the patch does not show`);
  }
  const names = [...new Set(changedEntries.flatMap((entry) => (entry.name ? [entry.name] : [])))].sort((a, b) => a.localeCompare(b));
  const updated: DependencyChange[] = [],
    added: DependencyChange[] = [],
    removed: DependencyChange[] = [];
  const direct = (name: string) => (parsed.direct.has(name) ? true : parsed.indirect.has(name) || parsed.direct.size ? false : undefined);
  const mark = (entry: Entry, line?: number) => {
    if (line !== undefined) riskLines.add(lineKey(entry.side, line));
    else for (const changed of entry.changed) riskLines.add(lineKey(entry.side, changed));
  };
  for (const name of names) {
    const before = parsed.entries.filter((entry) => entry.side === 'before' && entry.kind === 'package' && entry.name === name);
    const after = parsed.entries.filter((entry) => entry.side === 'after' && entry.kind === 'package' && entry.name === name);
    const oldVersions = versionsOf(before),
      newVersions = versionsOf(after);
    if (!before.length) {
      for (const entry of after.filter((e) => e.changed.length)) {
        const source = entry.source?.value;
        const host = source?.host;
        const from = source?.kind === 'registry' && !DEFAULT_REGISTRIES.has(registryOf(source)) ? ` from ${host ?? source.text}` : '';
        risks.push({ kind: 'new-package', name, version: entry.version, label: `New package: ${name} ${entry.version}${from}`, side: 'after', line: entry.line });
        mark(entry);
      }
      added.push({ name, to: newVersions.join(', '), direct: direct(name) });
    } else if (!after.length) removed.push({ name, from: oldVersions.join(', '), direct: direct(name) });
    else {
      const from = oldVersions.filter((v) => !newVersions.includes(v)),
        to = newVersions.filter((v) => !oldVersions.includes(v));
      if (from.length || to.length) updated.push({ name, from: (from.length ? from : oldVersions).join(', '), to: (to.length ? to : newVersions).join(', '), direct: direct(name) });
    }
    // The same version with another hash.
    for (const entry of after) {
      if (!entry.hash || !entry.version) continue;
      const old = before.find((e) => e.version === entry.version && e.hash);
      const oldHash = old?.hash;
      if (old && oldHash && oldHash.value !== entry.hash.value && (entry.hash.changed || oldHash.changed)) {
        risks.push({ kind: 'integrity', name, version: entry.version, label: `Hash changed for the same version: ${name} ${entry.version}`, side: 'after', line: entry.hash.line });
        mark(entry, entry.hash.line);
        mark(old, oldHash.line);
      }
    }
    // Where it comes from: Git, a URL or a path always shows; a registry when its whole source changed, or, with the
    // old one out of view, when it is not the ecosystem's default. A tarball or resolution naming another package is
    // an alias.
    const oldRegistries = new Set(before.flatMap((e) => (e.source?.value.kind === 'registry' ? [registryOf(e.source.value)] : [])));
    for (const entry of after) {
      const source = entry.source;
      if (!source || !(source.changed || entry.headerChanged)) continue;
      if (source.value.kind !== 'registry') {
        risks.push(sourceRisk(source.value, name, entry.version, 'after', source.line));
        mark(entry, source.line);
        continue;
      }
      if (aliased(source.value, entry.name)) {
        risks.push(aliasRisk(name, namedPackage(source.value) ?? source.value.text, 'after', source.line));
        mark(entry, source.line);
      }
      const registry = registryOf(source.value);
      if (before.length && (oldRegistries.size ? !oldRegistries.has(registry) : !DEFAULT_REGISTRIES.has(registry))) {
        risks.push({ kind: 'source', name, version: entry.version, label: `Registry changed: ${name} from ${source.value.host ?? registry}`, side: 'after', line: source.line });
        mark(entry, source.line);
      }
    }
    // A source that appears or disappears: Cargo writes none for a path crate, so a registry crate turned into a path
    // one only loses its `source` line.
    if (before.length && after.length) {
      const lost = before.find((e) => e.source?.changed) && !after.some((e) => e.source);
      const gained = after.find((e) => e.source?.changed) && !before.some((e) => e.source);
      if (lost || gained) {
        const entry = after.find((e) => e.changed.length) ?? after[0];
        risks.push({ kind: 'path', name, version: entry.version, label: lost ? `Source removed (a local path?): ${name}` : `Source added: ${name}`, side: 'after', line: entry.line });
        for (const e of [...before, ...after]) if (e.changed.length) mark(e);
      }
    }
    // An install script it did not have.
    for (const entry of after)
      if (entry.script && (entry.script.changed || entry.headerChanged) && !before.some((e) => e.script)) {
        risks.push({ kind: 'install-script', name, version: entry.version, label: `Install script: ${name} ${entry.version ?? ''}`.trim(), side: 'after', line: entry.script.line });
        mark(entry, entry.script.line);
      }
  }
  // Artifacts (uv, Poetry, go.sum): the same file or module version with another hash, or from a new host.
  const oldArtifacts = new Map(parsed.artifacts.filter((a) => a.side === 'before').map((a) => [a.key, a]));
  const oldArtifactHosts = new Set(parsed.artifacts.filter((a) => a.side === 'before' && a.host).flatMap((a) => (a.host ? [a.host] : [])));
  for (const artifact of parsed.artifacts) {
    if (artifact.side !== 'after') continue;
    const old = oldArtifacts.get(artifact.key);
    const file = artifact.key.split('/').at(-1) ?? artifact.key;
    let flagged = false;
    if (old && old.hash !== artifact.hash && (old.changed || artifact.changed)) {
      risks.push({ kind: 'integrity', name: file, label: `Hash changed for the same file: ${file}`, side: 'after', line: artifact.line });
      riskLines.add(lineKey('after', artifact.line));
      riskLines.add(lineKey('before', old.line));
      flagged = true;
    }
    // uv and Poetry files belong to a package entry; go.sum's lines are their own modules.
    if (artifact.changed && (format === 'uv' || format === 'poetry')) {
      const entry = artifact.entry;
      if (!entry?.name || !entry.version) fail(`a changed file whose package the patch does not name: ${file}`);
      // The file must be its package's, at its version (PEP 503 names: case, and runs of - _ . are the same).
      const prefix = pep503(`${entry.name}-${entry.version}`);
      const normal = pep503(file);
      if (normal !== prefix && !normal.startsWith(`${prefix}-`)) {
        risks.push({ kind: 'alias', name: entry.name, version: entry.version, label: `Another package's file: ${entry.name} ${entry.version} uses ${file}`, side: 'after', line: artifact.line });
        riskLines.add(lineKey('after', artifact.line));
        flagged = true;
      }
      // A file that changed while its package's version did not.
      const sameVersion = parsed.entries.some((e) => e.side === 'before' && e.kind === 'package' && e.name === entry.name && e.version === entry.version);
      if (sameVersion && !flagged) {
        risks.push({ kind: 'integrity', name: entry.name, version: entry.version, label: `A file changed for the same version: ${entry.name} ${entry.version}`, side: 'after', line: artifact.line });
        riskLines.add(lineKey('after', artifact.line));
      }
    }
    if (artifact.changed && artifact.host && !ARTIFACT_HOSTS.has(artifact.host) && !oldArtifactHosts.has(artifact.host)) {
      const name = artifact.key.split('/').at(-1) ?? artifact.key;
      risks.push({ kind: 'source', name, label: `New source: ${name} from ${artifact.host}`, side: 'after', line: artifact.line });
      riskLines.add(lineKey('after', artifact.line));
    }
  }
  for (const risk of parsed.looseRisks) riskLines.add(lineKey(risk.side, risk.line));
  const seen = new Set<string>();
  const unique = risks.filter((risk) => {
    const key = `${risk.kind}\u0000${risk.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { format, updated, added, removed, risks: unique, riskLines, line: summaryLine(updated, added, removed), folds: format !== 'go-mod' };
}

/** "react 18.2.0 → 18.3.1 · 3 transitive updated · 1 added · 1 removed"; the project's own dependencies first. */
export function summaryLine(updated: readonly DependencyChange[], added: readonly DependencyChange[], removed: readonly DependencyChange[]): string {
  const lead = [...updated.filter((change) => change.direct), ...updated.filter((change) => !change.direct)];
  const parts = lead.slice(0, 3).map((change) => `${change.name} ${change.from} → ${change.to}`);
  const rest = updated.length - parts.length;
  if (rest > 0) parts.push(`${rest.toLocaleString('en-US')} more updated`);
  if (added.length) parts.push(added.length === 1 && !parts.length ? `${added[0].name} ${added[0].to} added` : `${added.length.toLocaleString('en-US')} added`);
  if (removed.length) parts.push(removed.length === 1 && !parts.length ? `${removed[0].name} ${removed[0].from} removed` : `${removed.length.toLocaleString('en-US')} removed`);
  return parts.join(' · ') || 'No package versions changed';
}

/** Patches larger than this are not read: they are never understood. */
const MAX_PATCH = 4_000_000;

/**
 * A dependency file's summary from its patch, or undefined when the file is not one the reader knows, has no patch, or
 * holds a changed line it does not understand.
 */
export function dependencySummary(path: string, patch: string | undefined): DependencySummary | undefined {
  const reading = readDependencies(path, patch);
  return 'summary' in reading ? reading.summary : undefined;
}

/** The summary, or why there is none: for diagnostics and the metric's verbose output. */
export function readDependencies(path: string, patch: string | undefined): { summary: DependencySummary } | { why: string } {
  const format = dependencyFormat(path);
  if (!format) return { why: 'not a dependency file Gnosis reads' };
  if (!patch) return { why: 'no patch' };
  if (patch.length > MAX_PATCH) return { why: 'the patch is too large' };
  const rows = patchRows(patch);
  if (!rows?.some((row) => row.type !== ' ')) return { why: 'the patch does not parse' };
  // Safety: a hidden character in a changed line is never folded, nor summed up.
  if (rows.some((row) => row.type !== ' ' && hasHiddenCharacters(row.text))) return { why: 'a hidden character' };
  try {
    const parsed =
      format === 'npm'
        ? readNpm(rows)
        : format === 'pnpm'
          ? readPnpm(rows)
          : format === 'yarn'
            ? readYarn(rows)
            : format === 'go-sum'
              ? readGoSum(rows)
              : format === 'go-mod'
                ? readGoMod(rows)
                : readToml(rows, format);
    return { summary: summarize(format, parsed) };
  } catch (error) {
    if (error instanceof NotUnderstood) return { why: error.message };
    throw error;
  }
}

/** Why a change block of a lockfile stays code: it holds a line a risk names. */
export const DEPENDENCY_RISK_REASON = 'dependency-risk';

/**
 * A lockfile's change blocks for the noise switches, from its patch: each block is `dependency` (folded under the
 * summary by the `dependencies` switch), or code when it holds a line a risk names. Undefined when the lockfile is not
 * understood, or is a manifest: then nothing about it folds.
 */
export function dependencyBlocks(path: string, patch: string | undefined, summary = dependencySummary(path, patch)): NoiseBlock[] | undefined {
  if (!summary?.folds || !patch) return undefined;
  const hunks: { oldStart: number; newStart: number; rows: { type: ' ' | '+' | '-'; text: string }[] }[] = [];
  for (const line of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      hunks.push({ oldStart: Number(header[1]) + (header[2] === '0' ? 1 : 0), newStart: Number(header[3]) + (header[4] === '0' ? 1 : 0), rows: [] });
      continue;
    }
    const sign = line[0];
    if (!hunks.length || line.startsWith('\\')) continue;
    if (sign === '+' || sign === '-' || sign === ' ') hunks[hunks.length - 1].rows.push({ type: sign, text: line.slice(1) });
    else if (line === '') hunks[hunks.length - 1].rows.push({ type: ' ', text: '' });
  }
  const blocks = changeBlocks(hunks).map((block): NoiseBlock => {
    let risky = false;
    for (let i = 0; i < block.oldCount && !risky; i++) risky = summary.riskLines.has(`b${block.oldStart + i}`);
    for (let i = 0; i < block.newCount && !risky; i++) risky = summary.riskLines.has(`a${block.newStart + i}`);
    return risky ? { ...block, kind: 'code', reason: DEPENDENCY_RISK_REASON, kept: 'dependency' } : { ...block, kind: 'dependency', switches: ['dependencies'] };
  });
  // A lockfile in a security-sensitive place (a CI action, auth code) keeps its summary, and folds nothing.
  const changed = hunks.flatMap((hunk) => hunk.rows.filter((row) => row.type !== ' ').map((row) => row.text));
  return sensitiveChange(path, changed) ? keptOpen(blocks, SENSITIVE_REASON) : blocks;
}

/**
 * Lockfiles and generated files' set-aside (lib/noise-safety.ts `setAsideOf`), with the summary's risks too: a lockfile
 * whose summary names a risk stays open, whatever the patch rules found.
 */
export function setAsideWithDependencies(
  path: string,
  generated: { value: boolean; reason: string } | undefined,
  patch: string | undefined,
  summary: DependencySummary | undefined = dependencyFormat(path) ? dependencySummary(path, patch) : undefined
): { reason?: string; keptOpen?: string[] } {
  const aside = setAsideOf(path, generated, patch);
  if (!generated?.value || !summary?.risks.length) return aside;
  const kept = [...new Set([...(aside.keptOpen ?? []), ...summary.risks.slice(0, 3).map((risk) => risk.label), ...(summary.risks.length > 3 ? [`${summary.risks.length - 3} more`] : [])])];
  return { keptOpen: kept };
}
