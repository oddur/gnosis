/**
 * The public-names filter for research's web lookups. A web search query or a fetched address leaves the machine, so it
 * may carry public names only: package names, versions, public API names, error strings. Never code, file paths or
 * names from the PR's repository. The main process checks every query and address with this module before it goes out
 * (src/research-service.ts); the prompt asks for the same, but the check does not rely on it.
 *
 * The rule, conservative by design (when in doubt, refuse):
 * 1. Shape. A query is one line of at most 200 characters and 24 words, with no code punctuation (`{ } ; = < > \``,
 *    `=>`, `::`, `${`). A query never holds a path (a `/` or `\`, a leading `.` or `~`, a file name with a code
 *    extension), unless the whole word is a public dependency name (`@types/node`).
 * 2. Copied text. A run of 6 or more words copied from the repository's text the run read (tool results and the PR
 *    description) is refused: that is quoting the repository, not naming a public thing.
 * 3. Words. Each word is checked against the run's corpus: the researcher's message and every tool result so far,
 *    which is everything the model read about the repository.
 *    - A version, a number, a CVE, GHSA or RFC id passes.
 *    - A public name passes: a dependency named in a manifest (package.json, requirements, pyproject, go.mod, Cargo,
 *      Gemfile, composer), a name the corpus imports from one of them or from a built-in module, a built-in module, a
 *      JavaScript global, an errno or signal name. Workspace, file, link and git dependencies, the manifest's own
 *      name and packages scoped to the repository's owner are not public.
 *    - The repository's owner and name, and the names of the files and folders the corpus shows, are refused.
 *    - A name the corpus declares (`function x`, `class X`, `def x`, `export const x`, …) is refused.
 *    - A word the corpus never contains passes: it cannot come from the repository.
 *    - A plain word (`cleanup`, `Cannot`, `HTTP`) passes when every form of it in the corpus is a plain word too. When
 *      the corpus has it as part of an identifier's spelling (`getUserById` for `getuserbyid`), it is refused.
 *    - Any other identifier the corpus contains (camelCase, snake_case, digits, `$`) is refused.
 * Fetched addresses: https only, no user name or password, port 443, a host name with a dot (no IP address, no
 * `localhost`, `.local`, `.internal`), and the same word check on the host, path and query words. That the host
 * resolves to a public address is checked where the page is fetched (src/research-web.ts).
 *
 * Known gaps: a private package listed in a manifest reads as public; a name split into plain words
 * (`user billing id` for `userBillingId`) passes; a plain word that is an internal project name passes unless the
 * corpus declares it or a path shows it.
 */

/** Why a query or address was refused, for the researcher's error and the Activity note. */
export type WebFilterVerdict = { ok: true } | { ok: false; reason: string };

export interface WebFilterInput {
  /** `owner/name`, and the head repository when it is a fork. */
  repo: string;
  headRepo?: string;
  touchedPaths: readonly string[];
  /** Dependency names read from manifests (`manifestDependencies`). */
  dependencies: readonly string[];
  /** Built-in names that are public whatever the repository: modules, globals, errno codes. */
  builtins?: readonly string[];
  /** Built-in module names (`fs`, `node:fs`): a name imported from one of them is public, like a dependency's. */
  builtinModules?: readonly string[];
}

export const WEB_QUERY_CHARACTERS = 200;
export const WEB_QUERY_WORDS = 24;
/** Consecutive words copied from the repository's text that make a query a quote of it. */
export const COPIED_WORDS = 6;

const CODE_EXTENSIONS =
  'ts|tsx|mts|cts|js|jsx|mjs|cjs|py|pyi|go|rs|java|kt|kts|scala|rb|php|cs|fs|c|h|cc|cpp|hpp|m|mm|swift|dart|lua|ex|exs|erl|clj|json|jsonc|ya?ml|toml|lock|ini|cfg|conf|env|md|mdx|rst|txt|sh|bash|zsh|ps1|sql|css|scss|sass|less|html?|vue|svelte|astro|xml|gradle|proto|graphql|gql|tf|nix|dockerfile';
