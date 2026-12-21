import { parseDiffLines } from './diff-lines';
import { practiceReview } from './example-reviews';
import type { DiagramLink, ExplanationDiagram } from './explanation-diagrams';
import type { DiffHunk, FileMetadata, InlineExplanation, ReviewGuide, Slide } from './types';
import patch from './stack-sample-hunks.json';

// All hunks from oddur/gnosis #591 at 0c28e379639a299966d9dc47ea95d3de6210776a.
// parseUnifiedDiff(git show --format= 0c28e379), retaining filePath, hunkHeader and content.
// No revision pair or stored review ID. The reader only has these local lines to inspect.
const plan = 'lib/stack-conflict-plan.ts';
const model = 'lib/workbench.ts';
const ancestry = 'lib/stack-ancestry.ts';
const service = 'src/workbench-service.ts';
const notifications = 'lib/notification-events.ts';
const tests = 'tests/stack-ancestry.test.ts';
const controls = 'tests/stack-conflict-plan.test.ts';

const hunks: DiffHunk[] = patch.map(hunk => ({ ...hunk, language: 'typescript', renderedHtml: '' }));
export const sampleFiles = [...new Set(hunks.map(h => h.filePath))].map(filename => {
  const changes = hunks.filter(h => h.filePath === filename);
  const lines = changes.flatMap(h => parseDiffLines(h.hunkHeader, h.content));
  const metadata: FileMetadata = {
    filename, status: changes[0].hunkHeader.startsWith('@@ -0,0 ') ? 'added' : 'modified',
    additions: lines.filter(line => line.type === 'add').length,
    deletions: lines.filter(line => line.type === 'remove').length,
  };
  return { metadata, changes, lines };
});

function note(filePath: string, line: number, text: string): InlineExplanation {
  const row = sampleFiles.find(file => file.metadata.filename === filePath)?.lines.find(l => l.headLineNumber === line);
  if (!row) throw new Error(`Missing sample line ${filePath}:${line}`);
  return { filePath, line, side: 'RIGHT', code: row.text, text };
}

const link = (node: string, filePath: string, startLine: number): DiagramLink => ({ node, filePath, startLine });

export const parentLookup = link('P', ancestry, 89);

const history: ExplanationDiagram = {
  id: 'squash-history', kind: 'architecture', status: 'ready',
  title: 'Two histories after the squash',
  question: 'Why does the child still include the parent’s work?',
  mermaid: `flowchart LR
  B[Common base] --> P[Parent commit P]
  P --> C[Child commit C]
  B --> S[Squash commit S]:::added
  S --> M[main]
  C --> H[Child branch]
  H -.->|now targets| M`,
  links: [parentLookup, link('C', tests, 60), link('H', plan, 49), link('M', plan, 75), link('S', tests, 57)],
  takeaway: 'S has the parent’s changes under a new ID. P still appears in the child’s commit list. Select the parent commit to see the lookup.',
};

const decision: ExplanationDiagram = {
  id: 'parent-proof', kind: 'decision', status: 'ready',
  title: 'Which answers can the queue trust?',
  question: 'What if GitHub only returns the first 100 commits?',
  mermaid: `flowchart TD
  A{Usable commit list?} -->|no| R1[Skip this answer]
  A -->|yes| B{Head and base match?}
  B -->|no| R2[Discard stale answer]
  B -->|yes| C{Parent head present?}
  C -->|yes| R3[Save true]:::added
  C -->|no| D{Complete list?}
  D -->|no| R4[Save unknown]
  D -->|yes| E(Save false)`,
  links: [link('A', ancestry, 86), link('B', ancestry, 87), link('C', ancestry, 89),
    link('D', ancestry, 90), link('R4', ancestry, 92), link('E', ancestry, 92)],
  takeaway: 'One match proves the parent is present. To prove absence the reader needs every commit ID.',
};

const sequence: ExplanationDiagram = {
  id: 'discovery-pass', kind: 'sequence', status: 'ready',
  title: 'A second refresh skips the network read',
  question: 'When does queue discovery need fresh evidence?',
  mermaid: `sequenceDiagram
  participant Q as Discovery
  participant C as Saved answers
  participant G as GitHub
  Q->>C: Look up child by URL
  C-->>Q: No matching revision
  rect rgba(155, 184, 255, 0.14)
    Note over Q,G: new — only fetch missing answers
    Q->>G: Request commit IDs
    G-->>Q: Head, base and commits
  end
  Q->>Q: Recheck account and settings
  Q->>C: Store the answer
  Q->>C: Refresh the same revision
  C-->>Q: Reuse saved answer`,
  links: [link('Q', service, 1115), link('C', service, 1129), link('G', service, 1121)],
  takeaway: 'A push, a base branch change or a new parent head invalidates the answer. A failed request leaves the question open for the next pass.',
};

type Topic = Pick<Slide, 'id' | 'title' | 'slideType' | 'narrative' | 'reviewChecks' | 'diagrams' | 'inlineExplanations'> & {
  files: Record<string, string>;
};

