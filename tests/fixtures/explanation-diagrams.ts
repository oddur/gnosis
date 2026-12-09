import type { ReviewGuide } from '../../lib/types';
import type { ExplanationDiagram, DiagramIntent } from '../../lib/explanation-diagrams';
import generated from './illustration-generated.json';

/**
 * Explanation diagrams for the workbench fixture (`?explanation-diagrams`, tests/explanation-diagrams-browser.ts):
 * an architecture and a sequence under the overview; the first section's architecture (with links into its code and
 * to a file outside it) and sequence; a placeholder, a Draw offer, a failed slot, a chain too wide for the code column
 * and a decision diagram of a guard chain in the second; and the third keeps an older saved SVG illustration, shown in
 * the new slot.
 */
export function withDiagramFixtures(review: ReviewGuide, prefix: string): ReviewGuide {
  const queue = `${prefix}src/command-queue.ts`;
  const overviewArch: ExplanationDiagram = {
    id: 'overview-arch',
    kind: 'architecture',
    title: 'Where the queue sits',
    question: 'Which parts does this stack touch, and how do they relate?',
    takeaway: 'Producers go through the bounded queue before the worker; the scheduler only changes batch size.',
    status: 'ready',
    mermaid: `flowchart LR
  subgraph producers [Producers]
    P[enqueueCommand]:::context
  end
  subgraph runtime [Worker runtime]
    Q[CommandQueue]:::added
    D[dispatch]:::changed
    S[BatchScheduler]:::changed
  end
  W[(Worker pool)]:::external
  Old[unboundedBuffer]:::removed
  P -->|waits on| Q
  Q -->|hands slot| D
  S -.->|sizes batch| D
  D -->|runs| W`,
    links: [
      { node: 'D', filePath: queue, startLine: 1 },
      { node: 'Q', filePath: queue, startLine: 2 },
    ],
  };
  const overviewSeq: ExplanationDiagram = {
    id: 'overview-seq',
    kind: 'sequence',
    title: 'A command under load',
    question: 'What happens to a command when the queue is full?',
    takeaway: 'The producer waits for a slot; the slot is released in finally, even when the worker fails.',
    status: 'ready',
    mermaid: `sequenceDiagram
  participant P as enqueueCommand
  participant Q as CommandQueue
  participant D as dispatch()
  participant W as Worker
  P->>Q: acquire()
  alt queue full
    Q-->>P: wait for a slot
  else slot free
    Q-->>P: slot at once
  end
  rect rgba(52, 95, 193, 0.08)
    Note over Q,W: new — the slot is released in finally
    Q-->>D: slot
    D->>W: run(command)
    W-->>D: result or error
    D->>Q: slot.release()
  end
  D-->>P: result`,
  };
  const sectionArch: ExplanationDiagram = {
    ...overviewArch,
    id: 't1-arch',
    title: 'The slot around each command',
    question: 'What holds a queue slot, and what gives it back?',
    takeaway: 'dispatch holds the slot for the whole run; finally gives it back on success, failure or cancel.',
    mermaid: `flowchart TB
  D[dispatch]:::changed -->|acquire| Q[CommandQueue<br/>bounded pending]:::added
  D -->|run| W[worker.run]:::context
  D -->|finally| R[slot.release]:::added
  R -.->|wakes| N[next producer]:::context
  T[BatchScheduler]:::external -.->|reads latency| D`,
    links: [
      { node: 'D', filePath: queue, startLine: 1 },
      { node: 'Q', filePath: queue, startLine: 2 },
      { node: 'R', filePath: queue, startLine: 7 },
      { node: 'T', filePath: `${prefix}src/scheduler.ts`, startLine: 12 },
    ],
  };
  const sectionSeq: ExplanationDiagram = { ...overviewSeq, id: 't1-seq', title: 'Who waits for the slot' };
  const intent = (id: string, kind: DiagramIntent['kind'], title: string, question: string): DiagramIntent => ({
    id,
    kind,
    title,
    question,
    takeaway: 'Batch size follows the last dispatch latency.',
    focus: ['BatchScheduler'],
    evidence: [],
    ...(kind === 'illustration' ? { needs: ['proportion' as const] } : {}),
  });
  // A long left-to-right chain, much wider than the code column: inline it is drawn top to bottom, expanded it stays LR.
  const wideChain: ExplanationDiagram = {
    id: 't2-wide',
    kind: 'architecture',
    title: 'Every hop a command takes',
    question: 'Which parts does one command pass through, end to end?',
    takeaway: 'A command crosses eight parts; only the queue and the result store are new.',
    status: 'ready',
    mermaid: `flowchart LR
  A[enqueueCommand]:::context -->|pushes| B[CommandQueue]:::added
  B -->|pops| C[BatchScheduler]:::changed
  C -->|sizes batch| D[dispatch]:::changed
  D -->|claims| E[(Worker pool)]:::external
  E -->|runs| F[worker.run]:::context
  F -->|reports| G[ResultStore]:::added
  G -->|notifies| H[caller callback]:::context`,
  };
  // A guard chain: the checks in the code's order, each asked as the code reads it and exiting on "yes" to its outcome.
  const decision: ExplanationDiagram = {
    id: 't2-decision',
    kind: 'decision',
    title: 'Which check refuses a command',
    question: 'Which check refuses a command first, and with what?',
    takeaway: 'A closed queue refuses before the size check; only a full queue makes the producer wait.',
    status: 'ready',
    mermaid: `flowchart TD
  E([enqueueCommand]) --> C1
  C1{queue.closed set?} -->|yes| R1[Err QueueClosed]
  C1 -->|no| C2{command.size over maxBytes?}
  C2 -->|yes| R2[Err TooLarge]
  C2 -->|no| C3{pending at capacity?}:::added
  C3 -->|yes| R3[wait for a slot]
  C3 -->|no| S(push and wake worker)
  N1>no slot taken on any exit above] -.- C3`,
  };
  const failed: ExplanationDiagram = { id: 't2-failed', kind: 'architecture', title: 'Dropped diagram', question: '', takeaway: '', status: 'failed' };
  const legacy = (generated as { slide: { svgIllustration?: unknown } }[])[0].slide.svgIllustration as ReviewGuide['slides'][number]['svgIllustration'];
  return {
    ...review,
    overviewDiagrams: [overviewArch, overviewSeq],
    slides: review.slides.map((slide, index) =>
      index === 0
        ? { ...slide, diagrams: [sectionSeq, sectionArch] }
        : index === 1
          ? {
              ...slide,
              diagrams: [failed, wideChain, decision],
              diagramPlan: {
                intents: [
                  intent('t2-seq', 'sequence', 'How a batch is sized', 'When does the scheduler grow or shrink a batch?'),
                  intent('t2-ill', 'illustration', 'Batch size against latency', 'How far does one slow dispatch move the batch size?'),
                ],
                context: '<diff_hunks>fixture</diff_hunks>',
                drawing: ['t2-seq'],
              },
            }
          : {
              ...slide,
              svgIllustration: legacy,
              diagrams: undefined,
              // Draw that ends dropped (the fixture's Draw drops anything but t2-ill).
              diagramPlan: {
                intents: [intent('t3-arch', 'architecture', 'Who cancels a batch', 'Which parts can cancel a running batch?')],
                context: '<diff_hunks>fixture</diff_hunks>',
              },
            }
    ),
  };
}

/** What the fixture's Draw returns: the illustration is drawn; anything else is dropped. */
export function fixtureDrawnDiagram(intentId: string): ExplanationDiagram | undefined {
  if (intentId !== 't2-ill') return undefined;
  const svg = (generated as { slide: { svgIllustration?: unknown } }[])[0].slide.svgIllustration as ExplanationDiagram['svgIllustration'];
  return {
    id: 't2-ill',
    kind: 'illustration',
    title: 'Batch size against latency',
    question: 'How far does one slow dispatch move the batch size?',
    takeaway: 'One slow dispatch halves the next batch; it grows back one step at a time.',
    svgIllustration: svg,
    status: 'ready',
  };
}
