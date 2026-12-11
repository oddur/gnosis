/**
 * The grounding check (docs/research-design Q4, build step A): code, not a model, checks explanation prose against the
 * exact source material its writer was given. Every backticked identifier, path or symbol, and every backticked number
 * or string literal, must appear in that material; anything else is an ungrounded item, reported with its sentence.
 * Pure: no model calls, no I/O.
 *
 * The material is code only. Prose the writer was also given (the planner's story and brief, the topic block, diagram
 * plans) never grounds a name. Text the PR author wrote (the description, commit messages) grounds a name only in a
 * sentence that credits it to the author ("According to the description, …"): an author claim is never a fact.
 *
 * The `<schema_diff>` block (lib/schema-diff.ts `schemaReportText`) is code material too: code derives it from the
 * migrations' SQL, and it is not a prose tag, so its table and column names ground.
 *
 * Step B adds research findings as another source (`findings`: each finding's cited lines, with their path); they are
 * code material like the diff, but only for a sentence that references the finding (`[F3]`). Every reference must name
 * a checked finding of the right kind: never an open question, and an author claim only in a sentence that credits the
 * author (lib/research-findings.ts).
 *
 * Known facts (lib/known-facts.ts) add two more checks, both code-owned: a `{{fact_name}}` placeholder left in prose is
 * an item (code could not fill it, so its sentence goes), and with `facts` given, a count about the diff that disagrees
 * with what code counted ("changes 12 files" when it changes 5) is an item too.
 */

import { STANDARD_LIBRARY_NAMES } from './grounding-stdlib';

export type GroundingKind = 'identifier' | 'path' | 'literal' | 'finding' | 'count' | 'placeholder';
export type FindingRefKind = 'fact' | 'author-claim' | 'open-question';

export interface UngroundedItem {
  /** The name or value as the prose writes it, without backticks. */
  text: string;
  kind: GroundingKind;
  /** The sentence, list item, heading or table row it sits in, as written. */
  sentence: string;
  /** Why it fails, when not simply absent from the sources: finding references and names only findings show. */
  reason?: string;
}

/** A piece of code with the file it comes from, when known. */
interface MaterialChunk {
  path?: string;
  text: string;
}

export interface GroundingMaterial {
  chunks: MaterialChunk[];
  /** Every identifier token in the code. */
  identifiers: Set<string>;
  /** Lower-case words and identifier parts (camelCase, snake_case and kebab-case split), for plain words. */
  words: Set<string>;
  /** Numeric values in the code, normalized ("30000", "0.5"), with simple products such as `30 * 1000`. */
  numbers: Set<string>;
  /** File paths named by the material. */
  paths: string[];
  /** The code with whitespace collapsed, for literal substring checks. */
  flat: string;
  /** Text the PR author wrote: grounds a name only in a sentence that credits the author. */
  author: { identifiers: Set<string>; words: Set<string>; flat: string };
  /** Checked research findings by id: the ids prose may reference, and their kinds. */
  findings: Map<string, FindingRefKind>;
  /** The sources, for the material of a sentence that references some findings (`sentenceMaterial`). */
  sources: GroundingSources;
  /** Material per set of referenced findings, built once. */
  cache: Map<string, GroundingMaterial>;
}

/** A research finding as grounding material: its id and kind, and one citation's lines (empty for none). */
export interface FindingMaterial {
  id?: string;
  kind?: FindingRefKind;
  path?: string;
  text: string;
}

export interface GroundingSources {
  /** Diff hunks: raw text, or hunks with their file. */
  diff?: readonly (string | { filePath: string; content: string; expandedContent?: string })[];
  /** Context text as the writer got it (lib/context-builder.ts): prose blocks are dropped, author text set apart. */
  context?: readonly (string | null | undefined)[];
  /** Step B: research findings' cited lines. An entry with an id grounds names only where prose references it. */
  findings?: readonly FindingMaterial[];
  /** Author text given directly (a PR description). */
  author?: readonly (string | null | undefined)[];
  /** Facts code knows about the diff (lib/known-facts.ts `factSource`): placeholders are filled, counts are checked. */
  facts?: FactSource;
}

/** What the grounding pass needs from the known facts: filling placeholders, and checking one sentence's counts. */
export interface FactSource {
  /** The text with every placeholder code knows filled; unknown ones are left as written. */
  fill(text: string): { text: string; filled: number };
  /** The count claims in one sentence that disagree with the facts, each with the right value as its reason. */
  check(sentence: string): { text: string; reason: string }[];
}

/** A known-fact placeholder in prose, `{{files_changed}}` (lib/known-facts.ts). */
export const FACT_PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;

/** Context blocks that are prose for the writer, not code: they never ground a name. */
const PROSE_TAGS = [
  // Repository guidance (CLAUDE.md and .claude/): instructions about the code, not the code.
  'project_claude_context',
  'project_instructions',
  'custom_commands',
  'custom_agents',
  'custom_skills',
  'story_arc',
  'narrative_brief',
  'topic',
  'prior_topics',
  'diagram_brief',
  'diagram_coverage_plan',
  'section_diagrams',
  'explanation_instructions',
  'slices_note',
  // The findings block the writer reads: claims are prose; their cited lines come in as `findings`.
  'research_findings',
];
/** Context blocks the PR author wrote. */
const AUTHOR_TAGS = ['author_claims', 'pr_description', 'commit_messages', 'pr_metadata'];

const IDENT = /[A-Za-z_$][\w$]*/g;

function splitWords(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** A number as a canonical string: "1_000" and "1,000" read as "1000"; NaN for anything else. */
function canonicalNumber(text: string): string | undefined {
  const clean = text.replace(/[_,](?=\d)/g, '');
  const value = /^0x[0-9a-f]+$/i.test(clean) ? parseInt(clean, 16) : Number(clean);
  return Number.isFinite(value) ? numberKey(value) : undefined;
}

/** A float as compared: rounded to 12 significant digits, so `2.3 * 1000` and `0.1 * 3` compare as written. */
const numberKey = (value: number) => (Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(12))));

/** Lines that frame the material rather than hold code: hunk headers and file markers carry line numbers, not values. */
const FRAME_LINE = /^(?:@@|--- |\+\+\+ |diff --git |\s*<\/?file\b|index [0-9a-f]+\.\.)/;

