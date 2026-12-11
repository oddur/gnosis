import type { ReviewGuide } from '../../lib/types';
import { groupSubjects, memberPrefix, snapshot, type ReviewMember } from '../../lib/workbench';
import { review as example, slide } from './explainer';
import { withDiagramFixtures } from './explanation-diagrams';
import { createSymbolResolver, type SymbolResolver } from '../../lib/symbol-links';
import { patchDefinitions } from '../../lib/patch-symbols';
import type { SyntaxDefinition } from '../../lib/syntax-scope';
import type { SchemaReport } from '../../lib/schema-diff';

/**
 * A synthetic explanation for Export as HTML (lib/explanation-snapshot-build.ts): a stack of two PRs with an overview,
 * three sections, diagrams of every kind (tests/fixtures/explanation-diagrams.ts), two hunks with unchanged lines
 * between them, excerpts in the narrative and the details, a term, review checks, and lines that must never break the page or hide: a `</script>`, an
 * HTML comment and a bidi override. Private and local data it carries must never reach a snapshot.
 */
export const CODE_MARKER = 'exportFixtureCodeMarker';
export const SCRIPT_BREAKER = '</script><!--<script>';
/** U+202E, the right-to-left override. */
export const BIDI = String.fromCharCode(0x202e);
/** Values the explanation carries that a snapshot must never hold. */
export const PRIVATE_VALUES = [
  '/Users/fixture-reviewer/src/engine',
  'git@github.com:klang/engine.git',
  'https://x-access-token:ghs_fixture@github.com/klang/engine.git',
  'ghp_fixtureToken000000000000000000000',
  'fixture CLAUDE.md instructions',
  'fixture-reviewer@example.com',
];

const date = '2026-10-22T15:30:00Z';
const members: ReviewMember[] = ['Introduce a bounded command queue', 'Route worker commands through the queue'].map((title, i) => ({
  number: 120 + i,
  repo: 'klang/engine',
  headRepo: 'klang/engine',
  baseRepo: 'klang/engine',
  url: `https://github.com/klang/engine/pull/${120 + i}`,
  title,
  description: 'Keep command processing responsive under load.',
  author: 'maya',
  role: 'review-requested',
  baseBranch: i ? `queue-${i - 1}` : 'main',
  headBranch: `queue-${i}`,
  baseSha: `b${i}b${i}b${i}b${i}`,
  headSha: i ? '4f2c9e1a7b3d5f60' : '9a8b7c6d5e4f3a21',
  merged: false,
  state: 'open',
  createdAt: date,
  updatedAt: date,
  labels: [],
  mergeable: true,
  isDraft: false,
  commitCount: 3,
  requestedReviewers: [],
  requestedTeams: [],
  mergeableState: 'clean',
  autoMerge: null,
  milestone: null,
}));

