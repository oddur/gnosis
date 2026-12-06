// ?conflict-fixture: the Conflicts view (components/ConflictWorkspace.tsx) with canned conflicts, for layout and clarity
// audits and the browser checks that guard them. It needs no repository: the conflict service is a stand-in that keeps
// one session in memory, as the main process would, and the workspace gets it through the same `conflictResolution`
// bridge call the app uses. The verdicts are the ones the main process would save (src/conflict-checks.ts), keyed to
// the draft, so the buckets are the same on every run; once you change a file, the view checks it again itself.
//
// PR #120 (klang/engine, "Bound retry delays") conflicts with main in six files:
// - src/retry/backoff.ts: one conflict Merged (structural merge, checks passed) and one to Decide.
// - src/config/defaults.ts: a proposal in Check (both sides' additions; the checks could not prove it).
// - src/server/router.ts: a long file (about 600 lines) with three conflicts far apart, all to Decide.
// - src/billing/invoice.ts: a whole-file proposal (main renamed a function the PR edited), in Check.
// - src/api/client.ts: renamed on one side and edited on the other; it needs a local merge tool.
// - docs/retry.md: decided and marked reviewed.
//
// ?conflict-fixture opens the view at once; ?conflict-fixture=empty opens a session whose conflicts are all reviewed,
// and ?conflict-fixture=error one whose preparation fails. Calls are kept in `window.conflictCalls`; nothing is pushed.
import { createTwoFilesPatch } from 'diff';
import { parsePatchFiles } from '@pierre/diffs';
import type { ConflictFile, ConflictProposal, ConflictRequest, ConflictSession } from '../../lib/conflict-resolution';
import { MOVED_UNCHECKED, SAME_LINES, preparedDraft, type Verdict } from '../../lib/conflict-verify';
import { disabledLanguages, verdictKey } from '../../lib/conflict-verdict-key';
import { currentCodeIntelligence } from '../../lib/use-syntax-contents';

export const CONFLICT_FIXTURE_URL = 'https://github.com/klang/engine/pull/120';
const HEAD = 'feature/retry';
const BASE = 'main';

/** A conflict: the ancestor's text and each side's, each ending in a line break. */
interface Hunk {
  base: string;
  ours: string;
  theirs: string;
}
type Part = string | Hunk;

/** The three versions and Git's merge (diff3 markers) of a file made of shared text and conflicts. */
function versions(parts: Part[]) {
  const pick = (side: keyof Hunk) => parts.map((p) => (typeof p === 'string' ? p : p[side])).join('');
  const original = parts
    .map((p) =>
      typeof p === 'string'
        ? p
        : `<<<<<<< ${HEAD}\n${p.ours}||||||| ancestor\n${p.base}=======\n${p.theirs}>>>>>>> ${BASE}\n`
    )
    .join('');
  return { base: pick('base'), ours: pick('ours'), theirs: pick('theirs'), original };
}

function textFile(path: string, parts: Part[], extra: Partial<ConflictFile> = {}): ConflictFile {
  const v = versions(parts);
  return { path, mode: '100644', ...v, result: v.original, resolved: false, source: 'manual', ...extra };
}

/** The draft as preparation leaves it, with the verdict the main process saved for it (keyed to that draft). */
function prepared(file: ConflictFile, verdict: Verdict): ConflictFile {
  const next: ConflictFile = { ...file, result: file.wholeFile ? file.original : preparedDraft(file, verdict) };
  next.verdict = { key: verdictKey(next, disabledLanguages(currentCodeIntelligence())), verdict };
  if (next.proposals?.some((p) => p?.source === 'mergiraf') || next.wholeFile) next.structuralRan = true;
  return next;
}

const backoff = (): ConflictFile => {
  const merged: ConflictProposal = {
    source: 'mergiraf',
    text: '  const delay = Math.max(MIN_DELAY_MS, Math.min(attempt * 200, MAX_DELAY_MS));\n  return delay + jitter(delay);\n',
  };
  return prepared(
    textFile(
      'src/retry/backoff.ts',
      [
        "import { jitter } from './jitter';\n\nexport const MIN_DELAY_MS = 100;\nexport const MAX_DELAY_MS = 5000;\n\n/** How long to wait before the next attempt. */\nexport function retryDelay(attempt: number): number {\n",
        {
          base: '  return attempt * 200;\n',
          ours: '  return Math.min(attempt * 200, MAX_DELAY_MS);\n',
          theirs: '  const delay = Math.max(MIN_DELAY_MS, attempt * 200);\n  return delay + jitter(delay);\n',
        },
        '}\n\n/** How many times a request is tried before it fails. */\n',
        {
          base: 'export const retries = 4;\n',
          ours: 'export const retries = 5;\n',
          theirs: 'export const retries = 3;\n',
        },
        '\nexport function shouldRetry(status: number, attempt: number): boolean {\n  return attempt < retries && (status === 429 || status >= 500);\n}\n',
      ],
      { proposals: [merged, null], source: 'mergiraf' }
    ),
    {
      merged: false,
      note: 'Structural merge combined both sides, and the result parses.',
      blocks: [{ merged: true, note: 'Structural merge combined both sides, and the result parses.' }, undefined],
    }
  );
};