function collectNumbers(text: string, into: Set<string>) {
  for (const line of text.split('\n')) {
    if (FRAME_LINE.test(line)) continue;
    // A chain such as `30 * 1000` or `60 * 60 * 1_000` also gives its product.
    for (const chain of line.matchAll(/\d[\d_]*(?:\.\d+)?(?:\s*\*\s*\d[\d_]*(?:\.\d+)?)+/g)) {
      const product = chain[0].split('*').reduce((total, part) => total * Number(part.trim().replace(/_/g, '')), 1);
      if (Number.isFinite(product)) into.add(numberKey(product));
    }
    for (const match of line.matchAll(/(?<![\w$.])(?:0x[0-9a-fA-F]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)/g)) {
      const value = canonicalNumber(match[0]);
      if (value !== undefined) into.add(value);
    }
  }
}

function stripTags(text: string, tags: readonly string[], keep?: (content: string) => void): string {
  let out = text;
  for (const tag of tags)
    out = out.replace(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'), (_, content: string) => {
      keep?.(content);
      return '';
    });
  return out;
}

/** Splits code text into chunks by file: `--- path`, `+++ b/path`, `diff --git a/x b/y` and `<file path="…">`. */
function chunksOf(text: string): MaterialChunk[] {
  const chunks: MaterialChunk[] = [];
  let current: MaterialChunk = { text: '' };
  const start = (path?: string) => {
    if (current.text.trim()) chunks.push(current);
    current = { path, text: '' };
  };
  for (const line of text.split('\n')) {
    const marker =
      /^diff --git a\/\S+ b\/(\S+)/.exec(line) ??
      /^\+\+\+ (?:b\/)?(\S+)/.exec(line) ??
      /^--- (?:a\/)?([^\s[\]]+)/.exec(line) ??
      /^\s*<file path="([^"]+)"/.exec(line);
    if (marker && marker[1] !== '/dev/null') {
      if (marker[1] !== current.path || line.startsWith('---') || line.startsWith('diff')) start(marker[1]);
      current.text += `${line}\n`;
      continue;
    }
    if (/^\s*<\/file>/.test(line)) {
      start();
      continue;
    }
    current.text += `${line}\n`;
  }
  start();
  return chunks;
}

function addAll(text: string, identifiers: Set<string>, words: Set<string>) {
  for (const match of text.matchAll(IDENT)) {
    identifiers.add(match[0]);
    for (const word of splitWords(match[0])) words.add(word);
  }
}

/** The material a writer was given, ready to check prose against. */
export function buildGroundingMaterial(sources: GroundingSources): GroundingMaterial {
  const findings = new Map<string, FindingRefKind>();
  for (const finding of sources.findings ?? [])
    if (finding.id && finding.kind && !findings.has(finding.id)) findings.set(finding.id, finding.kind);
  // Findings with an id ground only the sentences that reference them: the base material leaves them out.
  const base = buildChunksMaterial({ ...sources, findings: (sources.findings ?? []).filter((finding) => !finding.id) });
  return { ...base, findings, sources, cache: new Map() };
}

/** The material for a sentence that references these findings: the base sources plus those findings' lines. */
function sentenceMaterial(material: GroundingMaterial, ids: readonly string[]): GroundingMaterial {
  const known = [...new Set(ids.filter((id) => material.findings.has(id)))].sort();
  if (!known.length) return material;
  const lines = (material.sources.findings ?? []).filter((finding) => finding.id && known.includes(finding.id));
  if (!lines.some((finding) => finding.text.trim())) return material;
  const key = known.join(',');
  let out = material.cache.get(key);
  if (!out) {
    const base = buildChunksMaterial({
      ...material.sources,
      findings: [...(material.sources.findings ?? []).filter((finding) => !finding.id), ...lines],
    });
    out = { ...base, findings: material.findings, sources: material.sources, cache: material.cache };
    material.cache.set(key, out);
  }
  return out;
}

/** Material with every finding's lines, for telling "named only in a finding" from "named nowhere". */
function allFindingsMaterial(material: GroundingMaterial): GroundingMaterial {
  return sentenceMaterial(material, [...material.findings.keys()]);
}

function buildChunksMaterial(
  sources: GroundingSources
): Omit<GroundingMaterial, 'findings' | 'sources' | 'cache'> {
  const chunks: MaterialChunk[] = [];
  const authorParts: string[] = [];
  for (const hunk of sources.diff ?? []) {
    if (typeof hunk === 'string') chunks.push(...chunksOf(hunk));
    else chunks.push({ path: hunk.filePath, text: `${hunk.content}\n${hunk.expandedContent ?? ''}` });
  }
  for (const context of sources.context ?? []) {
    if (!context) continue;
    const code = stripTags(
      stripTags(context, AUTHOR_TAGS, (content) => authorParts.push(content)),
      PROSE_TAGS
    );
    chunks.push(...chunksOf(code));
  }
  for (const finding of sources.findings ?? []) chunks.push({ path: finding.path, text: finding.text });
  for (const text of sources.author ?? []) if (text) authorParts.push(text);

  const identifiers = new Set<string>();
  const words = new Set<string>();
  const numbers = new Set<string>();
  const paths = new Set<string>();
  for (const chunk of chunks) {
    if (chunk.path) paths.add(chunk.path);
    addAll(chunk.text, identifiers, words);
    collectNumbers(chunk.text, numbers);
    for (const match of chunk.text.matchAll(/(?:[\w@.-]+\/)+[\w@.-]+/g))
      paths.add(match[0].replace(/^(?:\.\/|[ab]\/)/, ''));
  }
  const author = { identifiers: new Set<string>(), words: new Set<string>(), flat: '' };
  for (const text of authorParts) addAll(text, author.identifiers, author.words);
  author.flat = authorParts.join('\n').replace(/\s+/g, ' ');
  return {
    chunks,
    identifiers,
    words,
    numbers,
    paths: [...paths],
    flat: chunks
      .map((chunk) => chunk.text)
      .join('\n')
      .replace(/\s+/g, ' '),
    author,
  };
}

/** Language keywords and primitive types: never checked. Compared in lower case. */
const KEYWORDS = new Set(
  `abstract and any as assert async await bigint bool boolean break byte case catch chan char class const continue crate
  debugger declare def default defer del delete do double dyn elif else enum except export extends extern false final
  finally float fn for from func function get go goto if impl implements import in infer instanceof int interface is
  keyof lambda let long loop match mod module mut namespace never new nil none nonlocal not null number object of or
  override package pass private protected pub public raise range readonly record ref return satisfies sealed select
  self set short static str string struct super switch symbol sync this throw throws trait true try tuple type typeof
  uint undefined unknown unsafe use using val var void volatile where while with yield i8 i16 i32 i64 u8 u16 u32 u64
  f32 f64 usize isize float32 float64 int32 int64 uint32 uint64 rune error dict list
  insert update into values join left right inner outer on group by order having limit offset union distinct exists
  alter table drop add column index primary key foreign references cascade unique constraint begin commit rollback`
    .split(/\s+/)
    .filter(Boolean)
);

