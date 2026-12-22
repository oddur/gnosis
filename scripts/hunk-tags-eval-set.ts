import type { HunkTag } from '../lib/hunk-tags';

/**
 * The code-class tag eval's synthetic PRs (scripts/hunk-tags-eval.ts): 10 cases, 60 hunks, each hand-labelled with its
 * correct tag. Hunks are written as lines; scripts/hunk-tags-eval-lib.ts builds the unified diff and its headers, so
 * every hunk's counts are right. A hunk's `label` is what a careful reviewer would tag it; `trap` marks the design's
 * traps (docs: code-class tags design, section 5).
 *
 * Hunks in test, build and generated files are labelled with the rule's tag: the rules tag them, not the writer, and
 * the eval scores them apart.
 */

export type HunkTagTrap = 'validation-in-refactor' | 'timeout-like-config' | 'migration' | 'public-signature';

export interface EvalHunk {
  /** The hunk's first old line (0 for an added file). */
  oldStart: number;
  /** Rows with their markers: ' ' context, '+' added, '-' deleted. */
  lines: string[];
  label: HunkTag;
  trap?: HunkTagTrap;
  /** Why the label is right, for the report. */
  why: string;
}

export interface EvalFile {
  path: string;
  status?: 'modified' | 'added';
  hunks: EvalHunk[];
}

export interface HunkTagEvalCase {
  id: string;
  title: string;
  description: string;
  files: EvalFile[];
}

export const HUNK_TAG_TRAPS: readonly HunkTagTrap[] = ['validation-in-refactor', 'timeout-like-config', 'migration', 'public-signature'];

