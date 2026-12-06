/* eslint-disable @typescript-eslint/no-unnecessary-condition -- optional chains read results the types call present */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceInSection, sectionDiagramEvidence } from '../lib/diagram-evidence';
import type { DiffHunk, Slide } from '../lib/types';
import type { SvgIllustration } from '../lib/svg-illustration';
import type { MechanismScene } from '../lib/mechanism';

const hunk = (filePath: string, hunkHeader: string, content: string, extra: Partial<DiffHunk> = {}): DiffHunk => ({
  filePath,
  hunkHeader,
  content,
  language: 'typescript',
  renderedHtml: '',
  ...extra,
});

// New lines 1-8.
const queue = hunk(
  'src/queue.ts',
  '@@ -1,3 +1,8 @@',
  ' export async function dispatch(command) {\n-  return worker.run(command);\n+  const slot = await queue.acquire();\n+  try {\n+    return await worker.run(command);\n+  } finally {\n+    slot.release();\n+  }\n }'
);

void test('evidence counts only when it names a new-side line the section shows', () => {
  assert.equal(evidenceInSection({ filePath: 'src/queue.ts', startLine: 4 }, [queue]), true);
  assert.equal(evidenceInSection({ filePath: 'src/queue.ts', startLine: 1 }, [queue]), true, 'context lines count');
  assert.equal(evidenceInSection({ filePath: 'src/queue.ts', startLine: 90 }, [queue]), false, 'outside the hunk');
  assert.equal(evidenceInSection({ filePath: 'src/other.ts', startLine: 4 }, [queue]), false, 'another file');
  for (const bad of [null, undefined, 'src/queue.ts:4', { filePath: 'src/queue.ts' }, { filePath: '', startLine: 4 }, { filePath: 'src/queue.ts', startLine: 0 }, { filePath: 'src/queue.ts', startLine: 4.5 }])
    assert.equal(evidenceInSection(bad, [queue]), false, JSON.stringify(bad));
  assert.equal(evidenceInSection({ filePath: 'src/queue.ts', startLine: 4 }, []), false, 'a section without code');
});

void test('evidence follows the cut of the code column: a slice shows only its ranges', () => {
  // A slice that shows only rows 4-6 of the hunk (new lines 4-6, with context around them).
  const slice = { ...queue, lineRanges: [{ start: 4, end: 6 }], sliceId: 'queue:try', label: 'try' };
  assert.equal(evidenceInSection({ filePath: 'src/queue.ts', startLine: 5 }, [slice], { context: 0 }), true);
  assert.equal(evidenceInSection({ filePath: 'src/queue.ts', startLine: 1 }, [slice], { context: 0 }), false);
});

const frame = (evidence?: unknown) => ({ title: 'Frame', caption: 'Caption', svg: '<svg></svg>', ...(evidence ? { evidence } : {}) });
const illustration = (frames: ReturnType<typeof frame>[]): SvgIllustration =>
  ({
    version: 1,
    title: 'Queue',
    takeaway: 'Slots are released.',
    assumptions: 'Illustrative.',
    plan: { question: 'q', visualApproach: 'v', whyThisForm: 'w', encodings: 'e', motion: '' },
    scenarios: [{ id: 'one', title: 'One', input: 'x', frames }],
    exploration: {
      kind: 'component',
      entities: [
        { id: 'queue', label: 'Queue', summary: 'Holds slots.', change: 'changed', evidence: { filePath: 'src/queue.ts', startLine: 3 } },
        { id: 'worker', label: 'Worker', summary: 'Runs.', change: 'context', evidence: { filePath: 'src/worker.ts', startLine: 9 } },
      ],
      relationships: [
        { id: 'run', from: 'queue', to: 'worker', label: 'Run', summary: 'Runs work.', evidence: { filePath: 'src/queue.ts', startLine: 400 } },
      ],
    },
  }) as SvgIllustration;

