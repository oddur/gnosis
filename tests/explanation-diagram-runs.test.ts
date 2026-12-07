import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIAGRAM_GRACE_MS, DRAW_CONTEXT_BUDGET } from '../lib/diagram-pipeline';
import { normalizeDiagramIntent, readExplanationDiagrams, type DiagramIntent } from '../lib/explanation-diagrams';
import { DIAGRAM_CRITIC_PROMPT } from '../lib/illustration-review';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';
import type { Slide } from '../lib/types';
import { createActivityService } from '../src/activity-service';
import { createExplanationBuilds } from '../src/explanation-builds';
import { placeDiagramResults, startDiagramGrace, startExplanationDiagrams } from '../src/explanation-diagram-runs';

const intent = (id: string) =>
  normalizeDiagramIntent({ id, kind: 'architecture', title: id, question: 'How?', takeaway: 'Like this.', focus: [], evidence: [] }, id) as DiagramIntent;
const ARCH = JSON.stringify({ title: 'Map', mermaid: 'flowchart LR\n  A[one]:::changed --> B[two]:::added' });
const image = { mediaType: 'image/png' as const, base64: 'png' };

void test('the grace after the writers stops slow diagrams as not drawn; the explanation keeps them for Draw', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const grace = new AbortController();
  // The first diagram finishes; the others hang until they are stopped.
  const generate = (options: GenerateOptions) => {
    if (options.systemPrompt === DIAGRAM_CRITIC_PROMPT) return Promise.resolve(JSON.stringify({ verdict: 'accept', findings: [] }));
    if (options.content.includes('"title":"fast"')) return Promise.resolve(ARCH);
    return new Promise<string>((_, reject) => options.signal?.addEventListener('abort', () => reject(new Error('stopped'))));
  };
  const activities = createActivityService();
  activities.start({ id: 'review:r', kind: 'review', title: 'PR', detail: 'Preparing review' }, {});
  const builds = createExplanationBuilds(activities);
  const places = [{ placeId: 'slide-1', title: 'One', intents: [intent('fast'), intent('slow'), intent('later')], context: 'x'.repeat(DRAW_CONTEXT_BUDGET * 2) }];
  const run = startExplanationDiagrams({
    reviewId: 'r',
    places,
    builds,
    keyFor: (_place, i) => i.id,
    deps: {
      generate,
      model: DEFAULT_CODEX_MODEL,
      concurrency: 2,
      stop: grace.signal,
      renderMermaid: () => Promise.resolve({ issues: [], images: [image], parsed: true }),
    },
  });
  // The writers are done: the grace starts. Nothing stops before it runs out.
  const clear = startDiagramGrace(grace);
  t.mock.timers.tick(DIAGRAM_GRACE_MS - 1);
  assert.equal(grace.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(grace.signal.aborted, true);
  const result = await run;
  clear();
  assert.deepEqual(result.ready.get('slide-1')?.map((d) => d.id), ['fast']);
  assert.deepEqual(result.skipped.get('slide-1')?.map((i) => i.id), ['slow', 'later']);
  assert.equal(result.dropped.size, 0, 'a slow diagram is not a failure');
  const slides = [{ id: 'slide-1', title: 'One' } as Slide];
  placeDiagramResults({ slides, places, run: result, mode: 'automatic', written: slides });
  assert.deepEqual(slides[0].diagrams?.map((d) => d.id), ['fast']);
  assert.deepEqual(slides[0].diagramPlan?.intents.map((i) => i.id), ['fast', 'slow', 'later']);
  const plan = slides[0].diagramPlan;
  assert.ok(String(plan.context).length <= DRAW_CONTEXT_BUDGET + 200, 'the saved code is capped');
});

