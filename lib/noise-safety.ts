/**
 * Safety rules for noise switches (lib/noise-switches.ts): what a diff never hides, whatever the reader switched on.
 * Each rule fails closed: when a rule cannot tell, the change shows.
 *
 * 1. Hidden characters. A change block whose lines hold a bidirectional control or a zero-width character is code,
 *    never quiet (the "Trojan Source" attack hides code in comments and whitespace this way). semantic-noise.ts applies
 *    it to every block, imports included.
 * 2. Security-sensitive files. No block of these files is ever quiet, and none is set aside:
 *    - CI and automation: `.github/workflows/`, `.github/actions/`, `.gitlab-ci.yml`, `.circleci/`, `.buildkite/`,
 *      `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `Jenkinsfile`, `CODEOWNERS`, and `.gitattributes` (it decides
 *      which files read as generated);
 *    - containers: `Dockerfile`, `Containerfile`, `*.dockerfile`;
 *    - package registries: `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.pypirc`, `pip.conf`;
 *    - keys and certificates: `*.pem`, `*.key`, `*.p12`, `*.pfx`;
 *    - auth, crypto and permissions: a folder or file named `auth`, `oauth`, `crypto`, `security`, `permissions`,
 *      `secrets` and the like (`auth.ts`, `src/crypto/`, `permission-checks.py`);
 *    - `package.json` when its change touches an install script (`preinstall`, `install`, `postinstall`, `prepare`).
 * 3. Lockfiles stay open, not set aside, when their change adds a package, changes a registry or source URL, changes an
 *    integrity hash or checksum for the same version, or adds an install script; and when there is no patch to check.
 */

/** Bidirectional controls and zero-width characters. A byte order mark counts, except as a file's first character. */
export const HIDDEN_CHARACTERS = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
export const hasHiddenCharacters = (text: string) => HIDDEN_CHARACTERS.test(text);

const CI = [/^\.github\/workflows\//, /^\.github\/actions\//, /^\.circleci\//, /^\.buildkite\//];
const NAMES = new Map<string, string>([
  ['.gitlab-ci.yml', 'CI configuration'],
  ['azure-pipelines.yml', 'CI configuration'],
  ['bitbucket-pipelines.yml', 'CI configuration'],
  ['jenkinsfile', 'CI configuration'],
  ['codeowners', 'Code owners'],
  ['.gitattributes', 'Git attributes'],
  ['dockerfile', 'Container build'],
  ['containerfile', 'Container build'],
  ['.npmrc', 'Package registry settings'],
  ['.yarnrc', 'Package registry settings'],
  ['.yarnrc.yml', 'Package registry settings'],
  ['.pypirc', 'Package registry settings'],
  ['pip.conf', 'Package registry settings'],
]);
const SENSITIVE_WORD = /^(?:auth|authn|authz|authentication|authorization|oauth|oauth2|crypto|cryptography|security|permission|permissions|secret|secrets|credentials?)(?:$|[-_.])/i;

/** Why a file is security-sensitive, or undefined. */
export function sensitivePath(path: string): string | undefined {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';
  const lower = name.toLowerCase();
  if (CI.some((pattern) => pattern.test(path))) return 'CI workflow';
  const named = NAMES.get(lower);
  if (named) return named;
  if (/^dockerfile\./.test(lower) || lower.endsWith('.dockerfile')) return 'Container build';
  if (/\.(?:pem|key|p12|pfx)$/.test(lower)) return 'Key or certificate';
  if (parts.some((part) => SENSITIVE_WORD.test(part))) return 'Auth, crypto or permissions code';
  return undefined;
}

const INSTALL_SCRIPT = /"(?:preinstall|install|postinstall|prepare|prepublish)"\s*:/;

/** Changed lines of a patch, as `+text` and `-text`, with the change block each is in. */
function changedRows(patch: string): { sign: '+' | '-'; text: string; block: number }[] {
  const rows: { sign: '+' | '-'; text: string; block: number }[] = [];
  let block = 0;
  let open = false;
  for (const line of patch.split('\n')) {
    const sign = line[0];
    if (sign === '+' || sign === '-') {
      if (line.startsWith('+++ ') || line.startsWith('--- ')) continue;
      if (!open) block++;
      open = true;
      rows.push({ sign, text: line.slice(1), block });
    } else open = false;
  }
  return rows;
}

/**
 * Why a change in a file must never be quiet, or undefined: a security-sensitive path, or `package.json` with a change
 * to an install script.
 */
export function sensitiveChange(path: string, changed: readonly string[] | undefined): string | undefined {
  const reason = sensitivePath(path);
  if (reason) return reason;
  if ((path.split('/').at(-1) ?? '').toLowerCase() === 'package.json' && changed?.some((text) => INSTALL_SCRIPT.test(text)))
    return 'Install script in package.json';
  return undefined;
}

// ── Lockfiles ────────────────────────────────────────────────────────────────

export const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'cargo.lock',
  'go.sum',
  'composer.lock',
  'gemfile.lock',
  'poetry.lock',
  'uv.lock',
  'pipfile.lock',
  'pdm.lock',
  'packages.lock.json',
  'pubspec.lock',
  'flake.lock',
  'package.resolved',
  'podfile.lock',
  'mix.lock',
  'gradle.lockfile',
  '.terraform.lock.hcl',
  'module.bazel.lock',
  'paket.lock',
  'renv.lock',
  'vcpkg-lock.json',
  'conda-lock.yml',
  // Julia's resolved environment.
  'manifest.toml',
]);
/** A known lockfile name, or any `*.lockfile` (Gradle's per-configuration locks). */
export const isLockfile = (path: string) => {
  const name = (path.split('/').at(-1) ?? '').toLowerCase();
  return LOCKFILE_NAMES.has(name) || (name.endsWith('.lockfile') && name.length > '.lockfile'.length);
};