void test('invalid SVG frame, entity and relationship evidence is dropped; valid evidence stays', () => {
  const slide = {
    diffHunks: [queue],
    svgIllustration: illustration([frame({ filePath: 'src/queue.ts', startLine: 5 }), frame({ filePath: 'src/queue.ts', startLine: 77 }), frame()]),
  } as Pick<Slide, 'diffHunks' | 'svgIllustration' | 'mechanism' | 'd2Diagram'>;
  const checked = sectionDiagramEvidence(slide, slide.diffHunks);
  const frames = checked.svgIllustration?.scenarios[0].frames ?? [];
  assert.deepEqual(frames[0].evidence, { filePath: 'src/queue.ts', startLine: 5 });
  assert.equal('evidence' in frames[1], false);
  assert.equal('evidence' in frames[2], false);
  const exploration = checked.svgIllustration?.exploration;
  assert.deepEqual(exploration?.entities[0].evidence, { filePath: 'src/queue.ts', startLine: 3 });
  assert.equal(exploration?.entities[1].evidence, undefined, 'a file outside the section');
  assert.equal(exploration?.relationships[0].evidence, undefined, 'a line outside the hunk');
  assert.equal(exploration?.relationships.length, 1, 'the relationship itself stays');
  // The input is not changed.
  assert.deepEqual(slide.svgIllustration?.scenarios[0].frames[1].evidence, { filePath: 'src/queue.ts', startLine: 77 });
});

void test('D2 step and mechanism event evidence are checked the same way', () => {
  const mechanism = {
    version: 1,
    title: 'M',
    takeaway: 'T',
    assumptions: 'A',
    nodes: [],
    edges: [],
    scenarios: [
      {
        id: 's',
        title: 'S',
        input: 'I',
        events: [
          { title: 'a', caption: 'c', states: [], focus: [], evidence: { filePath: 'src/queue.ts', startLine: 2 } },
          { title: 'b', caption: 'c', states: [], focus: [], evidence: { filePath: 'src/queue.ts', startLine: 200 } },
        ],
      },
    ],
  } as MechanismScene;
  const checked = sectionDiagramEvidence(
    {
      svgIllustration: null,
      mechanism,
      d2Diagram: {
        source: 'a -> b',
        steps: [
          { title: 'One', description: '', evidence: { filePath: 'src/queue.ts', startLine: 6 } },
          { title: 'Two', description: '', evidence: { filePath: 'src/gone.ts', startLine: 6 } },
        ],
      },
    },
    [queue]
  );
  assert.deepEqual(checked.mechanism?.scenarios[0].events[0].evidence, { filePath: 'src/queue.ts', startLine: 2 });
  assert.equal(checked.mechanism?.scenarios[0].events[1].evidence, undefined);
  assert.deepEqual(checked.d2Diagram?.steps?.[0].evidence, { filePath: 'src/queue.ts', startLine: 6 });
  assert.equal(checked.d2Diagram?.steps?.[1].evidence, undefined);
  assert.equal(checked.d2Diagram?.steps?.length, 2, 'positional captions keep their places');
});

void test('nothing to drop returns the same objects, and malformed saved diagrams never throw', () => {
  const clean = { diffHunks: [queue], svgIllustration: illustration([frame({ filePath: 'src/queue.ts', startLine: 4 })]), mechanism: null, d2Diagram: null };
  clean.svgIllustration.exploration = undefined;
  assert.equal(sectionDiagramEvidence(clean, [queue]), clean);
  const broken = {
    svgIllustration: { scenarios: [null, { frames: 'x' }, { frames: [null, 4, { evidence: 'src/queue.ts:4' }] }] },
    mechanism: { scenarios: 'nope' },
    d2Diagram: { source: 'a', steps: [null, { evidence: { filePath: 1, startLine: 'x' } }] },
  } as unknown as Pick<Slide, 'svgIllustration' | 'mechanism' | 'd2Diagram'>;
  const checked = sectionDiagramEvidence(broken, [queue]);
  const frames = (checked.svgIllustration?.scenarios[2] as unknown as { frames: unknown[] }).frames;
  assert.deepEqual(frames, [null, 4, {}]);
  assert.deepEqual(checked.d2Diagram?.steps, [null, {}]);
  assert.equal(checked.mechanism, broken.mechanism);
});