const defaults = (): ConflictFile => {
  const union: ConflictProposal = {
    source: 'union',
    text: "  retryBudgetMs: 30_000,\n  retryOn: ['ECONNRESET', 'ETIMEDOUT'],\n  circuitBreaker: { threshold: 5, coolDownMs: 10_000 },\n",
  };
  return prepared(
    textFile(
      'src/config/defaults.ts',
      [
        "import type { ClientConfig } from './types';\n\nexport const defaults: ClientConfig = {\n  baseUrl: 'https://api.klang.dev',\n  timeoutMs: 10_000,\n",
        {
          base: '',
          ours: "  retryBudgetMs: 30_000,\n  retryOn: ['ECONNRESET', 'ETIMEDOUT'],\n",
          theirs: '  circuitBreaker: { threshold: 5, coolDownMs: 10_000 },\n',
        },
        "  userAgent: 'klang-engine',\n};\n",
      ],
      { proposals: [union] }
    ),
    { merged: false, note: SAME_LINES }
  );
};

/** About 600 lines: three conflicts far apart, so the view scrolls and the minimap has work to do. */
const router = (): ConflictFile => {
  const handlers = (from: number, to: number) =>
    Array.from(
      { length: to - from },
      (_, k) =>
        `\nexport function handle${from + k}(req: Request, res: Response): void {\n  const id = req.params.id ?? 'route-${from + k}';\n  log.debug('route ${from + k}', { id });\n  res.status(200).json({ id, route: ${from + k} });\n}\n`
    ).join('');
  return textFile('src/server/router.ts', [
    "import type { Request, Response } from 'express';\nimport { log } from '../log';\nimport { retryDelay } from '../retry/backoff';\n\n",
    {
      base: 'const ROUTE_TIMEOUT_MS = 2000;\n',
      ours: 'const ROUTE_TIMEOUT_MS = retryDelay(3);\n',
      theirs: 'const ROUTE_TIMEOUT_MS = 2500; // main: slower upstream since the region move\n',
    },
    handlers(1, 48),
    {
      base: "export const routes = ['/v1/orders', '/v1/invoices'];\n",
      ours: "export const routes = ['/v1/orders', '/v1/invoices', '/v1/retries'];\n",
      theirs: "export const routes = ['/v2/orders', '/v2/invoices'];\n",
    },
    handlers(48, 96) + '\nexport function overloaded(_req: Request, res: Response): void {\n',
    {
      base: '  res.status(503).end();\n',
      ours: "  res.set('Retry-After', String(Math.ceil(retryDelay(1) / 1000)));\n  res.status(503).end();\n",
      theirs: "  log.warn('router overloaded');\n  res.status(503).json({ error: 'overloaded' });\n",
    },
    '}\n',
  ]);
};

const invoice = (): ConflictFile => {
  const parts: Part[] = [
    "import type { Line } from './types';\n\n",
    {
      base: '/** The invoice total, in cents. */\nexport function orderTotal(lines: Line[]): number {\n  return lines.reduce((sum, l) => sum + l.price * l.quantity, 0);\n}\n',
      ours: '/** The invoice total, in cents, with tax. */\nexport function orderTotal(lines: Line[], taxRate = 0): number {\n  const net = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);\n  return Math.round(net * (1 + taxRate));\n}\n',
      theirs:
        '/** The invoice total, in cents. */\nexport function invoiceTotal(lines: Line[]): number {\n  return lines.reduce((sum, l) => sum + l.price * l.quantity, 0);\n}\n',
    },
  ];
  const f = textFile('src/billing/invoice.ts', parts);
  const wholeFile: ConflictProposal = {
    source: 'moved',
    text: "import type { Line } from './types';\n\n/** The invoice total, in cents, with tax. */\nexport function invoiceTotal(lines: Line[], taxRate = 0): number {\n  const net = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);\n  return Math.round(net * (1 + taxRate));\n}\n",
    note: 'Main renamed orderTotal to invoiceTotal, and the PR edited it.',
  };
  // The note verifyWholeFile (lib/conflict-verify.ts) writes for a moved proposal that passed: the proposal's own note
  // leads it, so the card shows the note once, from the verdict.
  return prepared(
    { ...f, wholeFile },
    {
      merged: false,
      passed: true,
      note: `${wholeFile.note} The proposal applies the edit at the new place. It parses and keeps every change from both sides. ${MOVED_UNCHECKED}`,
    }
  );
};