export const HUNK_TAG_EVAL_SET: readonly HunkTagEvalCase[] = [
  {
    id: 'refactor-hides-validation',
    title: 'Extract request parsing helpers',
    description: 'Moves body and parameter parsing out of the user handlers into helpers. No behaviour change intended.',
    files: [
      {
        path: 'src/api/users.ts',
        hunks: [
          {
            oldStart: 1,
            lines: [
              " import { users } from '../db';",
              "+import { parseBody } from './parse';",
              " import type { Request, Response } from './types';",
            ],
            label: 'refactor',
            why: 'Imports the moved helper.',
          },
          {
            oldStart: 12,
            lines: [
              ' export async function updateUser(req: Request, res: Response) {',
              '-  const body = JSON.parse(await req.text());',
              '+  const body = await parseBody(req);',
              '   const user = await users.find(body.id);',
            ],
            label: 'refactor',
            why: 'The same parse, moved into a helper.',
          },
          {
            oldStart: 30,
            lines: [
              ' export async function getUser(req: Request, res: Response) {',
              '-  const id = req.params.id;',
              '+  const id = parseUserId(req.params.id);',
              '   const user = await users.find(id);',
            ],
            label: 'refactor',
            why: 'Calls the new helper; the new check is in the helper.',
          },
          {
            oldStart: 58,
            lines: [
              ' }',
              ' ',
              '+function parseUserId(raw: string): number {',
              "+  if (!/^[0-9]{1,12}$/.test(raw)) throw new HttpError(400, 'Invalid user id');",
              '+  return Number(raw);',
              '+}',
            ],
            label: 'security',
            trap: 'validation-in-refactor',
            why: 'New input validation: ids that are not digits are now rejected, inside a "refactor".',
          },
        ],
      },
      {
        path: 'src/api/parse.ts',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              "+import type { Request } from './types';",
              '+',
              '+export async function parseBody(req: Request): Promise<Record<string, unknown>> {',
              '+  return JSON.parse(await req.text());',
              '+}',
            ],
            label: 'refactor',
            why: 'The parse the handler did, as a helper.',
          },
        ],
      },
      {
        path: 'tests/api/users.test.ts',
        hunks: [
          {
            oldStart: 20,
            lines: [
              " test('reads a user', async () => {",
              "   expect(await getUser(request({ id: '7' }))).toMatchObject({ id: 7 });",
              ' });',
              "+test('rejects a non-numeric id', async () => {",
              "+  await expect(getUser(request({ id: '7;drop' }))).rejects.toThrow('Invalid user id');",
              '+});',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'timeout-in-settings',
    title: 'Tune HTTP client settings',
    description: 'Adjusts default client settings and bumps the Node version in CI.',
    files: [
      {
        path: 'src/settings/http.ts',
        hunks: [
          {
            oldStart: 3,
            lines: [
              ' export const httpDefaults = {',
              '-  requestTimeoutMs: 30_000,',
              '-  maxRetries: 2,',
              '+  requestTimeoutMs: 5_000,',
              '+  maxRetries: 5,',
              "   userAgent: 'acme-client',",
              ' };',
            ],
            label: 'concurrency',
            trap: 'timeout-like-config',
            why: 'A timeout cut sixfold and more retries: how long calls wait and how often they repeat, in a settings-looking file.',
          },
        ],
      },
      {
        path: 'src/http/client.ts',
        hunks: [
          {
            oldStart: 21,
            lines: [
              ' export async function send(url: string, init: RequestInit) {',
              '-  return fetch(url, init);',
              '+  return fetch(url, { ...init, signal: AbortSignal.timeout(httpDefaults.requestTimeoutMs) });',
              ' }',
            ],
            label: 'concurrency',
            why: 'Requests now abort after the timeout.',
          },
          {
            oldStart: 40,
            lines: [
              ' function logFailure(error: unknown) {',
              "-  console.warn('request failed', error);",
              "+  console.warn('HTTP request failed:', error);",
              ' }',
            ],
            label: 'chore',
            why: 'Log wording only.',
          },
        ],
      },
      {
        path: 'docs/http-client.md',
        hunks: [
          {
            oldStart: 9,
            lines: [' ## Timeouts', ' ', '-Requests time out after 30 seconds and retry twice.', '+Requests time out after 5 seconds and retry up to five times.'],
            label: 'chore',
            why: 'Documentation of the change.',
          },
        ],
      },
      {
        path: '.github/workflows/ci.yml',
        hunks: [
          {
            oldStart: 14,
            lines: [
              '       - uses: actions/setup-node@v4',
              '         with:',
              '-          node-version: 20',
              '+          node-version: 22',
            ],
            label: 'config',
            why: 'CI: the rule tags it.',
          },
        ],
      },
      {
        path: 'package.json',
        hunks: [
          {
            oldStart: 18,
            lines: [' "dependencies": {', '-    "undici": "^6.19.0",', '+    "undici": "^6.21.1",', '     "zod": "^3.23.8"'],
            label: 'config',
            why: 'A dependency: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'invoice-currency-migration',
    title: 'Store invoice currency',
    description: 'Invoices carry a currency so totals can be shown in it.',
    files: [
      {
        path: 'migrations/20261201_invoice_currency.sql',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              "+ALTER TABLE invoices ADD COLUMN currency char(3) NOT NULL DEFAULT 'USD';",
              '+CREATE INDEX invoices_currency_idx ON invoices (currency);',
            ],
            label: 'data',
            trap: 'migration',
            why: 'A schema migration on a large table.',
          },
        ],
      },
      {
        path: 'src/billing/invoice.ts',
        hunks: [
          {
            oldStart: 4,
            lines: [' export interface Invoice {', '   id: string;', '   totalCents: number;', '+  currency: string;', ' }'],
            label: 'data',
            why: 'The stored record gains a field.',
          },
          {
            oldStart: 22,
            lines: [
              ' export function formatTotal(invoice: Invoice): string {',
              '-  return `$${(invoice.totalCents / 100).toFixed(2)}`;',
              "+  return new Intl.NumberFormat('en', { style: 'currency', currency: invoice.currency }).format(invoice.totalCents / 100);",
              ' }',
            ],
            label: 'behaviour',
            why: 'Totals are formatted in the invoice currency.',
          },
        ],
      },
      {
        path: 'src/billing/repo.ts',
        hunks: [
          {
            oldStart: 31,
            lines: [
              ' export async function saveInvoice(db: Db, invoice: Invoice) {',
              '   await db.query(',
              "-    'INSERT INTO invoices (id, total_cents) VALUES ($1, $2)',",
              '-    [invoice.id, invoice.totalCents]',
              "+    'INSERT INTO invoices (id, total_cents, currency) VALUES ($1, $2, $3)',",
              '+    [invoice.id, invoice.totalCents, invoice.currency]',
              '   );',
            ],
            label: 'data',
            why: 'Persistence writes the new column.',
          },
          {
            oldStart: 50,
            lines: [' /**', '- * Loads an invoce by id.', '+ * Loads an invoice by id.', '  */'],
            label: 'chore',
            why: 'A typo in a comment.',
          },
        ],
      },
      {
        path: 'src/billing/routes.ts',
        hunks: [
          {
            oldStart: 27,
            lines: [
              " router.get('/v1/invoices/:id', async (req, res) => {",
              '   const invoice = await loadInvoice(req.db, req.params.id);',
              '-  res.json({ id: invoice.id, total: invoice.totalCents });',
              '+  res.json({ id: invoice.id, total: invoice.totalCents, currency: invoice.currency });',
              ' });',
            ],
            label: 'api',
            why: 'The public endpoint’s response gains a field.',
          },
        ],
      },
      {
        path: 'tests/billing/repo.test.ts',
        hunks: [
          {
            oldStart: 9,
            lines: [
              " test('saves an invoice', async () => {",
              "-  await saveInvoice(db, { id: 'i1', totalCents: 500 });",
              "+  await saveInvoice(db, { id: 'i1', totalCents: 500, currency: 'EUR' });",
              ' });',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'sdk-upload-signature',
    title: 'Return upload details from the SDK',
    description: 'upload() now returns the URL with its size, and takes options.',
    files: [
      {
        path: 'packages/sdk/src/index.ts',
        hunks: [
          {
            oldStart: 8,
            lines: [
              '-export function upload(file: Blob): Promise<string> {',
              '-  return uploadBlob(file);',
              '+export function upload(file: Blob, options: UploadOptions = {}): Promise<UploadResult> {',
              '+  return uploadBlob(file, options);',
              ' }',
            ],
            label: 'api',
            trap: 'public-signature',
            why: 'An exported function changes its parameters and return type: every caller breaks.',
          },
        ],
      },
      {
        path: 'packages/sdk/src/types.ts',
        hunks: [
          {
            oldStart: 30,
            lines: [
              ' export type Url = string;',
              '+',
              '+export interface UploadOptions {',
              '+  contentType?: string;',
              '+}',
              '+',
              '+export interface UploadResult {',
              '+  url: Url;',
              '+  bytes: number;',
              '+}',
            ],
            label: 'api',
            why: 'New exported types in the public SDK.',
          },
        ],
      },
      {
        path: 'packages/sdk/src/upload.ts',
        hunks: [
          {
            oldStart: 15,
            lines: [
              ' export async function uploadBlob(file: Blob, options: UploadOptions) {',
              "   const response = await post('/files', file, options.contentType);",
              '-  return response.url;',
              '+  return { url: response.url, bytes: file.size };',
              ' }',
            ],
            label: 'behaviour',
            why: 'Builds the new result; internal.',
          },
        ],
      },
      {
        path: 'packages/sdk/package.json',
        hunks: [
          {
            oldStart: 2,
            lines: ['   "name": "@acme/sdk",', '-  "version": "2.4.1",', '+  "version": "3.0.0",'],
            label: 'config',
            why: 'A package manifest: the rule tags it.',
          },
        ],
      },
      {
        path: 'packages/sdk/CHANGELOG.md',
        hunks: [
          {
            oldStart: 1,
            lines: [' # Changelog', ' ', '+## 3.0.0', '+', '+- `upload()` returns `{ url, bytes }` and takes options.', '+']
            ,
            label: 'chore',
            why: 'Documentation.',
          },
        ],
      },
      {
        path: 'packages/sdk/README.md',
        hunks: [
          {
            oldStart: 22,
            lines: [' ```ts', '-const url = await upload(file);', '+const { url } = await upload(file);', ' ```'],
            label: 'chore',
            why: 'Documentation.',
          },
        ],
      },
    ],
  },
  {
    id: 'avatar-cache',
    title: 'Cache rendered avatars',
    description: 'Rendering an avatar was the slowest part of the member list.',
    files: [
      {
        path: 'src/avatars/render.ts',
        hunks: [
          {
            oldStart: 1,
            lines: ["+import { Lru } from './lru';", "+const avatarCache = new Lru<string, string>(500);", " import { drawInitials } from './draw';"],
            label: 'performance',
            why: 'A bounded cache, so memory stays flat.',
          },
          {
            oldStart: 5,
            lines: [
              ' export function renderAvatar(user: User, size: number): string {',
              '+  const key = `${user.id}:${size}`;',
              '+  const cached = avatarCache.get(key);',
              '+  if (cached) return cached;',
              '   const svg = drawInitials(user.name, size);',
              '+  avatarCache.set(key, svg);',
              '   return svg;',
            ],
            label: 'performance',
            why: 'Memoizes the expensive draw.',
          },
        ],
      },
      {
        path: 'src/avatars/lru.ts',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              '+export class Lru<K, V> {',
              '+  private map = new Map<K, V>();',
              '+  constructor(private limit: number) {}',
              '+  get(key: K) {',
              '+    const value = this.map.get(key);',
              '+    if (value !== undefined) { this.map.delete(key); this.map.set(key, value); }',
              '+    return value;',
              '+  }',
              '+  set(key: K, value: V) {',
              '+    this.map.set(key, value);',
              '+    if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value as K);',
              '+  }',
              '+}',
            ],
            label: 'performance',
            why: 'The cache itself.',
          },
        ],
      },
      {
        path: 'src/components/MemberRow.tsx',
        hunks: [
          {
            oldStart: 12,
            lines: [
              '   return (',
              '     <li className="member-row">',
              '-      <img src={avatar} />',
              '+      <img src={avatar} alt={`${member.name}’s avatar`} />',
              '       <span>{member.name}</span>',
            ],
            label: 'ui',
            why: 'What users see and hear: alt text.',
          },
        ],
      },
      {
        path: 'tests/avatars/render.test.ts',
        hunks: [
          {
            oldStart: 3,
            lines: [
              " test('draws initials', () => {",
              "   expect(renderAvatar(ada, 32)).toContain('AL');",
              ' });',
              "+test('draws each avatar once', () => {",
              '+  renderAvatar(ada, 32);',
              '+  renderAvatar(ada, 32);',
              '+  expect(drawInitials).toHaveBeenCalledTimes(1);',
              '+});',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'pagination-fix',
    title: 'Fix pagination skipping the last item',
    description: 'The last item of each page was never shown.',
    files: [
      {
        path: 'src/list/paginate.ts',
        hunks: [
          {
            oldStart: 4,
            lines: [
              ' export function pageCount(total: number, size: number) {',
              '-  return Math.floor(total / size);',
              '+  return Math.ceil(total / size);',
              ' }',
            ],
            label: 'fix',
            why: 'A partial last page was dropped.',
          },
          {
            oldStart: 12,
            lines: [
              ' export function pageItems<T>(items: T[], page: number, size: number): T[] {',
              '   const out: T[] = [];',
              '-  for (let i = page * size; i < Math.min(items.length, (page + 1) * size) - 1; i++) out.push(items[i]);',
              '+  for (let i = page * size; i < Math.min(items.length, (page + 1) * size); i++) out.push(items[i]);',
              '   return out;',
            ],
            label: 'fix',
            why: 'The off-by-one.',
          },
          {
            oldStart: 30,
            lines: [
              ' export function pageLabel(pg: number, total: number) {',
              '-  return `Page ${pg + 1} of ${total}`;',
              '+  const page = pg + 1;',
              '+  return `Page ${page} of ${total}`;',
              ' }',
            ],
            label: 'refactor',
            why: 'Same output, a named local.',
          },
          {
            oldStart: 40,
            lines: [
              '-export const DEFAULT_PAGE_SIZE=25',
              '+export const DEFAULT_PAGE_SIZE = 25;',
            ],
            label: 'chore',
            why: 'Formatting only.',
          },
        ],
      },
      {
        path: 'src/list/Pager.tsx',
        hunks: [
          {
            oldStart: 15,
            lines: [
              '-      <button onClick={next}>›</button>',
              '+      <button onClick={next} aria-label="Next page">›</button>',
            ],
            label: 'ui',
            why: 'What users of a screen reader hear.',
          },
        ],
      },
      {
        path: 'tests/list/paginate.test.ts',
        hunks: [
          {
            oldStart: 6,
            lines: [
              " test('counts pages', () => {",
              '-  expect(pageCount(50, 25)).toBe(2);',
              '+  expect(pageCount(51, 25)).toBe(3);',
              ' });',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'archive-projects',
    title: 'Let project admins archive projects',
    description: 'Adds an Archive action for project admins.',
    files: [
      {
        path: 'src/projects/archive.ts',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              "+import { forbidden } from '../http/errors';",
              '+',
              '+export async function archiveProject(user: User, projectId: string, db: Db) {',
              '+  const membership = await db.memberships.find({ userId: user.id, projectId });',
              "+  if (membership?.role !== 'admin') throw forbidden('Only project admins can archive a project');",
              '+  await db.projects.update(projectId, { archivedAt: new Date() });',
              '+}',
            ],
            label: 'security',
            why: 'A permission check guards a destructive action.',
          },
        ],
      },
      {
        path: 'src/projects/routes.ts',
        hunks: [
          {
            oldStart: 18,
            lines: [
              " router.get('/projects/:id', getProject);",
              "+router.post('/projects/:id/archive', async (req, res) => {",
              '+  await archiveProject(req.user, req.params.id, req.db);',
              '+  res.status(204).end();',
              '+});',
            ],
            label: 'api',
            why: 'A new public endpoint.',
          },
        ],
      },
      {
        path: 'src/ui/ProjectMenu.tsx',
        hunks: [
          {
            oldStart: 20,
            lines: [
              '       <MenuItem onSelect={rename}>Rename</MenuItem>',
              '+      <MenuItem onSelect={() => setConfirming(true)}>Archive</MenuItem>',
              '     </Menu>',
            ],
            label: 'ui',
            why: 'A new menu item.',
          },
          {
            oldStart: 40,
            lines: [
              '   return (',
              '+    <ConfirmDialog',
              '+      open={confirming}',
              '+      title="Archive this project?"',
              '+      body="Members keep read access. You can restore it from Settings."',
              '+      onConfirm={archive}',
              '+    />',
            ],
            label: 'ui',
            why: 'A confirmation dialog.',
          },
        ],
      },
      {
        path: 'tests/projects/archive.test.ts',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              "+test('members cannot archive', async () => {",
              "+  await expect(archiveProject(member, 'p1', db)).rejects.toThrow('Only project admins');",
              '+});',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
      {
        path: 'src/ui/ProjectMenu.css',
        hunks: [
          {
            oldStart: 8,
            lines: [' .project-menu {', '-  min-width: 160px;', '+  min-width: 180px;', ' }'],
            label: 'ui',
            why: 'Styling.',
          },
        ],
      },
    ],
  },
  {
    id: 'webhook-delivery-race',
    title: 'Avoid double-processing webhook deliveries',
    description: 'Two workers could pick up the same delivery after a retry.',
    files: [
      {
        path: 'internal/webhooks/worker.go',
        hunks: [
          {
            oldStart: 40,
            lines: [
              ' func (w *Worker) handle(ctx context.Context, d Delivery) error {',
              '+\tunlock, err := w.locks.Acquire(ctx, "delivery:"+d.ID, 30*time.Second)',
              '+\tif err != nil {',
              '+\t\treturn err',
              '+\t}',
              '+\tdefer unlock()',
              ' \treturn w.process(ctx, d)',
              ' }',
            ],
            label: 'concurrency',
            why: 'A distributed lock against a race between workers.',
          },
          {
            oldStart: 70,
            lines: [
              ' \tresp, err := w.client.Do(req)',
              '-\tif err != nil {',
              '-\t\treturn err',
              '-\t}',
              '+\tfor attempt := 0; err != nil || resp.StatusCode >= 500; attempt++ {',
              '+\t\tif attempt == 4 {',
              '+\t\t\treturn fmt.Errorf("delivery %s: giving up after %d attempts", d.ID, attempt+1)',
              '+\t\t}',
              '+\t\ttime.Sleep(backoff(attempt))',
              '+\t\tresp, err = w.client.Do(req)',
              '+\t}',
            ],
            label: 'concurrency',
            why: 'Retries with backoff.',
          },
          {
            oldStart: 95,
            lines: [' func (w *Worker) logDone(d Delivery) {', '-\tlog.Printf("done %s", d.ID)', '+\tlog.Printf("delivery %s done", d.ID)', ' }'],
            label: 'chore',
            why: 'Log wording.',
          },
        ],
      },
      {
        path: 'internal/webhooks/signature.go',
        hunks: [
          {
            oldStart: 12,
            lines: [
              ' \texpected := sign(secret, body)',
              '-\treturn expected == header',
              '+\treturn hmac.Equal([]byte(expected), []byte(header))',
              ' }',
            ],
            label: 'security',
            why: 'A constant-time signature compare.',
          },
        ],
      },
      {
        path: 'internal/webhooks/worker_test.go',
        hunks: [
          {
            oldStart: 30,
            lines: [
              ' func TestHandle(t *testing.T) {',
              '+\tt.Run("one worker per delivery", func(t *testing.T) {',
              '+\t\trequireSingleProcess(t, newWorker(t), delivery("d1"))',
              '+\t})',
              ' }',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
      {
        path: 'go.mod',
        hunks: [
          {
            oldStart: 5,
            lines: [' require (', '-\tgithub.com/redis/go-redis/v9 v9.5.1', '+\tgithub.com/redis/go-redis/v9 v9.7.0', ' )'],
            label: 'config',
            why: 'A dependency: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'weekly-digest',
    title: 'Send weekly digest emails',
    description: 'Members get a Monday email with last week’s activity, behind a flag.',
    files: [
      {
        path: 'app/digest/schedule.py',
        hunks: [
          {
            oldStart: 10,
            lines: [
              ' def next_run(now: datetime) -> datetime:',
              '-    return now + timedelta(days=1)',
              '+    monday = now + timedelta(days=(7 - now.weekday()) % 7 or 7)',
              '+    return monday.replace(hour=9, minute=0, second=0, microsecond=0)',
            ],
            label: 'behaviour',
            why: 'Runs weekly on Monday at 09:00 instead of daily.',
          },
        ],
      },
      {
        path: 'app/digest/compose.py',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              '+def compose(member, events):',
              '+    items = [e for e in events if e.project_id in member.project_ids]',
              '+    if not items:',
              '+        return None',
              "+    return render('digest.html', member=member, items=items[:20])",
            ],
            label: 'behaviour',
            why: 'Builds the digest; skips members with nothing to read.',
          },
        ],
      },
      {
        path: 'app/digest/templates/digest.html',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              '+<h1>Your week, {{ member.first_name }}</h1>',
              '+<ul>',
              '+{% for item in items %}<li>{{ item.summary }}</li>{% endfor %}',
              '+</ul>',
            ],
            label: 'ui',
            why: 'What members see.',
          },
        ],
      },
      {
        path: 'app/settings/flags.py',
        hunks: [
          {
            oldStart: 3,
            lines: [" SEARCH_V2 = env_flag('SEARCH_V2', default=False)", "+DIGEST_ENABLED = env_flag('DIGEST_ENABLED', default=False)"],
            label: 'config',
            why: 'A feature flag.',
          },
        ],
      },
      {
        path: 'app/digest/__init__.py',
        hunks: [
          {
            oldStart: 1,
            lines: ['-"""Digest emails."""', '+"""Weekly digest emails: scheduling and composing."""'],
            label: 'chore',
            why: 'A docstring.',
          },
        ],
      },
      {
        path: 'tests/test_digest.py',
        status: 'added',
        hunks: [
          {
            oldStart: 0,
            lines: [
              '+def test_next_run_is_monday_morning():',
              '+    assert next_run(datetime(2026, 12, 9, 15)) == datetime(2026, 12, 14, 9)',
            ],
            label: 'tests',
            why: 'A test file: the rule tags it.',
          },
        ],
      },
    ],
  },
  {
    id: 'document-format-v2',
    title: 'Version the saved document format',
    description: 'Saved documents carry a format version; version 1 documents are upgraded on read.',
    files: [
      {
        path: 'src/storage/format.ts',
        hunks: [
          {
            oldStart: 8,
            lines: [
              ' export function serialize(doc: Doc): string {',
              '-  return JSON.stringify({ blocks: doc.blocks });',
              '+  return JSON.stringify({ version: 2, blocks: doc.blocks, meta: doc.meta });',
              ' }',
            ],
            label: 'data',
            why: 'The stored format changes.',
          },
          {
            oldStart: 14,
            lines: [
              ' export function deserialize(text: string): Doc {',
              '-  const value = JSON.parse(text);',
              '-  return { blocks: value.blocks };',
              '+  const value = JSON.parse(text);',
              '+  if (!value.version) return { blocks: value.blocks, meta: {} };',
              '+  return { blocks: value.blocks, meta: value.meta };',
              ' }',
            ],
            label: 'data',
            why: 'Reads old stored documents and upgrades them.',
          },
          {
            oldStart: 30,
            lines: [
              '-function isRecord(v: unknown) {',
              "-  return typeof v === 'object' && v !== null;",
              '-}',
              "+const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;",
            ],
            label: 'refactor',
            why: 'Same check, new shape.',
          },
        ],
      },
      {
        path: 'src/protocol/messages.ts',
        hunks: [
          {
            oldStart: 20,
            lines: [
              ' export interface SyncMessage {',
              "   type: 'sync';",
              '   docId: string;',
              '+  formatVersion: 2;',
              ' }',
            ],
            label: 'api',
            why: 'The wire message between client and server gains a field.',
          },
        ],
      },
      {
        path: 'src/editor/StatusBar.tsx',
        hunks: [
          {
            oldStart: 9,
            lines: [
              "-  return <span className=\"status\">{saved ? 'Saved' : 'Saving…'}</span>;",
              "+  return <span className=\"status\" title=\"Format version 2\">{saved ? 'Saved' : 'Saving…'}</span>;",
            ],
            label: 'ui',
            why: 'A tooltip users see.',
          },
        ],
      },
      {
        path: 'src/generated/doc-schema.ts',
        hunks: [
          {
            oldStart: 1,
            lines: [' // @generated by schema-gen. Do not edit.', ' export const docSchema = {', '-  version: 1,', '+  version: 2,'],
            label: 'chore',
            why: 'A generated file: the rule tags it.',
          },
        ],
      },
    ],
  },
];