/** The explanation; `prefix` is the stack member's path prefix, as the app saves stack paths. */
export function exportFixtureReview(): ReviewGuide {
  const subject = groupSubjects(members)[0];
  const prefix = memberPrefix(members[1]);
  const queue = `${prefix}src/command-queue.ts`;
  const testPath = `${prefix}${TEST_FILE}`;
  const body = [
    ' export async function dispatch(command) {',
    '-  return worker.run(command);',
    '+  const slot = await queue.acquire();',
    '+  try {',
    '+    return await worker.run(command);',
    '+  } finally {',
    '+    slot.release();',
    '+  }',
    ' }',
  ].join('\n');
  const later = [
    ' export function drain() {',
    `-  const ${CODE_MARKER} = "${SCRIPT_BREAKER}";`,
    `+  const ${CODE_MARKER} = "ok${BIDI}evil";`,
    ' }',
  ].join('\n');
  const base: ReviewGuide = {
    ...example,
    reviewId: 'export-review',
    snapshot: snapshot(subject),
    prUrl: members[1].url,
    prTitle: 'Keep command processing responsive under load',
    author: 'maya',
    headSha: '4f2c9e1a7b3d5f60',
    baseSha: 'b0b0b0b0',
    generatedAt: '2026-11-18T09:00:00Z',
    summary:
      'This stack introduces a bounded command queue and moves worker dispatch onto it. A busy producer can no longer monopolize the worker, and [[slot]] release happens on every path.',
    terms: { slot: { name: 'Queue slot', text: 'Permission to run one command; released when the command ends.', sectionId: 'slide-1' } },
    riskRationale: 'Review the backpressure path.',
    prDescription: `Private description ${PRIVATE_VALUES[3]} by ${PRIVATE_VALUES[5]}`,
    changedFiles: [
      { filename: queue, status: 'modified', additions: 7, deletions: 2 },
      { filename: testPath, status: 'added', additions: 5, deletions: 0 },
    ],
    totalFilesChanged: 2,
    totalLinesChanged: 40,
    projectClaudeContext: { projectInstructions: PRIVATE_VALUES[4], commands: [], agents: [], skills: [] },
    webSources: [{ url: PRIVATE_VALUES[2], title: 'remote' }],
    local: { repo: PRIVATE_VALUES[0], path: PRIVATE_VALUES[0], from: PRIVATE_VALUES[1] } as unknown as ReviewGuide['local'],
    excludedFiles: [PRIVATE_VALUES[0]],
    slides: [
      {
        ...slide,
        title: 'Bound work before it reaches the worker',
        narrative: [
          'The queue puts an explicit limit on pending commands. Producers wait for a [[slot]] before they run.',
          '```excerpt\n' + queue + ':1-3\n```',
          'The slot is released in `finally`, so a failed command lets the next producer continue.',
        ].join('\n\n'),
        // An excerpt in the details too, of a removed line: drawn as the narrative's is, on the base side.
        details: ['Cancellation runs the same `finally` as a failure. Before, dispatch ran the command directly:', '```excerpt\n' + queue + ':-2\n```'].join('\n\n'),
        diffHunks: [
          { filePath: queue, hunkHeader: '@@ -1,3 +1,8 @@', content: body, language: 'typescript', renderedHtml: '<pre class="shiki github-dark"></pre>' },
          { filePath: queue, hunkHeader: '@@ -40,3 +45,3 @@', content: later, language: 'typescript', renderedHtml: '<pre class="shiki github-dark"></pre>' },
        ],
        affectedFiles: [queue],
        // Code-class tags (lib/hunk-tags.ts): the export's chips and its count line.
        hunkTags: { [`${queue}\u0000@@ -1,3 +1,8 @@`]: { tag: 'concurrency', secondary: 'behaviour', source: 'explanation' } },
        inlineExplanations: [{ filePath: queue, line: 4, side: 'RIGHT', code: `return await worker.run(${CODE_MARKER});`, text: 'Awaiting keeps the slot.' }],
        contextSnippets: [`function ${CODE_MARKER}() {}`],
        explainerContext: `const ${CODE_MARKER} = 1;`,
        reviewChecks: [{ text: 'Does cancellation release the slot before the next producer waits?', filePath: queue, startLine: 2 }],
      },
      {
        ...slide,
        id: 'slide-2',
        slideNumber: 2,
        title: 'Adapt batches without changing order',
        // Names of changed symbols: `dispatch` is shown in section 1, `acquire` in no section (its lines on GitHub), and
        // `flush` is changed nowhere (plain code).
        narrative: `The scheduler adjusts batch size using the previous dispatch latency, calls \`dispatch\` once per command and waits in \`acquire\`; \`flush\` is unchanged. Prose that quotes \`${SCRIPT_BREAKER}\` must not end the page.`,
        diffHunks: [],
        affectedFiles: [],
        reviewFocus: 'Check that a slow dispatch only shrinks the next batch.',
      },
      {
        ...slide,
        id: 'slide-3',
        slideNumber: 3,
        title: 'Verify cancellation and recovery',
        slideType: 'test',
        narrative: 'Tests cover queue capacity, worker failures, and cancellation.',
        // A new test that calls the changed functions: ⌘-click on them goes to section 1's code.
        diffHunks: [{ filePath: testPath, hunkHeader: '@@ -0,0 +1,5 @@', content: TEST_BODY, language: 'typescript', renderedHtml: '<pre class="shiki github-dark"></pre>' }],
        affectedFiles: [testPath],
      },
    ],
  };
  return withDiagramFixtures(base, prefix);
}