const client = (): ConflictFile => ({
  path: 'src/api/client.ts',
  mode: '100644',
  base: '',
  ours: '',
  theirs: '',
  original: '',
  result: '',
  resolved: false,
  source: 'manual',
  unsupported: 'This is a rename, deletion, binary, or file-mode conflict. Resolve it with a local merge tool.',
});

const docs = (): ConflictFile => {
  const f = textFile('docs/retry.md', [
    '# Retries\n\n',
    {
      base: 'Requests are retried four times.\n',
      ours: 'Requests are retried five times, with delays capped at 5 seconds.\n',
      theirs: 'Requests are retried three times, with jitter.\n',
    },
    '\nSee `src/retry/backoff.ts`.\n',
  ]);
  return { ...f, result: f.ours, resolved: true, picks: ['ours'] };
};

function session(mode: string): ConflictSession {
  const files = mode === 'empty' ? [{ ...docs() }] : [backoff(), defaults(), router(), invoice(), client(), docs()];
  return {
    id: 'c'.repeat(64),
    account: 'oddur',
    url: CONFLICT_FIXTURE_URL,
    title: 'Bound retry delays',
    headRepo: 'klang/engine',
    baseRepo: 'klang/engine',
    headBranch: HEAD,
    baseBranch: BASE,
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    tree: 'd'.repeat(40),
    version: 1,
    status: 'editing',
    preparation: 'conflicts',
    files,
  };
}

/** The stand-in conflict service: open, save, resolve, preview and discard, in memory. Publish is refused. */
export function conflictFixtureMocks(mode: string) {
  const w = window as unknown as { conflictFixture?: ConflictSession; conflictCalls: ConflictRequest[] };
  w.conflictCalls = [];
  const current = () => (w.conflictFixture ??= session(mode));
  const reply = (s: ConflictSession) => ({ session: structuredClone(s) });
  const handle = (req: ConflictRequest) => {
    w.conflictCalls.push(req);
    if (mode === 'error' && req.kind === 'open')
      throw new Error(
        'Git could not prepare the merge: the PR’s head commit is not on GitHub yet. Try again in a minute.'
      );
    const s = current();
    if (req.kind === 'open') return reply(s);
    if (req.kind === 'save') {
      const f = s.files.find((x) => x.path === req.path);
      if (!f) throw new Error('This file is no longer in the merge, so your edit wasn’t saved.');
      if (f.result !== req.contents) f.source = 'manual';
      f.result = req.contents;
      f.resolved = req.resolved;
      if (req.picks) f.picks = req.picks.some(Boolean) ? req.picks : undefined;
      if (req.edits) f.edits = req.edits.some(Boolean) ? req.edits : undefined;
    } else if (req.kind === 'resolve' && req.engine === 'whole-file') {
      const f = s.files.find((x) => x.path === req.path);
      if (!f?.wholeFile) throw new Error('This file has no whole-file proposal.');
      f.result = f.resolverText = f.wholeFile.text;
      f.resolved = false;
    } else if (req.kind === 'preview') {
      const patch = s.files
        .filter((f) => !f.unsupported)
        .map((f) => {
          // createTwoFilesPatch starts with an Index line; a Git patch starts with its diff line.
          const [, , ...body] = createTwoFilesPatch(`a/${f.path}`, `b/${f.path}`, f.ours, f.result).split('\n');
          return `diff --git a/${f.path} b/${f.path}\n${body.join('\n')}`;
        })
        .join('');
      s.version++;
      return {
        ...reply(s),
        preview: { token: 'fixture', patch, validation: '', files: parsePatchFiles(patch).flatMap((p) => p.files) },
      };
    } else if (req.kind === 'publish') {
      throw new Error('The conflict fixture never pushes.');
    } else if (req.kind === 'discard') {
      w.conflictFixture = session(mode);
      return reply(w.conflictFixture);
    }
    s.version++;
    return reply(s);
  };
  return {
    // As the bridge does, a refusal arrives as a rejected promise.
    conflictResolution: (req: ConflictRequest) => Promise.resolve(req).then(handle),
    conflictDraft: () => Promise.resolve(structuredClone(current())),
  };
}

/** Opens the Conflicts view for the fixture PR once the app listens for it. */
export function openConflictFixture() {
  window.dispatchEvent(new CustomEvent('gnosis-resolve-conflicts', { detail: CONFLICT_FIXTURE_URL }));
}
