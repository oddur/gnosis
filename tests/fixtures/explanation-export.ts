import type { ReviewGuide } from '../../lib/types';
import { groupSubjects, memberPrefix, snapshot, type ReviewMember } from '../../lib/workbench';
import { review as example, slide } from './explainer';
import { withDiagramFixtures } from './explanation-diagrams';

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
    changedFiles: [{ filename: queue, status: 'modified', additions: 7, deletions: 2 }],
    totalFilesChanged: 2,
    totalLinesChanged: 40,
    projectClaudeContext: { projectInstructions: PRIVATE_VALUES[4], commands: [], agents: [], skills: [] },
    webSources: [{ url: PRIVATE_VALUES[2], title: 'remote' }] as unknown as ReviewGuide['webSources'],
    local: { repo: PRIVATE_VALUES[0], path: PRIVATE_VALUES[0], from: PRIVATE_VALUES[1] } as unknown as ReviewGuide['local'],
    excludedFiles: [PRIVATE_VALUES[0]],
    slides: [
      {
        ...slide,
        title: 'Bound work before it reaches the worker',
        narrative: [
          'The queue puts an explicit limit on pending commands. Producers wait for a [[slot]] from `acquire()` before they run.',
          '```excerpt\n' + queue + ':1-3\n```',
          'The slot is released in `finally`, so a failed command lets the next producer continue.',
        ].join('\n\n'),
        // An excerpt in the details too, of a removed line: drawn as the narrative's is, on the base side.
        details: ['Cancellation runs the same `finally` as a failure. Before, dispatch ran the command through `worker.run` directly:', '```excerpt\n' + queue + ':-2\n```'].join('\n\n'),
        diffHunks: [
          { filePath: queue, hunkHeader: '@@ -1,3 +1,8 @@', content: body, language: 'typescript', renderedHtml: '<pre class="shiki github-dark"></pre>' },
          { filePath: queue, hunkHeader: '@@ -40,3 +45,3 @@', content: later, language: 'typescript', renderedHtml: '<pre class="shiki github-dark"></pre>' },
        ],
        affectedFiles: [queue],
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
        narrative: `The scheduler adjusts batch size using the previous dispatch latency. Prose that quotes \`${SCRIPT_BREAKER}\` must not end the page.`,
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
        diffHunks: [],
        affectedFiles: [],
      },
    ],
  };
  return withDiagramFixtures(base, prefix);
}