const TEST_FILE = 'tests/command-queue.test.ts';
const TEST_BODY = ['+test("drain releases every slot", async () => {', '+  await dispatch(command);', '+  drain();', '+  expect(pending()).toBe(0);', '+});'].join('\n');
const QUEUE_PATCH = [
  '@@ -1,3 +1,8 @@',
  ' export async function dispatch(command) {',
  '-  return worker.run(command);',
  '+  const slot = await queue.acquire();',
  '+  try {',
  '+    return await worker.run(command);',
  '+  } finally {',
  '+    slot.release();',
  '+  }',
  ' }',
  '@@ -40,3 +45,3 @@',
  ' export function drain() {',
  '-  return 0;',
  '+  return 1;',
  ' }',
].join('\n');
const BOUNDED_PATCH = ['@@ -10,3 +10,7 @@ export class BoundedQueue {', '   constructor(limit) {}', '+  async acquire() {', '+    return this.slot();', '+  }', '+', ' }'].join('\n');

const definition = (name: string, start: number, end: number): SyntaxDefinition => ({
  kind: 'function',
  name,
  label: `${name}()`,
  crumb: `function ${name}`,
  crumbKeyword: 'function',
  start,
  end,
  signatureEnd: start,
});
/** The queue file's new side, as tree-sitter reads it: `dispatch` at 1–8, `drain` at 45–47. */
export const QUEUE_DEFINITIONS = [definition('dispatch', 1, 8), definition('drain', 45, 47)];
const queueText = Array.from({ length: 47 }, (_, i) =>
  i === 0 ? 'export async function dispatch(command) {' : i === 44 ? 'export function drain() {' : i === 7 || i === 46 ? '}' : ''
).join('\n');

/**
 * What the tab's symbol links resolve against for the fixture (lib/symbol-link-index.ts): the stack's changed files
 * with their patches' definitions, and the outlines the diffs read. Every changed file is known (`complete`).
 */
export function exportFixtureSymbols(): SymbolResolver {
  const url = members[1].url;
  const { headSha } = members[1];
  const files = [
    {
      key: 'src/command-queue.ts',
      url,
      path: 'src/command-queue.ts',
      headSha,
      definitions: patchDefinitions(QUEUE_PATCH, 'src/command-queue.ts'),
      outline: { after: { definitions: QUEUE_DEFINITIONS, text: queueText } },
    },
    { key: 'src/bounded-queue.ts', url, path: 'src/bounded-queue.ts', headSha, definitions: patchDefinitions(BOUNDED_PATCH, 'src/bounded-queue.ts') },
    {
      key: TEST_FILE,
      url,
      path: TEST_FILE,
      headSha,
      definitions: patchDefinitions(`@@ -0,0 +1,5 @@\n${TEST_BODY}`, TEST_FILE),
      outline: { after: { definitions: [], text: TEST_BODY.split('\n').map((line) => line.slice(1)).join('\n') } },
    },
  ];
  return createSymbolResolver(files, true, files.map((file) => file.path));
}

// ── Parity with the tab: outlines, focused sections' gaps, and the schema view ─────────────────────────────────────

const WORKER_FILE = 'src/worker.ts';
export const MIGRATION_FILE = 'db/migrations/0042_queue_slots.sql';
/**
 * One hunk of the worker, sliced across sections (#563): section 2 shows `start` and `pause`, section 3 shows `stop`,
 * and the constant between `start` and `pause` is in no section, so each section's gaps say where the rest went.
 */
const WORKER_HUNK = [
  ' export function start() {',
  '-  return 0;',
  '+  return begin();',
  ' }',
  '+export const LIMIT = 4;',
  ' export function pause() {',
  '-  wait();',
  '+  await wait();',
  ' }',
  ' export function stop() {',
  '-  halt();',
  '+  halt(true);',
  ' }',
].join('\n');
const MIGRATION_HUNK = [
  '+CREATE TABLE queue_slot (',
  '+  id bigint PRIMARY KEY,',
  '+  worker_id bigint NOT NULL REFERENCES worker (id),',
  '+  acquired_at timestamptz DEFAULT now()',
  '+);',
].join('\n');