/** Names from languages, runtimes and common libraries: never checked, nor members of them (`Promise.all`). */
const BUILTINS: Set<string> = new Set(
  `Array ArrayBuffer AbortController AbortSignal Awaited BigInt Blob Boolean Buffer Date Error EventEmitter
  EventTarget Exclude Extract FormData Function Headers Infinity Intl Iterable Iterator JSON Map Math NaN NonNullable
  Number Object Omit Parameters Partial Pick Promise Proxy Readonly ReadonlyArray Record Reflect RegExp Request Required
  Response ReturnType Set String Symbol TextDecoder TextEncoder TypeError RangeError SyntaxError URL URLSearchParams
  Uint8Array WeakMap WeakRef WeakSet Worker console document globalThis navigator process require setTimeout
  clearTimeout setInterval clearInterval queueMicrotask structuredClone fetch window localStorage sessionStorage
  __dirname __filename exports module print len isinstance Exception ValueError KeyError RuntimeError dataclass
  Optional Union Vec Option Result Box Rc Arc Mutex RwLock HashMap HashSet BTreeMap Some Ok Err String println None True False Nil
  context ctx fmt errors http os io time strings strconv json React useState useEffect useMemo useCallback useRef
  useContext useReducer useLayoutEffect props children Task List Dictionary IEnumerable CancellationToken
  System Console Debug Exception ArgumentException InvalidOperationException
  npm npx node yarn pnpm git gh cargo rustc pip python python3 docker make tsc eslint prettier jest vitest pytest dotnet`
    .split(/\s+/)
    .filter(Boolean)
);
for (const name of STANDARD_LIBRARY_NAMES) BUILTINS.add(name);

/**
 * Plain English words a writer puts in backticks as a value or label rather than a name (`pending`, `true`). They are
 * checked like names, but when the code does not use them they are not reported: too often a state or a word, not a
 * claim about the code.
 */
const COMMON_WORDS = new Set(
  `a about above active add added after all allow allowed always an and any append apply array async auto back
  base before blocked body cache cached call cancel cancelled canceled change changed check checked clean clear close
  closed code complete completed config count create created current data date debug default delay delete deleted
  dirty disabled done down draft dry empty enabled end entry error errors event exit expired fail failed failure false
  fast fetch field file files filter final first fix flag force full get hidden high id idle ignore info input item
  items key keys last latest left level line list load loaded loading local lock locked log low main manual max merge
  merged message min missing mode name new next no none normal now off ok old on once open option optional order
  output owner page paused pending post primary private public put queue queued read ready reject rejected remote
  remove removed request required reset resolve resolved response result retry right run running safe save saved
  send sent server set size skip skipped slow source start started state status stop stopped strict string success
  sync target task test text timeout today token total true type unknown up update updated user value values view
  visible wait waiting warn warning write yes`
    .split(/\s+/)
    .filter(Boolean)
);

const FILE_EXTENSIONS =
  'ts tsx js jsx mjs cjs json jsonc md mdx py pyi go rs cs fs java kt kts scala rb php swift c h cc cpp hpp m mm css scss less html htm vue svelte yml yaml toml ini cfg conf env lock sql sh bash zsh ps1 bat xml proto graphql gql txt csv gradle dart ex exs erl lua pl r sbt csproj sln props targets tf hcl dockerfile wasm';
const PATH_LIKE = new RegExp(
  `^(?:[\\w@~.-]+/)*[\\w@.-]+\\.(?:${FILE_EXTENSIONS.split(' ').join('|')})(?::-?\\d+(?:-\\d+)?|#L\\d+(?:-L?\\d+)?)?$`,
  'i'
);
const NUMBER_LIKE =
  /^-?(?:0x[0-9a-f]+|\d[\d_,]*(?:\.\d+)?)(?:\s?(ms|s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?|d|days?|kb|mb|gb|k|%|px|x))?$/i;
const UNIT_FACTORS: Record<string, number[]> = {
  ms: [1],
  s: [1, 1000],
  m: [1, 60, 60_000],
  h: [1, 60, 3600, 3_600_000],
  d: [1, 24, 86_400, 86_400_000],
  kb: [1, 1024, 1000],
  mb: [1, 1024 * 1024, 1_000_000],
  gb: [1, 1024 ** 3, 1e9],
  k: [1, 1000],
};