const FILE_NAME = new RegExp(`^[\\w.@+-]+\\.(?:${CODE_EXTENSIONS})$`, 'i');
const CODE_PUNCTUATION = /[{};<>=`]|=>|::|\$\{/;
/**
 * Words a query may use whatever the corpus says: runtimes, languages, platforms and standards whose names are spelled
 * like identifiers (`JavaScript`, `macOS`). Lower case; a query's word is compared in lower case.
 */
const ALWAYS_PUBLIC = new Set(
  (
    'node.js nodejs deno bun npm pnpm yarn pip pypi cargo go golang site javascript typescript ecmascript python rust ' +
    'java kotlin swift ruby php csharp c++ dotnet github gitlab bitbucket postgresql postgres mysql mariadb sqlite ' +
    'mongodb redis graphql openapi oauth openid jwt json yaml toml html css http https websocket webassembly webkit ' +
    'webgl webgpu webrtc chromium electron macos ios ipados watchos linux windows android posix unicode utf ' +
    'commonjs esmodules esm devtools vscode powershell openssl openssh boringssl libressl docker kubernetes'
  ).split(' ')
);
/** Folder names too common to name a repository: `src` or `components` in a query says nothing about it. */
const COMMON_FOLDERS = new Set(
  'src lib libs test tests spec specs docs doc app apps components component utils util scripts script packages package public assets static internal pkg cmd bin config configs site api server client web core common shared types styles build dist vendor examples example fixtures main index'.split(
    ' '
  )
);
const VERSION_OR_ID =
  /^(?:v?\d+(?:\.\d+)*(?:[-+](?:(?:alpha|beta|rc|next|canary|dev|pre|preview)(?:\.?\d+)?|\d+))?|\d+(?:st|nd|rd|th|s|x|k|m|ms|kb|mb|gb)?|cve-\d{4}-\d{4,}|ghsa(?:-[0-9a-z]{4}){3}|rfc\d{1,5}|es20\d\d|es\d|utf-?8|utf-?16|x86|x64|arm64|i18n|l10n|a11y|e2e|h2|h3|http2|http3|ipv4|ipv6|oauth2|sha\d+|md5|base64|ec2|s3)$/i;
/** A plain word: letters only, lower case, capitalized or all capitals. Anything else is identifier-shaped. */
const PLAIN = /^(?:[a-z]+|[A-Z][a-z]+|[A-Z]+)$/;
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const DECLARATION =
  /\b(?:function\*?|class|interface|type|enum|def|fn|func|struct|trait|module|namespace|record|protocol|impl|object|macro_rules!)\s+([A-Za-z_$][\w$]*)|\bexport\s+(?:default\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g;
const IMPORT_FROM = /\bimport\s+(?:type\s+)?([\s\S]{0,400}?)\s+from\s+['"]([^'"\n]+)['"]/g;
const PY_FROM_IMPORT = /^\s*from\s+([\w.]+)\s+import\s+\(?([\w\s,]+)\)?/gm;
const REQUIRE_DESTRUCTURE = /\b(?:const|let|var)\s*\{([^}]{1,300})\}\s*=\s*require\(\s*['"]([^'"\n]+)['"]\s*\)/g;

const lower = (value: string) => value.toLowerCase();
/** A module specifier's package: `react-dom/client` → `react-dom`, `@scope/pkg/x` → `@scope/pkg`, `node:fs` → `fs`. */
function packageOf(specifier: string): string {
  const name = specifier.replace(/^node:/, '');
  if (name.startsWith('.') || name.startsWith('/')) return '';
  const parts = name.split('/');
  return name.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}
/** The words of a dependency name: `@scope/pkg-name` → scope, pkg, name; `github.com/a/b` → github, com, a, b. */
const nameWords = (name: string) =>
  lower(name)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Splits text into the words a query uses: letters, digits and `_ $ . - @ / \ : ~ + #` stay inside a word. */
function queryWords(text: string): string[] {
  return text
    .split(/[\s"'“”‘’(),!?[\]|*^%&]+/)
    .map((word) => word.replace(/^[.:-]+(?=\w)|[.:,-]+$/g, ''))
    .filter(Boolean);
}

/** Lower-case words of a text, for the copied-text check. */
const plainWords = (text: string) => lower(text).match(/[a-z0-9_$]+/g) ?? [];

export interface WebFilter {
  /** Adds text the model read: a tool result or its message. `verbatim` text also counts for the copied-text check. */
  read(text: string, options?: { verbatim?: boolean; paths?: readonly string[] }): void;
  checkQuery(query: string): WebFilterVerdict;
  checkUrl(url: string): WebFilterVerdict;
}

export function createWebFilter(input: WebFilterInput): WebFilter {
  /** Public names, lower case. */
  const publicNames = new Set<string>([...ALWAYS_PUBLIC]);
  /**
   * Whole module names whose imports are public API: full dependency names and built-in modules. Never a dependency's
   * words, so `types/billing` or `date` does not count because `@types/node` or `date-fns` does.
   */
  const modules = new Set(
    [...input.dependencies, ...(input.builtinModules ?? [])].map((name) => lower(name).replace(/^node:/, ''))
  );
  for (const name of [...input.dependencies, ...(input.builtins ?? [])]) {
    publicNames.add(lower(name));
    for (const word of nameWords(name)) publicNames.add(word);
  }
  /** Names that point at this repository, lower case. */
  const internal = new Set<string>();
  const addRepo = (repo: string | undefined) => {
    for (const part of (repo ?? '').split('/')) {
      if (!part) continue;
      internal.add(lower(part));
      for (const word of nameWords(part)) if (word.length >= 3 && !publicNames.has(word)) internal.add(word);
    }
  };
  addRepo(input.repo);
  addRepo(input.headRepo);
  const addPath = (file: string) => {
    const parts = file.split(/[\\/]/).filter(Boolean);
    parts.forEach((part, index) => {
      const name = lower(part);
      const stem = index === parts.length - 1 ? name.replace(/\.[^.]+$/, '') : name;
      for (const value of new Set([name, stem]))
        if (value && !COMMON_FOLDERS.has(value) && !publicNames.has(value)) internal.add(value);
    });
  };
  input.touchedPaths.forEach(addPath);
  /** Every identifier-like token of the corpus by its lower-case form, with each spelling seen. */
  const spellings = new Map<string, Set<string>>();
  /** The repository's text, lower-case words joined by single spaces, for the copied-text check. */
  let verbatim = ' ';

  function read(raw: string, options: { verbatim?: boolean; paths?: readonly string[] } = {}) {
    for (const file of options.paths ?? []) addPath(file);
    // Tool results arrive as JSON: its escapes would glue words together (`\nimport`).
    const text = raw.replace(/\\[nrt]/g, ' ').replace(/\\(["\\/])/g, '$1');
    for (const match of text.matchAll(IDENTIFIER)) {
      const key = lower(match[0]);
      let seen = spellings.get(key);
      if (!seen) spellings.set(key, (seen = new Set()));
      if (seen.size < 8) seen.add(match[0]);
    }
    for (const match of text.matchAll(DECLARATION)) {
      const name = match[1] ?? match[2];
      if (name) internal.add(lower(name));
    }
    // Names imported from a dependency or a built-in module are that module's public API. A local alias is not.
    const imported = (module: string, list: string) => {
      const from = lower(packageOf(module));
      if (!from || !modules.has(from)) return;
      for (const item of list.replace(/[{}*]/g, ' ').split(',')) {
        const name = item
          .trim()
          .split(/\s+as\s+|\s*:\s*/)[0]
          ?.replace(/^type\s+/, '')
          .trim();
        if (name && /^[A-Za-z_$][\w$]*$/.test(name)) publicNames.add(lower(name));
      }
    };
    for (const match of text.matchAll(IMPORT_FROM))
      if (match[1].includes('{')) imported(match[2], match[1].slice(match[1].indexOf('{')));
    for (const match of text.matchAll(REQUIRE_DESTRUCTURE)) imported(match[2], match[1]);
    for (const match of text.matchAll(PY_FROM_IMPORT)) imported(match[1].split('.')[0], match[2]);
    if (options.verbatim) verbatim += plainWords(text).join(' ') + ' ';
  }

  /** Why one word may not go out, or undefined when it may. */
  function wordProblem(word: string): string | undefined {
    const key = lower(word);
    if (publicNames.has(key) || VERSION_OR_ID.test(word)) return undefined;
    if (internal.has(key)) return `"${word}" names something in this repository`;
    // `vue.js`, `chart.js`: a public name with a file extension is still that name.
    const stem = key.replace(/\.[^.]+$/, '');
    if (FILE_NAME.test(word) && stem !== key && publicNames.has(stem)) return undefined;
    if (/[\\/]/.test(word) || /^[.~]/.test(word) || FILE_NAME.test(word)) return `"${word}" looks like a file path`;
    // A compound word is checked a part at a time: `fs.promises.readFile`, `react-dom`, `@scope`, `std:vector`.
    const parts = word.split(/[^\w$]+/).filter(Boolean);
    if (parts.length !== 1 || parts[0] !== word) {
      for (const part of parts) {
        const problem = wordProblem(part);
        if (problem) return problem;
      }
      return undefined;
    }
    if (word.length < 2) return undefined;
    const seen = spellings.get(key);
    if (!seen) return undefined;
    if (PLAIN.test(word) && [...seen].every((spelling) => PLAIN.test(spelling))) return undefined;
    return `"${word}" is an identifier from this repository, not a public name`;
  }

  function checkWords(words: readonly string[]): WebFilterVerdict {
    for (const word of words) {
      const problem = wordProblem(word);
      if (problem) return { ok: false, reason: problem };
    }
    return { ok: true };
  }

  function checkQuery(query: string): WebFilterVerdict {
    if (typeof query !== 'string' || !query.trim()) return { ok: false, reason: 'The query is empty' };
    if (/[\r\n]/.test(query)) return { ok: false, reason: 'A query is one line' };
    if (query.length > WEB_QUERY_CHARACTERS)
      return { ok: false, reason: `A query has at most ${WEB_QUERY_CHARACTERS} characters` };
    if (CODE_PUNCTUATION.test(query)) return { ok: false, reason: 'A query may not contain code' };
    if (/\bhttps?:\/\//i.test(query))
      return { ok: false, reason: 'A query may not contain an address; fetch it instead' };
    const words = queryWords(query);
    if (words.length > WEB_QUERY_WORDS) return { ok: false, reason: `A query has at most ${WEB_QUERY_WORDS} words` };
    const plain = plainWords(query);
    for (let at = 0; at + COPIED_WORDS <= plain.length; at++)
      if (verbatim.includes(` ${plain.slice(at, at + COPIED_WORDS).join(' ')} `))
        return { ok: false, reason: 'The query copies text from this repository' };
    // `site:react.dev` and similar search operators: the operator is public, its value is checked.
    return checkWords(words.map((word) => word.replace(/^(?:site|intitle|inurl|filetype):/i, '')));
  }

  function checkUrl(value: string): WebFilterVerdict {
    const unsafe = unsafeWebUrl(value);
    if (unsafe) return { ok: false, reason: unsafe };
    const url = new URL(value);
    const host = lower(url.hostname).replace(/\.$/, '');
    const decode = (part: string) => {
      try {
        return decodeURIComponent(part.replace(/\+/g, ' '));
      } catch {
        return part;
      }
    };
    // The host's labels, each path segment and each query word: a path segment may look like a file (`fs.html`), so
    // it is split at its dots instead of being refused as a path.
    const words = [
      ...host.split('.'),
      ...url.pathname
        .split('/')
        .filter(Boolean)
        .flatMap((segment) => queryWords(decode(segment)))
        .flatMap((word) => word.split('.')),
      ...[...url.searchParams].flatMap(([key, item]) => [...queryWords(decode(key)), ...queryWords(item)]),
      ...queryWords(decode(url.hash.slice(1))),
    ].filter(Boolean);
    const plain = plainWords(words.join(' '));
    for (let at = 0; at + COPIED_WORDS <= plain.length; at++)
      if (verbatim.includes(` ${plain.slice(at, at + COPIED_WORDS).join(' ')} `))
        return { ok: false, reason: 'The address copies text from this repository' };
    return checkWords(words.flatMap((word) => (FILE_NAME.test(word) ? word.split('.') : [word])));
  }

  return { read, checkQuery, checkUrl };
}

/**
 * Why an address may not be read, whatever its words: not https, a user name or password, another port, or a host
 * that is an IP address, has no dot, or is a private name. Undefined when it may be read. Redirects are checked with it
 * too (src/research-web.ts), and the host's resolved addresses must be public there.
 */
export function unsafeWebUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Not a web address';
  }
  if (url.protocol !== 'https:') return 'Only https addresses are read';
  if (url.username || url.password) return 'An address may not carry a user name or password';
  if (url.port && url.port !== '443') return 'Only the standard https port is allowed';
  if (value.length > 2000) return 'The address is too long';
  const host = lower(url.hostname).replace(/\.$/, '');
  if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host) || /^0x/i.test(host))
    return 'The host must be a public name, not an address';
  if (/(?:^|\.)(?:localhost|local|internal|lan|home|corp|intranet|test|invalid|example|onion|arpa)$/.test(host))
    return 'The host is not public';
  return undefined;
}

// ── Manifests ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Manifest file names whose dependency names are public. */
export const MANIFEST_FILES = [
  'package.json',
  'requirements.txt',
  'requirements-dev.txt',
  'pyproject.toml',
  'go.mod',
  'Cargo.toml',
  'Gemfile',
  'composer.json',
] as const;

/** A dependency version that points at the repository itself or another private place, never a public registry. */
const PRIVATE_SPEC = /^(?:workspace:|file:|link:|portal:|git\+|git:|github:|gitlab:|bitbucket:|https?:|ssh:|\.{0,2}\/)/;

/**
 * The public dependency names a manifest lists. Not its own name, no workspace, file, link or git dependency, and no
 * package scoped to the repository's owner (`@owner/…`). Malformed text lists nothing.
 */
export function manifestDependencies(file: string, text: string, owner = ''): string[] {
  const base = file.split('/').pop() ?? file;
  const names: string[] = [];
  const scoped = owner ? `@${lower(owner)}/` : undefined;
  const add = (name: string, spec = '') => {
    const clean = name.trim();
    if (!clean || clean.length > 214 || PRIVATE_SPEC.test(spec.trim())) return;
    if (scoped && lower(clean).startsWith(scoped)) return;
    names.push(clean);
  };
  try {
    if (base === 'package.json' || base === 'composer.json') {
      const data = JSON.parse(text) as Record<string, unknown>;
      const fields =
        base === 'package.json'
          ? ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
          : ['require', 'require-dev'];
      for (const field of fields) {
        const map = data[field];
        if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
        for (const [name, spec] of Object.entries(map as Record<string, unknown>))
          add(name, typeof spec === 'string' ? spec : '');
      }
    } else if (/^requirements.*\.txt$/.test(base)) {
      for (const line of text.split('\n')) {
        const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line.replace(/#.*/, ''));
        if (match && !/^\s*-/.test(line) && !/@\s*(?:git\+|file:|https?:)/.test(line)) add(match[1]);
      }
    } else if (base === 'pyproject.toml') {
      // PEP 621 dependency strings, and Poetry's dependency tables.
      for (const match of text.matchAll(/^\s*"([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*[<>=!~;"]/gm))
        add(match[1]);
      for (const table of text.matchAll(
        /^\[tool\.poetry\.(?:dev-)?(?:group\.[\w-]+\.)?dependencies\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm
      ))
        for (const line of table[1].matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.*)$/gm))
          if (line[1] !== 'python' && !/\b(?:path|git)\s*=/.test(line[2])) add(line[1]);
    } else if (base === 'go.mod') {
      for (const match of text.matchAll(/^\s*(?:require\s+)?([a-z0-9.-]+\.[a-z]{2,}\/[\w./-]+)\s+v\d/gm)) add(match[1]);
    } else if (base === 'Cargo.toml') {
      for (const table of text.matchAll(
        /^\[(?:[\w.-]+\.)?(?:dev-|build-)?dependencies\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm
      ))
        for (const line of table[1].matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/gm))
          if (!/\b(?:path|git)\s*=/.test(line[2])) add(line[1]);
    } else if (base === 'Gemfile') {
      for (const match of text.matchAll(/^\s*gem\s+['"]([\w.-]+)['"](.*)$/gm))
        if (!/\b(?:path|git|github):/.test(match[2])) add(match[1]);
    }
  } catch {
    return [];
  }
  return [...new Set(names)];
}

/** The manifests that may list a PR's dependencies: at the root and in every folder above a touched file. */
export function manifestCandidates(touchedPaths: readonly string[], limit = 40): string[] {
  const dirs = new Set<string>(['']);
  for (const file of touchedPaths) {
    const parts = file.split('/').slice(0, -1);
    for (let depth = 1; depth <= parts.length && dirs.size < limit; depth++) dirs.add(parts.slice(0, depth).join('/'));
  }
  return [...dirs].flatMap((dir) => MANIFEST_FILES.map((name) => (dir ? `${dir}/${name}` : name)));
}