const topics: Topic[] = [
  {
    id: 'moved-child', title: 'Recognize a child already targeting main', slideType: 'bugfix',
    narrative: 'PR #102 starts on top of #101. When #101 lands, GitHub deletes its branch and points #102 at `main`. The old check looked at the branch name, so it cleared the warning too soon.\n\n`candidateParent` keeps the existing exclusions for ambiguous parents. For a child on the same base as its parent, `mergedParent` now requires evidence tied to the child head, base branch and parent head. The older case, where the child still targets its parent’s branch, keeps working.',
    files: {
      [plan]: 'Separate parent eligibility from the two ways a child can need a move.',
      [model]: 'Attach positive evidence to the exact revision it describes.',
    },
    inlineExplanations: [
      note(plan, 49, 'Only the same repository and base qualify. Two forks can both have a branch named main.'),
      note(plan, 81, 'Even if the child has not changed, a different parent head invalidates this match.'),
      note(model, 17, 'An absent field covers both a clean child and missing evidence. Neither should show a warning.'),
    ],
    reviewChecks: [{ text: 'Does an old answer stop counting as soon as the child gets a new head?', filePath: plan, startLine: 79 }],
  },
  {
    id: 'read-ancestry', title: 'Distinguish a missing commit from an incomplete list', slideType: 'feature',
    narrative: 'The query asks for commits on the child that its base lacks. A normal merge brings P onto main, so P drops out of that list. A squash creates S instead, leaving P visible until someone rebases the child.\n\nEach query checks up to 25 PRs, with two queries in flight. Consider a child with 101 commits. Finding P in the first 100 settles the question. Missing it leaves one more place it could be.',
    diagrams: [decision],
    files: { [ancestry]: 'Batch reads and keep an explicit unknown result for partial lists.' },
    inlineExplanations: [
      note(ancestry, 33, 'The URL finds the cache entry. These three fields decide whether it still applies.'),
      note(ancestry, 75, 'With 27 candidates the caller sends two queries, containing 25 and 2 PRs.'),
      note(ancestry, 87, 'A push while the request was in flight makes this response unsafe to attach.'),
      note(ancestry, 89, 'A squash gives the parent’s changes a new ID on main. Finding the old ID here proves the child still carries that commit.'),
      note(ancestry, 92, 'A partial list can prove a match. Only a complete list can prove a miss.'),
    ],
    reviewChecks: [{ text: 'What happens if the response contains all 100 rows but one commit ID is missing?', filePath: ancestry, startLine: 90 }],
  },
  {
    id: 'queue', title: 'Reuse evidence across queue refreshes', slideType: 'feature',
    narrative: 'The queue groups PRs into stacks before it knows which children need a lookup. It asks only about unanswered candidates, checks that the account and discovery settings still match, then attaches fresh facts to the grouped members.\n\nA failed batch can be retried on the next pass. An incomplete list is different. Its unknown result is cached until the inputs change. The menu bar can show “Needs to move” without sending a desktop notification.',
    diagrams: [sequence],
    files: {
      [service]: 'Read missing answers during discovery and discard results from a superseded pass.',
      [notifications]: 'Document why a restack row does not create an event.',
    },
    inlineExplanations: [
      note(service, 1116, 'When every candidate has a matching answer, discovery skips the GitHub request.'),
      note(service, 1126, 'The account could have changed while GitHub was responding. Check again before saving anything.'),
      note(service, 1129, 'Rebuild the map from current candidates so closed or unrelated PRs do not accumulate.'),
      note(notifications, 3, 'This change documents an existing exception. It does not add a new notification.'),
    ],
    reviewChecks: [{ text: 'If a query fails after a push, can the saved answer for the old head still trigger a warning?', filePath: service, startLine: 1131 }],
  },
  {
    id: 'regression', title: 'Prove when the warning appears and clears', slideType: 'test',
    narrative: 'The regression starts with #102 on main and no answer. Adding the matching parent head makes the same PR show “Needs to move” in the stack plan and menu bar. Change any one of the three revision fields and the warning disappears.\n\nThe fake GitHub client also returns incomplete lists and missing PRs. Compare the assertions for a saved unknown with the ones for a discarded answer. Only the latter should cause another lookup on the next refresh.',
    files: {
      [tests]: 'Exercise the warning, stale revisions, partial responses and batching.',
      [controls]: 'Keep the original conflict-only case as a negative control.',
    },
    inlineExplanations: [
      note(tests, 64, 'This is the exact instruction a reviewer sees for #102.'),
      note(tests, 72, 'Each pass invalidates a single part of the proof while holding the other two fixed.'),
      note(tests, 130, 'The map contains a row with a null result. The missing results on either side leave no row.'),
      note(controls, 118, 'A conflict alone cannot establish that the child still contains its parent’s commits.'),
    ],
    reviewChecks: [{ text: 'Which assertion separates a truncated response from a failed lookup?', filePath: tests, startLine: 130 }],
  },
];

export const stackGuide: ReviewGuide = {
  prTitle: practiceReview.title,
  prUrl: 'sample://oddur/gnosis/591',
  author: practiceReview.author,
  prDescription: 'GitHub can retarget a child PR to main when the parent branch is deleted. After a squash merge, the child still contains the original parent commits. This change brings back the “Needs to move” warning until those commits are gone.',
  summary: 'A stacked PR can point at `main` and still include work that already landed. Gnosis now checks for the parent’s last commit in the child’s own commits before it warns the reviewer.\n\nFollow #101 and #102 through a squash merge, then check what happens when GitHub returns only part of the history.',
  overviewDiagrams: [history],
  riskLevel: 'medium',
  riskRationale: 'A stale answer could tell someone to rebase a clean branch. A partial response could hide work that still needs to move.',
  openPoints: ['Should an incomplete list be checked again if the branch stays unchanged?'],
  totalFilesChanged: sampleFiles.length,
  totalLinesChanged: sampleFiles.reduce((sum, { metadata }) => sum + metadata.additions + metadata.deletions, 0),
  changedFiles: sampleFiles.map(file => file.metadata),
  slides: topics.map(({ files, ...topic }, i) => ({
    ...topic, slideNumber: i + 1, affectedFiles: Object.keys(files), reviewFocus: null,
    fileSummaries: Object.entries(files).map(([filePath, summary]) => ({ filePath, summary })),
    diffHunks: Object.keys(files).flatMap(path => hunks.filter(hunk => hunk.filePath === path)),
    contextSnippets: [], dependsOn: [],
  })),
};