function unitKey(unit: string | undefined): string | undefined {
  if (!unit) return undefined;
  const u = unit.toLowerCase();
  if (u === 'ms') return 'ms';
  if (/^s(ec|ecs|econds?)?$/.test(u)) return 's';
  if (/^m(in|ins|inutes?)?$/.test(u)) return 'm';
  if (/^h(rs?|ours?)?$/.test(u)) return 'h';
  if (/^d(ays?)?$/.test(u)) return 'd';
  return u;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (flat: string, text: string) => new RegExp(`(?<![\\w$])${escapeRegExp(text)}(?![\\w$])`).test(flat);

/** A sentence that credits what it says to the PR author: names from the author's text ground there. */
const AUTHOR_CREDIT =
  /\b(?:according to (?:the )?(?:PR|pull request|description|author|commit)|(?:PR|pull request|description|author|commit message)s?(?: body)? (?:says|said|reports|reported|states|stated|claims|claimed|describes|described|mentions|mentioned|notes|noted|writes|wrote|calls|names|refers)|the author\b)/i;

/** Whether a sentence credits what it says to the PR author. */
export const creditsAuthor = (sentence: string) => AUTHOR_CREDIT.test(sentence);

interface Check {
  material: GroundingMaterial;
  credited: boolean;
}

function inAuthor(check: Check, test: (author: GroundingMaterial['author']) => boolean) {
  return check.credited && test(check.material.author);
}

function numberGrounded(text: string, check: Check): boolean {
  const { material } = check;
  const match = NUMBER_LIKE.exec(text);
  if (!match) return hasWord(material.flat, text);
  // `30s` may be written so in the code, for example in a string.
  if (match[1] && hasWord(material.flat, text)) return true;
  const raw = text.slice(0, text.length - (match[1] ? match[1].length : 0)).trim();
  const value = canonicalNumber(raw);
  if (value === undefined) return false;
  const factors = UNIT_FACTORS[unitKey(match[1]) ?? ''] ?? [1];
  // The sign may sit apart from the digits in the code (`- 1`, a diff's removed-line marker): the magnitude is enough.
  const found = factors.some((factor) => material.numbers.has(numberKey(Math.abs(Number(value)) * factor)));
  return found || inAuthor(check, (author) => hasWord(author.flat, raw));
}

function pathGrounded(text: string, check: Check): boolean {
  const path = text
    .replace(/(?::-?\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '')
    .replace(/^(?:\.\/|[ab]\/)/, '')
    .replace(/\/$/, '');
  if (!path) return true;
  const { material } = check;
  if (
    material.paths.some(
      (known) =>
        known === path || known.endsWith(`/${path}`) || known.startsWith(`${path}/`) || known.includes(`/${path}/`)
    )
  )
    return true;
  // Named in the code, as an import or a string: a whole path, not part of a longer name (`x.ts` is not `index.ts`).
  const named = new RegExp(`(?<![\\w.@-])${escapeRegExp(path)}(?![\\w-])`);
  return named.test(material.flat) || inAuthor(check, (author) => named.test(author.flat));
}

/** Files whose code defines `owner`: a class, type, function or constant of that name, or a file named after it. */
function definingChunks(owner: string, material: GroundingMaterial): MaterialChunk[] {
  const definition = new RegExp(
    `(?:\\b(?:class|interface|type|enum|struct|trait|impl|object|record|namespace|module|function|def|fn|func|const|let|var|static)\\s+(?:\\([^)]*\\)\\s*)?${escapeRegExp(owner)}(?![\\w$])|(?<![\\w$.])${escapeRegExp(owner)}\\s*(?::[^=\\n]*)?=\\s*(?:\\{|\\(|class\\b|function\\b|new\\b|async\\b|\\[))`
  );
  const paths = new Set<string>();
  const byPath = (chunk: MaterialChunk) => {
    const base = chunk.path?.split('/').pop()?.replace(/\..*$/, '');
    return !!base && base.toLowerCase() === owner.toLowerCase();
  };
  for (const chunk of material.chunks) if (definition.test(chunk.text) || byPath(chunk)) paths.add(chunk.path ?? '');
  return material.chunks.filter((chunk) => paths.has(chunk.path ?? ''));
}

function identifierGrounded(name: string, check: Check): boolean {
  const { material } = check;
  if (material.identifiers.has(name) || inAuthor(check, (author) => author.identifiers.has(name))) return true;
  return false;
}

/** `Foo.bar`, `foo?.bar`, `Foo::bar`, `Foo#bar`: literal, or the member in the file that defines the owner. */
function memberGrounded(text: string, check: Check): boolean {
  const { material } = check;
  const dotted = text
    .replace(/::|#|\?\./g, '.')
    .replace(/!(?=\.)/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/^(?:this|self|super|@)\./, '');
  const segments = dotted.split('.').filter(Boolean);
  if (segments.length < 2) return segments.length ? nameGrounded(segments[0], check) : true;
  if (hasWord(material.flat, text) || hasWord(material.flat, dotted)) return true;
  if (inAuthor(check, (author) => hasWord(author.flat, text))) return true;
  // A member of a language or runtime name (`Promise.all`, `os.path.join`, `string.IsNullOrEmpty`).
  if (BUILTINS.has(segments[0]) || KEYWORDS.has(segments[0].toLowerCase())) return true;
  const owner = segments[segments.length - 2];
  const member = segments[segments.length - 1];
  if (!material.identifiers.has(member)) return inAuthor(check, (author) => author.identifiers.has(member));
  const defining = definingChunks(owner, material);
  if (defining.length) return defining.some((chunk) => hasWord(chunk.text, member));
  // The owner is a variable or parameter, not a definition in the material: both names in one file.
  return material.chunks.some((chunk) => hasWord(chunk.text, owner) && hasWord(chunk.text, member));
}

function nameGrounded(name: string, check: Check): boolean {
  if (name.length < 2) return true;
  if (BUILTINS.has(name) || (/^[a-z0-9_]+$|^[A-Z0-9_]+$/.test(name) && KEYWORDS.has(name.toLowerCase()))) return true;
  if (identifierGrounded(name, check)) return true;
  // A plain lower-case word: the code may use it as part of a name or in a string; else a common word is not a claim.
  if (/^[a-z]+$/.test(name)) {
    if (check.material.words.has(name) || inAuthor(check, (author) => author.words.has(name))) return true;
    return COMMON_WORDS.has(name);
  }
  return false;
}

/** The pieces of an expression span (`retries > MAX_RETRIES`, `limit = 64`): string literals, names and numbers. */
function expressionTokens(text: string): { text: string; kind: GroundingKind }[] {
  const tokens: { text: string; kind: GroundingKind }[] = [];
  const rest = text.replace(/(['"])((?:\\.|(?!\1).)*)\1/g, (match: string, _q: string, inner: string) => {
    if (inner.trim()) tokens.push({ text: match, kind: 'literal' });
    return ' ';
  });
  for (const match of rest.matchAll(
    /(?:[A-Za-z_$][\w$]*(?:(?:\?\.|\.|::)[A-Za-z_$][\w$]*)*)|(?<![\w$.])\d[\d_]*(?:\.\d+)?(?:ms|s|m|h)?(?![\w$])/g
  )) {
    const token = match[0];
    tokens.push({ text: token, kind: /^\d/.test(token) ? 'literal' : 'identifier' });
  }
  return tokens;
}

function tokenGrounded(token: { text: string; kind: GroundingKind }, check: Check): boolean {
  if (token.kind === 'literal') {
    if (/^['"]/.test(token.text)) {
      const inner = token.text.slice(1, -1);
      return check.material.flat.includes(inner) || inAuthor(check, (author) => author.flat.includes(inner));
    }
    return numberGrounded(token.text, check);
  }
  return /[.:]/.test(token.text) ? memberGrounded(token.text, check) : nameGrounded(token.text, check);
}

/** One backticked span: the items in it that the material does not ground. */
export function ungroundedInSpan(
  span: string,
  material: GroundingMaterial,
  sentence = ''
): { text: string; kind: GroundingKind }[] {
  const check: Check = { material, credited: AUTHOR_CREDIT.test(sentence) };
  const text = span.trim();
  if (!text || !/[A-Za-z0-9]/.test(text)) return [];
  // A string literal: its content must be in the code.
  if (/^(['"]).*\1$/s.test(text))
    return tokenGrounded({ text, kind: 'literal' }, check) ? [] : [{ text, kind: 'literal' }];
  if (NUMBER_LIKE.test(text)) return numberGrounded(text, check) ? [] : [{ text, kind: 'literal' }];
  if (/^\d+(?:\.\d+){2,}/.test(text) || /^v\d/.test(text))
    return check.material.flat.includes(text.replace(/^v/, '')) || inAuthor(check, (a) => a.flat.includes(text))
      ? []
      : [{ text, kind: 'literal' }];
  if (
    !/\s/.test(text) &&
    !/:\/\//.test(text) &&
    (PATH_LIKE.test(text) || (/\//.test(text) && /^[\w@~./-]+$/.test(text)))
  )
    return pathGrounded(text, check) ? [] : [{ text, kind: 'path' }];
  // A call: `name()` and `name(args)` read as `name`.
  const callee = /^([A-Za-z_$][\w$]*(?:(?:\?\.|\.|::|#)[A-Za-z_$][\w$]*)*)(?:<[^>]*>)?\([^()]*\)$/.exec(text);
  const name = callee?.[1] ?? text.replace(/(?:<[^<>]*>|\[\]|[?!])+$/, '');
  if (/^[A-Za-z_$][\w$]*$/.test(name)) return nameGrounded(name, check) ? [] : [{ text: name, kind: 'identifier' }];
  if (/^[A-Za-z_$@][\w$]*(?:(?:\?\.|\.|::|#|!\.)[A-Za-z_$][\w$]*|\[[^\]]*\])+$/.test(name))
    return memberGrounded(name, check) ? [] : [{ text: name, kind: 'identifier' }];
  // Flags, CSS names, kebab-case keys and anything else without spaces: literal text.
  if (!/\s/.test(text) && /^[@\w.$:/=-]+$/.test(text) && /-|^@|^\./.test(text) && !/[=]/.test(text)) {
    const bare = text.replace(/^-+/, '');
    return check.material.flat.includes(text) ||
      check.material.flat.includes(bare) ||
      inAuthor(check, (a) => a.flat.includes(text))
      ? []
      : [{ text, kind: 'literal' }];
  }
  // An expression or snippet: grounded as written, else each of its pieces.
  if (check.material.flat.includes(text.replace(/\s+/g, ' '))) return [];
  return expressionTokens(text).filter((token) => !tokenGrounded(token, check));
}

/**
 * The names, paths and values one backticked span names, read as `ungroundedInSpan` reads them (`name()` is `name`,
 * a quoted string is its content, a path loses its line suffix), with no check against any source. Language keywords
 * name nothing; an expression names itself and its pieces. For the excerpt check (lib/explanation-excerpt-relevance.ts).
 */
export function spanItems(span: string): { text: string; kind: GroundingKind }[] {
  const text = span.trim();
  if (!text || !/[A-Za-z0-9]/.test(text)) return [];
  const named = (name: string) => name.length >= 2 && !KEYWORDS.has(name.toLowerCase());
  if (/^(['"]).*\1$/s.test(text)) return text.slice(1, -1).trim() ? [{ text, kind: 'literal' }] : [];
  if (NUMBER_LIKE.test(text) || /^\d+(?:\.\d+){2,}/.test(text) || /^v\d/.test(text)) return [{ text, kind: 'literal' }];
  if (!/\s/.test(text) && !/:\/\//.test(text) && (PATH_LIKE.test(text) || (/\//.test(text) && /^[\w@~./-]+$/.test(text))))
    return [{ text, kind: 'path' }];
  const callee = /^([A-Za-z_$][\w$]*(?:(?:\?\.|\.|::|#)[A-Za-z_$][\w$]*)*)(?:<[^>]*>)?\([^()]*\)$/.exec(text);
  const name = callee?.[1] ?? text.replace(/(?:<[^<>]*>|\[\]|[?!])+$/, '');
  if (/^[A-Za-z_$][\w$]*$/.test(name)) return named(name) ? [{ text: name, kind: 'identifier' }] : [];
  if (/^[A-Za-z_$@][\w$]*(?:(?:\?\.|\.|::|#|!\.)[A-Za-z_$][\w$]*|\[[^\]]*\])+$/.test(name))
    return [{ text: name, kind: 'identifier' }];
  if (!/\s/.test(text) && /^[@\w.$:/=-]+$/.test(text) && /-|^@|^\./.test(text) && !/[=]/.test(text))
    return [{ text, kind: 'literal' }];
  // An expression: as written, and each piece that names something on its own.
  const pieces = expressionTokens(text).filter((token) =>
    token.kind === 'literal' ? token.text.length >= 2 || /^['"]/.test(token.text) : named(token.text)
  );
  return [{ text, kind: 'literal' }, ...pieces];
}

/** Whether one line of code holds an item `spanItems` read: as a whole word, a string's content, or a number's value. */
export function codeHoldsItem(code: string, item: { text: string; kind: GroundingKind }): boolean {
  const { text } = item;
  if (item.kind === 'path') {
    const path = text.replace(/(?::-?\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '').replace(/^(?:\.\/|[ab]\/)/, '').replace(/\/$/, '');
    // As written, or as an import names it, without its extension.
    return [path, path.replace(/\.[A-Za-z0-9]+$/, '')].some(
      (form) => !!form && new RegExp(`(?<![\\w.@-])${escapeRegExp(form)}(?![\\w-])`).test(code)
    );
  }
  if (item.kind === 'identifier') {
    if (hasWord(code, text)) return true;
    const dotted = text.replace(/::|#|\?\./g, '.').replace(/!(?=\.)/g, '').replace(/\[[^\]]*\]/g, '');
    if (dotted !== text && hasWord(code, dotted)) return true;
    // `Foo.bar` where the line defines or calls `bar` on its own.
    const member = dotted.slice(dotted.lastIndexOf('.') + 1);
    return dotted.includes('.') && member.length >= 3 && !KEYWORDS.has(member.toLowerCase()) && hasWord(code, member);
  }
  if (/^(['"]).*\1$/s.test(text)) return code.includes(text.slice(1, -1));
  const number = NUMBER_LIKE.exec(text);
  if (number) {
    if (hasWord(code, text)) return true;
    const unit = number[1] as string | undefined;
    const value = canonicalNumber(text.slice(0, text.length - (unit?.length ?? 0)).trim());
    if (value === undefined) return false;
    const numbers = new Set<string>();
    collectNumbers(code, numbers);
    const factors = UNIT_FACTORS[unitKey(unit) ?? ''] ?? [1];
    return factors.some((factor) => numbers.has(numberKey(Math.abs(Number(value)) * factor)));
  }
  if (/^v\d/.test(text)) return code.includes(text.slice(1));
  return code.replace(/\s+/g, ' ').includes(text.replace(/\s+/g, ' ')) || (/^-/.test(text) && code.includes(text.replace(/^-+/, '')));
}

// ── Markdown: blocks, sentences and inline code ─────────────────────────────

// A fence at any indent: inside a list item it is indented, and it is still code, never prose.
const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)/;
const TABLE = /^\s*\|/;
const QUOTE = /^\s{0,3}>\s?/;

type Block =
  | { type: 'raw' | 'blank'; lines: string[] }
  | { type: 'heading'; lines: string[]; level: number }
  | { type: 'paragraph' | 'quote' | 'table'; lines: string[] }
  | { type: 'item'; lines: string[]; indent: number; prefix: string };

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.split('\n');
  const blocks: Block[] = [];
  const startsBlock = (line: string) =>
    !line.trim() || FENCE.test(line) || HEADING.test(line) || ITEM.test(line) || TABLE.test(line) || QUOTE.test(line);
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    const close = fence && new RegExp(`^\\s*${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`);
    const end = close ? lines.findIndex((next, at) => at > i && close.test(next)) : -1;
    if (fence && end < 0) {
      // An opener with no closing fence is prose: the lines after it are read as usual.
      blocks.push({ type: 'paragraph', lines: [line] });
      i++;
    } else if (fence) {
      blocks.push({ type: 'raw', lines: lines.slice(i, end + 1) });
      i = end + 1;
    } else if (!line.trim()) {
      blocks.push({ type: 'blank', lines: [line] });
      i++;
    } else if (HEADING.test(line)) {
      blocks.push({ type: 'heading', lines: [line], level: /#+/.exec(line)?.[0].length ?? 1 });
      i++;
    } else if (TABLE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && TABLE.test(lines[i])) body.push(lines[i++]);
      blocks.push({ type: 'table', lines: body });
    } else if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++]);
      blocks.push({ type: 'quote', lines: body });
    } else {
      const item = ITEM.exec(line);
      const body = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) body.push(lines[i++]);
      blocks.push(
        item
          ? { type: 'item', lines: body, indent: item[1].length, prefix: item[0] }
          : { type: 'paragraph', lines: body }
      );
    }
  }
  return blocks;
}

/** The fenced blocks of Markdown (excerpts and any other code), each with its lines' indentation removed. */
export function fencedBlocks(markdown: string): string[] {
  return parseBlocks(markdown)
    .filter((block) => block.type === 'raw')
    .map((block) => {
      // Dedented by the opener's indent only: relative indentation inside is part of the block.
      const indent = /^\s*/.exec(block.lines[0])?.[0].length ?? 0;
      return block.lines.map((line) => line.slice(Math.min(indent, line.length - line.trimStart().length))).join('\n');
    });
}

/** Markdown without its fenced blocks: the prose only. */
export function withoutFences(markdown: string): string {
  return parseBlocks(markdown)
    .filter((block) => block.type !== 'raw')
    .map((block) => block.lines.join('\n'))
    .join('\n');
}

/** The prose units of Markdown, outside fenced blocks: each paragraph, list item, quote, heading and table row. */
export function proseUnits(markdown: string): string[] {
  return parseBlocks(markdown).flatMap((block) =>
    block.type === 'raw' || block.type === 'blank'
      ? []
      : block.type === 'heading'
        ? [headingText(block.lines[0])]
        : block.type === 'table'
          ? block.lines
          : block.type === 'item'
            ? [itemText(block)]
            : block.type === 'quote'
              ? [quoteText(block.lines)]
              : [block.lines.join('\n')]
  );
}

/** The text of every heading in Markdown, outside fenced blocks, without a closing `#` sequence. */
export function markdownHeadings(markdown: string): string[] {
  return parseBlocks(markdown)
    .filter((block) => block.type === 'heading')
    .map((block) => headingText(block.lines[0]).trim());
}

/** Term markers, `[[term-id]]` or `[[term-id|shown text]]` (lib/explanation-terms.ts), as written. */
export const termMarkers = (text: string): string[] => text.match(/\[\[[a-z][a-z0-9-]*(?:\|[^\]]*)?\]\]/g) ?? [];

/** Inline code spans, with where they sit. */
export function codeSpans(text: string): { start: number; end: number; content: string }[] {
  const spans: { start: number; end: number; content: string }[] = [];
  const re = /(?<!\\)(`+)([\s\S]*?[^`])\1(?!`)/g;
  for (const match of text.matchAll(re)) {
    const start = match.index;
    spans.push({ start, end: start + match[0].length, content: match[2].replace(/^ (.*) $/s, '$1') });
  }
  return spans;
}

export const ABBREVIATIONS = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|incl|resp|Mr|Ms|Dr|No|Fig)\.)$/i;

/** Sentences of a prose unit. Inline code is masked first, so `Foo.bar` or `a. b` in code never splits. */
export function splitSentences(text: string): string[] {
  let masked = text;
  for (const span of codeSpans(text))
    masked = masked.slice(0, span.start) + `\`${'x'.repeat(span.end - span.start - 2)}\`` + masked.slice(span.end);
  const sentences: string[] = [];
  let start = 0;
  for (const match of masked.matchAll(/[.!?]["')\]*_]*\s+(?=[A-Z0-9`*_[("'])/g)) {
    let end = match.index + match[0].length;
    if (ABBREVIATIONS.test(masked.slice(start, match.index + 1))) continue;
    // Finding references right after the punctuation (`Claim. [F1] [F2]`) belong to the sentence before them.
    const ref = new RegExp(`^(?:${FINDING_REF.source}[ \\t]*)+`).exec(masked.slice(end));
    if (ref) end += ref[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) sentences.push(sentence);
    start = end;
  }
  const last = text.slice(start).trim();
  if (last) sentences.push(last);
  return sentences;
}

/** The placeholders a piece of prose holds outside inline code, as written (`{{files_changed}}`). */
export function placeholdersIn(text: string): string[] {
  let masked = text;
  for (const span of codeSpans(text))
    masked = masked.slice(0, span.start) + ' '.repeat(span.end - span.start) + masked.slice(span.end);
  return [...masked.matchAll(FACT_PLACEHOLDER)].map((match) => match[0]);
}

/** `[F3]` and `[F3, F5]` references to research findings in prose; never a Markdown link's text (`[F3](…)`). */
export const FINDING_REF = /\[(F\d+(?:\s*,\s*F\d+)*)\](?!\()/g;

/** The finding ids a piece of prose references outside inline code, in order. */
export function findingRefs(text: string): string[] {
  let masked = text;
  for (const span of codeSpans(text)) masked = masked.slice(0, span.start) + ' '.repeat(span.end - span.start) + masked.slice(span.end);
  return [...masked.matchAll(FINDING_REF)].flatMap((match) => match[1].split(/\s*,\s*/));
}

/** Finding references that fail: an unknown id, an open question, or an author claim stated as fact. */
function findingItems(
  sentence: string,
  refs: readonly string[],
  material: GroundingMaterial,
  span = sentence
): UngroundedItem[] {
  const items: UngroundedItem[] = [];
  // Without findings, `[F5]` is just text (a key name, a label): nothing is enforced.
  if (!material.findings.size) return items;
  const credited = creditsAuthor(span);
  for (const id of new Set(refs)) {
    const kind = material.findings.get(id);
    const reason = !kind
      ? 'no checked finding has this id'
      : kind === 'open-question'
        ? 'an open question, never a fact: leave it out of the text'
        : kind === 'author-claim' && !credited
          ? 'an author claim stated as fact: credit it to the author ("The description says …")'
          : undefined;
    if (reason) items.push({ text: `[${id}]`, kind: 'finding', sentence: sentence.trim(), reason });
  }
  return items;
}

/**
 * An explicit absence claim about a span ("no `X`", "no URL or `X`", "nothing calls `X`", "without `X`", "does not call
 * `X`", "`X` is not defined"): it
 * agrees with sources that lack `X`, so the name is not reported. Narrow on purpose: "`X` now runs" is still reported.
 */
export function claimsAbsence(sentence: string, span: string): boolean {
  const code = `\`+${escapeRegExp(span)}\`+`;
  return [
    new RegExp(`\\b(?:no|without)\\s+${code}`, 'i'),
    // The span as the last of a short list: "no URL or `X`", "neither a timeout nor `X`".
    new RegExp(`\\b(?:no|without|neither)\\s+[\\w-]+(?:\\s+[\\w-]+){0,3}\\s+(?:or|nor)\\s+(?:an?\\s+|any\\s+)?${code}`, 'i'),
    new RegExp(`\\b(?:nothing|nobody|no code)\\s+(?:calls|uses|defines|imports|reads)\\s+${code}`, 'i'),
    new RegExp(`\\bnever\\s+(?:calls|uses|defines|sets|awaits|call|use|define|set|await)\\s+(?:an?\\s+|the\\s+)?${code}`, 'i'),
    new RegExp(`${code}\\s+(?:is|was|are)\\s+never\\s+(?:called|used|set)\\b`, 'i'),
    new RegExp(
      `\\b(?:does|do|did)(?:\\s+not|n't)\\s+(?:call|define|have|add|use|contain|include|export|declare)\\s+(?:an?\\s+|the\\s+|any\\s+)?${code}`,
      'i'
    ),
    new RegExp(
      `${code}\\s+(?:is|was|are)(?:\\s+not|n't)\\s+(?:defined|called|present|used|declared|exported|added)\\b`,
      'i'
    ),
  ].some((pattern) => pattern.test(sentence));
}

/** A sentence that marks its values as illustrations: its literals need not be in the code; its names still do. */
export const marksExample = (sentence: string) =>
  /\b(?:for example|for instance|such as|say)\b|\be\.g\./i.test(sentence);

/** The finding references that cover a sentence, and the text of the sentences they cover together. */
export interface Coverage {
  refs: string[];
  span: string;
}

/**
 * Each sentence of a paragraph or list item with the references that cover it. A reference, or a run of them, covers
 * the sentences before it back to the previous reference or the start of the block; sentences after the last
 * reference are covered by nothing. The covered span is read as one claim: its findings' lines ground names in every
 * sentence of it, and crediting the author anywhere in it credits all of it.
 */
export function coveredSentences(text: string): { sentence: string; cover: Coverage }[] {
  const out: { sentence: string; cover: Coverage }[] = [];
  let group: string[] = [];
  for (const sentence of splitSentences(text)) {
    group.push(sentence);
    const refs = findingRefs(sentence);
    if (!refs.length) continue;
    const cover = { refs, span: group.join(' ') };
    for (const member of group) out.push({ sentence: member, cover });
    group = [];
  }
  for (const sentence of group) out.push({ sentence, cover: { refs: [], span: sentence } });
  return out;
}

/** Every ungrounded item in one sentence or line of prose; `cover` is what covers it (a sentence alone by default). */
function sentenceItems(sentence: string, material: GroundingMaterial, cover?: Coverage): UngroundedItem[] {
  const refs = findingRefs(sentence);
  const span = cover?.span ?? sentence;
  // A bad reference is reported where it is written; whether the author is credited reads the whole covered span.
  const items: UngroundedItem[] = findingItems(sentence, refs, material, span);
  // A placeholder left in prose: code could not fill it, so the sentence goes. Never one inside code.
  for (const name of placeholdersIn(sentence))
    if (!items.some((other) => other.text === name))
      items.push({ text: name, kind: 'placeholder', sentence: sentence.trim(), reason: 'a fact code could not fill' });
  for (const claim of material.sources.facts?.check(sentence) ?? [])
    if (!items.some((other) => other.text === claim.text))
      items.push({ text: claim.text, kind: 'count', sentence: sentence.trim(), reason: claim.reason });
  const example = marksExample(sentence);
  // Names a finding shows ground only in the sentences that reference covers.
  const covering = cover?.refs ?? refs;
  const own = sentenceMaterial(material, covering.filter((id) => material.findings.get(id) !== 'open-question'));
  for (const code of codeSpans(sentence)) {
    if (claimsAbsence(sentence, code.content)) continue;
    for (const item of ungroundedInSpan(code.content, own, span))
      if (!(example && item.kind === 'literal') && !items.some((other) => other.text === item.text)) {
        const inFindings = material.findings.size > 0 && !ungroundedInSpan(item.text, allFindingsMaterial(material), span).length;
        items.push({
          ...item,
          sentence: sentence.trim(),
          ...(inFindings ? { reason: 'named only in a research finding: reference the finding whose lines show it' } : {}),
        });
      }
  }
  return items;
}

const itemText = (block: { lines: string[]; prefix: string }) =>
  [block.lines[0].slice(block.prefix.length), ...block.lines.slice(1).map((line) => line.trim())].join('\n');
const quoteText = (lines: string[]) => lines.map((line) => line.replace(QUOTE, '')).join('\n');
const headingText = (line: string) => line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/\s+#+\s*$/, '');

/** Every ungrounded item in Markdown prose. Fenced blocks (excerpts) are not prose and are skipped. */
export function checkGrounding(markdown: string, material: GroundingMaterial): UngroundedItem[] {
  const items: UngroundedItem[] = [];
  const add = (found: UngroundedItem[]) => {
    for (const item of found)
      if (!items.some((other) => other.text === item.text && other.sentence === item.sentence)) items.push(item);
  };
  for (const block of parseBlocks(markdown)) {
    if (block.type === 'raw' || block.type === 'blank') continue;
    if (block.type === 'heading') add(sentenceItems(headingText(block.lines[0]), material));
    else if (block.type === 'table') for (const row of block.lines) add(sentenceItems(row, material));
    else {
      const text =
        block.type === 'item'
          ? itemText(block)
          : block.type === 'quote'
            ? quoteText(block.lines)
            : block.lines.join('\n');
      for (const { sentence, cover } of coveredSentences(text)) add(sentenceItems(sentence, material, cover));
    }
  }
  return items;
}

type Fails = (sentence: string, material: GroundingMaterial, cover?: Coverage) => boolean;

/** The text of a unit without the sentences that hold an ungrounded item; how many it dropped. */
function keepGrounded(text: string, material: GroundingMaterial, fails: Fails): { text: string; removed: number } {
  const sentences = coveredSentences(text);
  const failed = new Set(
    sentences.filter(({ sentence, cover }) => fails(sentence, material, cover)).map(({ sentence }) => sentence)
  );
  // A sentence whose covering reference goes stays only if it is grounded without that cover.
  const kept = sentences.filter(({ sentence, cover }) => {
    if (failed.has(sentence)) return false;
    const closing = sentences.find((other) => other.cover === cover && findingRefs(other.sentence).length);
    return !closing || !failed.has(closing.sentence) || !fails(sentence, material);
  });
  return kept.length === sentences.length
    ? { text, removed: 0 }
    : { text: kept.map(({ sentence }) => sentence).join(' '), removed: sentences.length - kept.length };
}

/**
 * Markdown prose without the sentences that hold an ungrounded item. The structure stays valid: a list item, heading,
 * quote or table row left empty goes with its marker; a dropped item's nested items move up a level; a heading whose
 * section loses all its content goes; fenced blocks stay as they are.
 */
export function removeUngroundedSentences(
  markdown: string,
  material: GroundingMaterial,
  /** Only items this accepts remove a sentence, such as placeholders alone. Every item by default. */
  only?: (item: UngroundedItem) => boolean
): { text: string; removed: number } {
  const fails: Fails = (sentence, own, cover) =>
    sentenceItems(sentence, own, cover).some((item) => !only || only(item));
  const blocks = parseBlocks(markdown);
  let removed = 0;
  const out: (Block & { emptied?: boolean })[] = [];
  let dedent: { below: number; by: number } | undefined;
  for (const block of blocks) {
    if (block.type === 'item' && dedent && block.indent > dedent.below) {
      const by = Math.min(dedent.by, block.indent);
      block.lines = block.lines.map((line) => line.slice(Math.min(by, line.length - line.trimStart().length)));
      block.indent -= by;
      block.prefix = block.prefix.slice(by);
    } else if (block.type !== 'blank') dedent = undefined;
    switch (block.type) {
      case 'raw':
      case 'blank':
        out.push(block);
        break;
      case 'heading': {
        const found = fails(headingText(block.lines[0]), material);
        if (found) removed++;
        else out.push(block);
        break;
      }
      case 'table': {
        // A table whose header, or every body row, names ungrounded code goes whole; its heading may go with it.
        const body = block.lines.length - Math.min(2, block.lines.length);
        if (fails(block.lines[0], material)) {
          removed += Math.max(1, body);
          out.push({ type: 'blank', lines: [''], emptied: true });
          break;
        }
        const rows = block.lines.filter((row, index) => index < 2 || !fails(row, material));
        removed += block.lines.length - rows.length;
        if (body > 0 && rows.length <= 2) out.push({ type: 'blank', lines: [''], emptied: true });
        else out.push({ ...block, lines: rows });
        break;
      }
      case 'paragraph':
      case 'quote': {
        const text = block.type === 'quote' ? quoteText(block.lines) : block.lines.join('\n');
        const kept = keepGrounded(text, material, fails);
        removed += kept.removed;
        if (!kept.removed) out.push(block);
        else if (kept.text) {
          const indent = /^\s*/.exec(block.lines[0])?.[0] ?? '';
          out.push({ ...block, lines: [block.type === 'quote' ? `${indent}> ${kept.text}` : indent + kept.text] });
        } else out.push({ type: 'blank', lines: [''], emptied: true });
        break;
      }
      case 'item': {
        const kept = keepGrounded(itemText(block), material, fails);
        removed += kept.removed;
        if (!kept.removed) out.push(block);
        else if (kept.text) out.push({ ...block, lines: [block.prefix + kept.text] });
        else {
          dedent = { below: block.indent, by: block.prefix.length - block.indent };
          out.push({ type: 'blank', lines: [''], emptied: true });
        }
        break;
      }
    }
  }
  // A heading whose section had content and lost all of it goes too.
  const final: Block[] = [];
  for (let i = 0; i < out.length; i++) {
    const block = out[i];
    if (block.type === 'heading') {
      let emptied = false;
      let content = false;
      for (let j = i + 1; j < out.length; j++) {
        const next = out[j];
        if (next.type === 'heading' && next.level <= block.level) break;
        if (next.emptied) emptied = true;
        else if (next.type !== 'blank') content = true;
      }
      if (emptied && !content) {
        removed++;
        continue;
      }
    }
    final.push(block);
  }
  const text = final
    .flatMap((block) => block.lines)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, removed };
}
