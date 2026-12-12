import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import type * as ReactModule from 'react';
import type { MigrationReport, SchemaReport } from '../lib/schema-diff';
import { analyzeFolder } from '../lib/schema-model';
import type { SchemaOp } from '../lib/schema-ops';

// The schema diff cards (components/SchemaDiffCards.tsx) in a DOM: what each change looks like, the risk notes on
// top, row clicks that open the statement, and the quiet line for a migration in another dialect.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event', 'getComputedStyle', 'SVGElement', 'Text'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });
const observed: Element[] = [];
class RecordingResizeObserver {
  observe(element: Element) {
    observed.push(element);
  }
  disconnect() {}
}
g.ResizeObserver = RecordingResizeObserver;
g.IS_REACT_ACT_ENVIRONMENT = true;

/** The value, or a failed test saying what was missing. */
function need<T>(value: T | null | undefined, what = 'value'): T {
  assert.ok(value !== null && value !== undefined, `missing ${what}`);
  return value;
}

let React: typeof ReactModule;
let createRoot: typeof import('react-dom/client').createRoot;
let cards: typeof import('../components/SchemaDiffCards');

const fixture = JSON.parse(readFileSync('tests/fixtures/pg-migrations/report.json', 'utf8')) as SchemaReport;
const postgres = fixture.files.find((file) => !file.unsupported && file.tables.length > 0) as MigrationReport;
const unsupported = fixture.files.find((file) => file.unsupported);

before(async () => {
  React = await import('react');
  ({ createRoot } = await import('react-dom/client'));
  cards = await import('../components/SchemaDiffCards');
});
after(() => dom.window.close());

function render(report: MigrationReport, onJump?: (line: number, side: 'before' | 'after') => void) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  React.act(() => root.render(React.createElement(cards.SchemaDiffCards, { report, onJump })));
  return {
    host,
    dispose: () => {
      React.act(() => root.unmount());
      host.remove();
    },
  };
}

void test('risk notes come first, then the summary and the cards', () => {
  const { host, dispose } = render(postgres);
  const children = [...need(host.querySelector('.schema-diff')).children].map((child) => child.className);
  assert.ok(children.indexOf('schema-risks') < children.indexOf('schema-summary'), children.join(' '));
  assert.ok(children.indexOf('schema-summary') < children.indexOf('schema-map'), children.join(' '));
  const risks = [...host.querySelectorAll<HTMLElement>('.schema-risk')];
  assert.equal(risks.length, postgres.risks.length);
  assert.deepEqual(
    risks.map((risk) => risk.dataset.severity),
    postgres.risks.map((risk) => risk.severity)
  );
  // Backticked names in a message read as code.
  assert.ok(risks[0].querySelector('code'));
  dispose();
});

void test('each kind of change is marked without colour alone', () => {
  const { host, dispose } = render(postgres);
  const table = need(postgres.tables.find((t) => t.columns.some((c) => c.change === 'added') && t.change === 'changed'));
  const card = need(host.querySelector<HTMLElement>(`.schema-table[data-table-key="${table.key}"]`));
  const row = (name: string) => need(card.querySelector<HTMLElement>(`[data-col="${name}"]`));
  const added = need(table.columns.find((c) => c.change === 'added'));
  assert.equal(row(added.name).dataset.change, 'added');
  assert.equal(row(added.name).querySelector('.schema-mark')?.textContent, '+');
  assert.ok(row(added.name).querySelector('.schema-tag-new'), 'an added column says "new"');
  const removed = table.columns.find((c) => c.change === 'removed');
  if (removed) assert.equal(row(removed.name).querySelector('.schema-mark')?.textContent, '−');
  const changed = table.columns.find((c) => c.fields?.some((f) => f.field === 'type'));
  if (changed) {
    const field = need(changed.fields?.find((f) => f.field === 'type'));
    const type = need(row(changed.name).querySelector('.schema-col-type'));
    assert.equal(type.querySelector('.schema-old')?.textContent, field.before);
    assert.equal(type.querySelector('.schema-new')?.textContent, field.after);
  }
  const renamed = table.columns.find((c) => c.previousName);
  if (renamed) assert.equal(row(renamed.name).querySelector('.schema-col-name .schema-old')?.textContent, renamed.previousName);
  // A new table and a dropped one say so in words.
  for (const t of postgres.tables.filter((t) => t.change === 'added' || t.change === 'removed')) {
    const tag = host.querySelector(`.schema-table[data-table-key="${t.key}"] .schema-table-head .schema-tag`);
    assert.equal(tag?.textContent, t.change === 'added' ? 'new' : 'dropped');
  }
  dispose();
});

void test('what code could not know is said on the card', () => {
  const { host, dispose } = render(postgres);
  for (const t of postgres.tables) {
    const card = need(host.querySelector(`.schema-table[data-table-key="${t.key}"]`));
    assert.equal(!!card.querySelector('.schema-unknown'), t.known === 'partial', t.key);
    assert.equal(card.querySelectorAll('.schema-uncertain').length, t.uncertain?.length ?? 0, t.key);
  }
  dispose();
});

void test('context tables are greyed, and public tables show their bare name', () => {
  const { host, dispose } = render(postgres);
  assert.equal(host.querySelectorAll('.schema-context').length, postgres.context.length);
  assert.equal(cards.shownKey('public.audit_log'), 'audit_log');
  assert.equal(cards.shownKey('wallet.entry'), 'wallet.entry');
  // The edges are measured once laid out, and again on resize.
  assert.ok(observed.some((element) => element.classList.contains('schema-map')));
  dispose();
});