const HASH_LINE = /integrity|checksum|sha(?:1|256|384|512)-|h1:|\b[a-f0-9]{40,128}\b/;
const URL_HOST = /\b(?:https?|git\+https?|git\+ssh|ssh):\/\/(?:[^@/\s"']+@)?([^/\s"':]+)/g;
const GIT_SOURCE = /\b(?:git\+|github:|gitlab:|bitbucket:)|\.git(?:#|"|$)/;
const LOCK_INSTALL = /hasInstallScript|requiresBuild:\s*true|"(?:preinstall|install|postinstall)"\s*:/;

/** The package a lockfile line names, for the formats Gnosis knows; undefined for a line that names none. */
function packageName(text: string): string | undefined {
  // package-lock.json: "node_modules/name": {
  let match = /^\s*"(?:[^"]*\/)?node_modules\/((?:@[^/"]+\/)?[^/"]+)"\s*:\s*\{/.exec(text);
  if (match) return match[1];
  // Cargo.lock, uv.lock, poetry.lock, pdm.lock: name = "foo"
  match = /^\s*name\s*=\s*"([^"]+)"/.exec(text);
  if (match) return match[1];
  // composer.lock: "name": "vendor/package"
  match = /^\s*"name"\s*:\s*"([^"]+)"/.exec(text);
  if (match) return match[1];
  // yarn.lock: foo@^1.0.0, foo@^1.1.0:   or   "@scope/foo@npm:^1":
  match = /^"?((?:@[^@\s"/]+\/)?[^@\s",]+)@[^\s]*.*:$/.exec(text);
  if (match && !text.startsWith(' ')) return match[1];
  // pnpm-lock.yaml: /foo@1.0.0:  or  '@scope/foo@1.0.0':  or  foo@1.0.0:
  match = /^\s{2}['"]?\/?((?:@[^@\s'"/]+\/)?[^@\s'"/]+)@[^\s'"]+['"]?:\s*$/.exec(text);
  if (match) return match[1];
  // go.sum: module v1.2.3 h1:…
  match = /^(\S+)\s+v\d[^\s]*\s+h1:/.exec(text);
  if (match) return match[1];
  // Gemfile.lock:     name (1.2.3)
  match = /^\s{4}([A-Za-z0-9_.-]+) \([^)]*\)\s*$/.exec(text);
  if (match) return match[1];
  return undefined;
}

const VERSION_LINE = /^\s*"?version"?\s*[:=]|^\s+version\s+"/;
const GO_SUM = /^(\S+)\s+(v\S+)\s+h1:/;