/**
 * A new file split across sections, as in a review where a section's gap over another section's constants also heads
 * the next hunk: section 3 shows the import and the struct, section 2 the constants between them. Labels are the
 * slicer's (lib/explanation-slices.ts): a constant goes by its name, never its value.
 */
export const LIMITS_FILE = 'src/limits.rs';
const LIMITS_HUNK = [
  '+use std::sync::Arc;',
  '+',
  '+const LIMIT_CODE: &str = "LIMIT";',
  '+const LIMIT_TEXT: &str = "Too many, try later";',
  '+',
  '+pub struct Limits {',
  '+    shared: Arc<u32>,',
  '+}',
].join('\n');

/** The worker's definitions on each side, as tree-sitter reads them. */
export const WORKER_DEFINITIONS = {
  after: [definition('start', 1, 3), definition('pause', 5, 7), definition('stop', 8, 10)],
  before: [definition('start', 1, 3), definition('pause', 4, 6), definition('stop', 7, 9)],
};

/**
 * The fixture explanation with what the tab shows beside its code: section 2 shows two slices of the worker's hunk and a
 * migration with a schema view; section 3 shows the worker's third slice after its test.
 */
export function exportParityFixtureReview(): ReviewGuide {
  const review = exportFixtureReview();
  const prefix = memberPrefix(members[1]);
  const worker = `${prefix}${WORKER_FILE}`;
  const migration = `${prefix}${MIGRATION_FILE}`;
  const highlighted = review.slides[0].diffHunks[0].renderedHtml;
  const slice = (start: number, end: number, label: string, sliceId: string) => ({
    filePath: worker,
    hunkHeader: '@@ -1,9 +1,10 @@',
    content: WORKER_HUNK,
    language: 'typescript',
    renderedHtml: highlighted,
    lineRanges: [{ start, end }],
    label,
    sliceId,
  });
  review.changedFiles = [
    ...(review.changedFiles ?? []),
    { filename: worker, status: 'modified', additions: 4, deletions: 3 },
    { filename: migration, status: 'added', additions: 5, deletions: 0 },
  ];
  const limits = `${prefix}${LIMITS_FILE}`;
  const limitsSlice = (start: number, end: number, label: string, sliceId: string) => ({
    filePath: limits,
    hunkHeader: '@@ -0,0 +1,8 @@',
    content: LIMITS_HUNK,
    language: 'rust',
    renderedHtml: highlighted,
    lineRanges: [{ start, end }],
    label,
    sliceId,
  });
  review.changedFiles.push({ filename: limits, status: 'added', additions: 8, deletions: 0 });
  review.totalFilesChanged = review.changedFiles.length;
  const [, second, third] = review.slides;
  second.diffHunks = [
    slice(0, 3, 'fn start', 'w-start'),
    slice(5, 8, 'fn pause', 'w-pause'),
    { filePath: migration, hunkHeader: '@@ -0,0 +1,5 @@', content: MIGRATION_HUNK, language: 'sql', renderedHtml: highlighted },
  ];
  second.affectedFiles = [worker, migration];
  third.diffHunks = [...third.diffHunks, slice(9, 12, 'fn stop', 'w-stop')];
  third.affectedFiles = [...third.affectedFiles, worker];
  // The new file, after the others: section 2 shows its constants, section 3 its import and struct. Each slice has its
  // own tag, so the struct's chip can only be the struct's.
  second.diffHunks.push(limitsSlice(2, 4, 'const LIMIT_CODE, const LIMIT_TEXT', 'l-consts'));
  second.affectedFiles.push(limits);
  second.hunkTags = { ...second.hunkTags, 'l-consts': { tag: 'api', source: 'explanation' } };
  third.diffHunks.push(limitsSlice(0, 1, 'use std::sync::Arc', 'l-use'), limitsSlice(5, 7, 'struct Limits', 'l-struct'));
  third.affectedFiles.push(limits);
  third.hunkTags = { ...third.hunkTags, 'l-use': { tag: 'chore', source: 'explanation' }, 'l-struct': { tag: 'security', source: 'explanation' } };
  // Inline explanations: symbol notes on the worker's `start` (above its hunk's first row) and `pause` (under the row
  // before it), one naming a changed symbol; and an older explanation's line note on `start`'s new line.
  review.symbolNotes = [
    { ...WORKER_NOTES[0], filePath: worker },
    { ...WORKER_NOTES[1], filePath: worker },
    // A note on a symbol no section changes: never shown.
    { key: 'note-idle', filePath: worker, kind: 'function', name: 'idle', change: 'modified', side: 'after', start: 30, end: 34, does: 'Never placed.' },
  ];
  second.inlineExplanations = [{ filePath: worker, line: 2, side: 'RIGHT', code: 'return begin();', text: WORKER_LINE_NOTE }];
  return review;
}