void test('the operations line lists what else the file runs', () => {
  const { host, dispose } = render(postgres);
  const also = host.querySelector('.schema-also')?.textContent ?? '';
  assert.match(also, /^Also runs: /);
  for (const op of postgres.operations.filter((op) => op.kind === 'procedure')) assert.ok(also.includes(op.label));
  dispose();
});

void test('a row with a line opens its statement in the new version; a deleted migration opens the old one', () => {
  const jumps: [number, string][] = [];
  const { host, dispose } = render(postgres, (line, side) => jumps.push([line, side]));
  const removed = need(host.querySelector<HTMLButtonElement>('.schema-row[data-change=removed] button.schema-row-button'));
  React.act(() => removed.click());
  const line = need(postgres.tables.flatMap((t) => t.columns).find((c) => c.change === 'removed' && c.line)?.line);
  assert.deepEqual(jumps.at(-1), [line, 'after'], 'a DROP COLUMN statement lives in the new file');
  // Rows without a line are not buttons.
  assert.ok(host.querySelector('.schema-row[data-change=same] div.schema-row-button'));
  dispose();
  const deleted = render({ ...postgres, status: 'removed' }, (l, side) => jumps.push([l, side]));
  React.act(() => need(deleted.host.querySelector<HTMLButtonElement>('button.schema-line-link')).click());
  assert.deepEqual(jumps.at(-1), [postgres.risks[0].line, 'before']);
  deleted.dispose();
});

void test('a migration in another dialect shows one quiet line and nothing else', () => {
  const report: MigrationReport = unsupported ?? {
    ...postgres,
    unsupported: 'Schema view supports Postgres migrations for now',
  };
  const { host, dispose } = render({ ...postgres, ...report, unsupported: report.unsupported });
  assert.equal(host.querySelector('.schema-unsupported')?.textContent, report.unsupported);
  assert.equal(host.querySelectorAll('.schema-risk, .schema-table, .schema-summary, .schema-also').length, 0);
  dispose();
});

void test('edge lanes are deterministic and never overlap', () => {
  const spans = [
    { top: 0, bottom: 100 },
    { top: 10, bottom: 20 },
    { top: 30, bottom: 60 },
    { top: 50, bottom: 70 },
  ];
  const lanes = cards.assignLanes(spans);
  assert.deepEqual(lanes, cards.assignLanes(spans));
  for (let i = 0; i < spans.length; i++)
    for (let j = i + 1; j < spans.length; j++)
      if (lanes[i] === lanes[j]) assert.ok(spans[i].bottom < spans[j].top || spans[j].bottom < spans[i].top, `${i} and ${j} share a lane`);
  // The shortest span hugs the cards.
  assert.equal(lanes[1], 0);
});

void test('the cards render from hand-built operations, with no parser: the dialect boundary', () => {
  const op = (body: Record<string, unknown>, line: number) => ({ ...body, line }) as SchemaOp;
  const [report] = analyzeFolder({
    prior: [
      {
        path: 'm/001.sql',
        errors: [],
        ops: [
          op({ op: 'create-table', table: 'users', columns: [{ name: 'id', type: 'INT', primaryKey: true }] }, 1),
          op({ op: 'create-table', table: 'orders', columns: [{ name: 'id', type: 'INT' }, { name: 'user_id', type: 'INT', references: { table: 'users', columns: ['id'] } }] }, 2),
        ],
      },
    ],
    priorKnown: true,
    changed: [{ path: 'm/002.sql', status: 'added', after: { path: 'm/002.sql', errors: [], ops: [op({ op: 'add-column', table: 'orders', column: { name: 'total', type: 'INT' } }, 3)] } }],
    notes: [],
  });
  const { host, dispose } = render(report);
  const added = need(host.querySelector<HTMLElement>('.schema-row[data-change=added]'), 'the added row');
  assert.match(added.textContent, /total/);
  assert.match(need(host.querySelector('.schema-context')).textContent, /users/);
  dispose();
});

void test("a model-read migration labels engine notes, counts what failed verification, and asks before reading", () => {
  const jumps: number[] = [];
  const report: MigrationReport = {
    ...postgres,
    reader: 'model',
    risks: [{ rule: 'engine-note', severity: 'note', message: 'MODIFY copies the table.', line: 3, source: 'engine' }],
    unverified: [{ line: 2, reason: '`discount` is not in lines 2–2' }],
  };
  const { host, dispose } = render(report, (line) => jumps.push(line));
  assert.equal(need(host.querySelector('.schema-risk-source')).textContent, 'Engine note');
  const unverified = need(host.querySelector('.schema-unverified'));
  assert.match(unverified.textContent, /1 statement couldn't be verified/);
  React.act(() => need(unverified.querySelector<HTMLButtonElement>('button.schema-line-link')).click());
  assert.deepEqual(jumps, [2]);
  assert.match(need(host.querySelector('.schema-notes')).textContent, /Read by a model/);
  dispose();

  let asked = 0;
  const host2 = document.createElement('div');
  document.body.append(host2);
  const root = createRoot(host2);
  const gated: MigrationReport = { ...postgres, unsupported: 'Read this migration with Test model to see its schema changes.', needsModel: true };
  React.act(() => root.render(React.createElement(cards.SchemaDiffCards, { report: gated, onReadWithModel: () => asked++ })));
  React.act(() => need(host2.querySelector<HTMLButtonElement>('.schema-unsupported button')).click());
  assert.equal(asked, 1);
  React.act(() => root.unmount());
  host2.remove();
});