/**
 * Whether a lockfile's patch changes a hash or checksum for a package whose version did not change. Each hash is read
 * with its package entry: the lines from the entry's name (or header) to the next one, a blank line or a new hunk,
 * changed or not. An entry whose version line, or versioned header, changed too is a normal bump. go.sum keeps the
 * module and version on the hash's own line: the same module and version with another hash is a change.
 */
export function sameVersionHash(patch: string): boolean {
  const entries: { hash: boolean; version: boolean }[] = [];
  let entry = { hash: false, version: false };
  const close = () => {
    entries.push(entry);
    entry = { hash: false, version: false };
  };
  const goRemoved = new Map<string, string>(),
    goAdded = new Map<string, string>();
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      close();
      continue;
    }
    const sign = line[0];
    if (sign !== ' ' && sign !== '+' && sign !== '-') continue;
    if (line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    const text = line.slice(1);
    const go = GO_SUM.exec(text);
    if (go) {
      if (sign !== ' ') (sign === '+' ? goAdded : goRemoved).set(`${go[1]} ${go[2]}`, text);
      continue;
    }
    if (!text.trim()) {
      close();
      continue;
    }
    const header = /^\s*\[\[package\]\]/.test(text) || packageName(text) !== undefined;
    if (header && !/^\s*name\s*=/.test(text)) close();
    if (sign === ' ') continue;
    if (header || VERSION_LINE.test(text)) entry.version = true;
    if (HASH_LINE.test(text)) entry.hash = true;
  }
  close();
  for (const [key, text] of goAdded) if (goRemoved.has(key) && goRemoved.get(key) !== text) return true;
  return entries.some((item) => item.hash && !item.version);
}

/**
 * What in a lockfile's patch must stay open: each reason once, in plain words. Empty when the change is only versions
 * of packages already locked, from the same sources. No patch (GitHub sends none for a very large diff) cannot be
 * checked, so it stays open.
 */
export function lockfileRisks(patch: string | undefined): string[] {
  if (!patch) return ['The diff is too large to check'];
  const rows = changedRows(patch);
  const reasons = new Set<string>();
  const added = rows.filter((row) => row.sign === '+'),
    removed = rows.filter((row) => row.sign === '-');
  if (added.some((row) => LOCK_INSTALL.test(row.text))) reasons.add('Adds an install script');
  const hosts = (list: typeof rows) => new Set(list.flatMap((row) => [...row.text.matchAll(URL_HOST)].map((m) => m[1].toLowerCase())));
  const oldHosts = hosts(removed);
  const newHosts = [...hosts(added)].filter((host) => !oldHosts.has(host));
  if (newHosts.length) reasons.add(`Uses a new source: ${newHosts.slice(0, 3).join(', ')}`);
  if (added.some((row) => GIT_SOURCE.test(row.text)) && !removed.some((row) => GIT_SOURCE.test(row.text))) reasons.add('Adds a Git source');
  const oldNames = new Set(removed.map((row) => packageName(row.text)).filter((name): name is string => !!name));
  const newNames = [...new Set(added.map((row) => packageName(row.text)).filter((name): name is string => !!name))].filter((name) => !oldNames.has(name));
  if (newNames.length) reasons.add(`Adds ${newNames.length === 1 ? 'a package' : `${newNames.length} packages`}: ${newNames.slice(0, 3).join(', ')}${newNames.length > 3 ? '…' : ''}`);
  if (sameVersionHash(patch)) reasons.add('Changes an integrity hash for the same version');
  return [...reasons];
}

/**
 * Whether Lockfiles and generated files sets a file aside: `reason` when it does, `keptOpen` when the file is generated
 * but a safety rule keeps it open. Test snapshots are never set aside: a snapshot update is where a regression shows.
 */
export function setAsideOf(path: string, generated: { value: boolean; reason: string } | undefined, patch: string | undefined): { reason?: string; keptOpen?: string[] } {
  if (!generated?.value) return {};
  if (path.toLowerCase().endsWith('.snap')) return {};
  const sensitive = sensitivePath(path);
  if (sensitive) return { keptOpen: [sensitive] };
  if (isLockfile(path)) {
    const risks = lockfileRisks(patch);
    if (risks.length) return { keptOpen: risks };
  }
  return { reason: generated.reason };
}