/** The parity fixture's symbol notes on the worker (lib/symbol-notes.ts), without their file. */
export const WORKER_NOTES = [
  {
    key: 'note-start',
    kind: 'function' as const,
    name: 'start',
    change: 'modified' as const,
    side: 'after' as const,
    start: 1,
    end: 3,
    old: { start: 1, end: 3 },
    does: 'Starts the worker and hands it to `dispatch`.',
    changed: 'Now begins through the queue instead of returning 0.',
  },
  {
    key: 'note-pause',
    kind: 'function' as const,
    name: 'pause',
    change: 'modified' as const,
    side: 'after' as const,
    start: 5,
    end: 7,
    old: { start: 4, end: 6 },
    does: 'Pauses the worker until its queue drains.',
    changed: 'Waits for the drain instead of returning at once.',
  },
];
export const WORKER_LINE_NOTE = 'Begins the worker before it takes a command.';

/** The definitions the parity fixture's files have, by path in the repository, as the export reads them. */
export function exportParityDefinitions(path: string): { after?: SyntaxDefinition[]; before?: SyntaxDefinition[] } | undefined {
  if (path.endsWith('src/command-queue.ts')) return { after: QUEUE_DEFINITIONS };
  if (path.endsWith(WORKER_FILE)) return WORKER_DEFINITIONS;
  return undefined;
}

/** What Postgres's parser reads from the fixture's migration (src/schema-diff-service.ts), as code derives it. */
export function exportSchemaReport(): SchemaReport {
  return {
    files: [
      {
        path: MIGRATION_FILE,
        dialect: { dialect: 'postgres', confidence: 'high', signals: ['docker-compose image postgres'] },
        status: 'added',
        reader: 'postgres',
        summary: ['Creates table `queue_slot` (3 columns)', 'Adds foreign key `queue_slot.worker_id` → `worker`'],
        risks: [
          { rule: 'add-column-not-null', severity: 'note', message: 'Adds `worker_id` as NOT NULL: every row needs a worker.', line: 3, table: 'public.queue_slot' },
        ],
        tables: [
          {
            key: 'public.queue_slot',
            schema: 'public',
            name: 'queue_slot',
            change: 'added',
            known: 'full',
            columns: [
              { kind: 'column', name: 'id', change: 'added', type: 'bigint', notNull: true, primaryKey: true, line: 2 },
              { kind: 'column', name: 'worker_id', change: 'added', type: 'bigint', notNull: true, references: { table: 'public.worker', columns: ['id'] }, line: 3 },
              { kind: 'column', name: 'acquired_at', change: 'added', type: 'timestamptz', notNull: false, default: 'now()', line: 4 },
            ],
            objects: [{ kind: 'primary', name: 'queue_slot_pkey', change: 'added', label: 'PRIMARY KEY (id)', line: 2 }],
            line: 1,
          },
        ],
        context: [{ key: 'public.worker', schema: 'public', name: 'worker', columns: [{ name: 'id', type: 'bigint' }], role: 'referenced' }],
        edges: [{ from: 'public.queue_slot', fromColumns: ['worker_id'], to: 'public.worker', toColumns: ['id'], change: 'added' }],
        enums: [],
        operations: [],
        notes: [],
        parseErrors: [],
      },
    ],
  };
}