void test('single-shot sections keep their own diagram fields; written sections save a list', () => {
  const legacy = { id: 'slide-1', title: 'One', mermaidDiagram: 'flowchart LR\n A --> B' } as Slide;
  const written = { id: 'slide-2', title: 'Two' } as Slide;
  placeDiagramResults({ slides: [legacy, written], places: [], mode: 'automatic', written: [written] });
  assert.equal(legacy.diagrams, undefined);
  assert.equal(readExplanationDiagrams(legacy).length, 1, 'the single-shot diagram still shows');
  assert.deepEqual(written.diagrams, []);
  // On request keeps the plan with its code for Draw.
  const onRequest = { id: 'slide-3', title: 'Three' } as Slide;
  const overview = placeDiagramResults({
    slides: [onRequest],
    places: [
      { placeId: 'overview', intents: [intent('o')], context: 'code' },
      { placeId: 'slide-3', intents: [intent('s')], context: 'code' },
    ],
    mode: 'on-request',
    written: [onRequest],
  });
  assert.deepEqual(overview.overviewDiagramPlan?.intents.map((i) => i.id), ['o']);
  assert.equal(onRequest.diagramPlan?.context, 'code');
});

void test('Activity gets the reason a diagram was dropped, as a warning, not the word "dropped"', async () => {
  const activities = createActivityService();
  activities.start({ id: 'review:d', kind: 'review', title: 'PR', detail: 'Preparing review' }, {});
  const builds = createExplanationBuilds(activities);
  const omit = JSON.stringify({ verdict: 'omit', findings: ['The code has no such call.'] });
  const result = await startExplanationDiagrams({
    reviewId: 'd',
    places: [{ placeId: 'slide-1', title: 'One', intents: [intent('map')], context: 'code' }],
    builds,
    keyFor: (_place, i) => i.id,
    deps: {
      generate: (options) => Promise.resolve(options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? omit : ARCH),
      model: DEFAULT_CODEX_MODEL,
      renderMermaid: () => Promise.resolve({ issues: [], images: [image], parsed: true }),
    },
  });
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /dropped/);
  assert.match(result.notes[0], /The code has no such call\./);
  const row = activities.list().find((task) => task.id === 'review:d')?.steps?.find((step) => step.id === 'diagrams');
  assert.ok(row);
  assert.equal(row.status, 'warning');
  assert.deepEqual(row.subtasks?.map((d) => [d.status, d.meta, d.note]), [
    ['warning', 'dropped', 'The reviewer rejected it: The code has no such call.'],
  ]);
  builds.clear('d');
});

void test('an overview map drop is reported and saved at once; its high-level rescue replaces it', async () => {
  const activities = createActivityService();
  activities.start({ id: 'review:o', kind: 'review', title: 'PR', detail: 'Preparing review' }, {});
  const builds = createExplanationBuilds(activities);
  const accept = JSON.stringify({ verdict: 'accept', findings: [] });
  const MAP = JSON.stringify({ title: 'Map', mermaid: 'flowchart TB\n  A[one]:::changed --> B[two]:::added' });
  const saved: [string, string][] = [];
  const statuses: string[] = [];
  const result = await startExplanationDiagrams({
    reviewId: 'o',
    places: [{ placeId: 'overview', title: 'Overview', intents: [intent('map')], context: 'code' }],
    builds: {
      ...builds,
      event: (id, event) => {
        if (event.type === 'diagram') statuses.push(event.status);
        builds.event(id, event);
      },
    },
    keyFor: (_place, i) => i.id,
    checkpoint: {
      diagram: () => undefined,
      setDiagram: (key, value) => (saved.push([key, value.status]), Promise.resolve()),
    },
    deps: {
      generate: (options) =>
        Promise.resolve(options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? accept : options.content.includes('HIGH-LEVEL') ? MAP : ARCH),
      model: DEFAULT_CODEX_MODEL,
      // The full map (LR) is too wide; the high-level map (TB) passes.
      renderMermaid: (source) =>
        Promise.resolve(source.startsWith('flowchart LR') ? { issues: ['Too wide'], images: [] } : { issues: [], images: [image], parsed: true }),
    },
  });
  assert.deepEqual(statuses, ['queued', 'drawing', 'dropped', 'drawing', 'done']);
  assert.deepEqual(saved, [
    ['map', 'dropped'],
    ['map', 'ready'],
  ]);
  assert.deepEqual(result.ready.get('overview')?.map((d) => d.id), ['map']);
  assert.equal(result.dropped.size, 0);
  assert.deepEqual(result.notes, []);
  const row = activities.list().find((task) => task.id === 'review:o')?.steps?.find((step) => step.id === 'diagrams');
  assert.ok(row);
  assert.equal(row.status, 'done');
  builds.clear('o');
});
