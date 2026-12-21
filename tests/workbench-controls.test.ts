import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { clickExpression, type Control } from './workbench-controls';

function fixture(html: string) {
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  window.HTMLElement.prototype.checkVisibility = function () {
    return !this.closest('[hidden]');
  };
  const events: string[] = [];
  for (const type of ['mousedown', 'click']) {
    window.document.addEventListener(type, event => {
      events.push(type + ' ' + (event.target as HTMLElement).id);
    });
  }
  return { events, activate: (key: Control) => window.eval(clickExpression(key)) };
}

void test('renaming a PR tab still selects it, ignoring a hidden panel and a same-named button', () => {
  const { events, activate } = fixture(`
    <div hidden><button role="tab" data-pr-tab="changes">Changes</button></div>
    <button>Changes</button>
    <button role="tab" id="target" data-pr-tab="changes" aria-label="Files">Files (3)</button>`);
  assert.equal(activate('changes'), true);
  assert.deepEqual(events, ['mousedown target', 'click target']);
});

void test('returning through the breadcrumb never activates a matching sidebar destination', () => {
  const { events, activate } = fixture(`
    <button id="sidebar" data-sidebar-destination="saved">Saved reviews</button>
    <nav class="review-breadcrumbs">
      <li data-breadcrumb="origin"><button id="back">Saved reviews</button></li>
    </nav>`);
  assert.equal(activate('origin'), true);
  assert.deepEqual(events, ['mousedown back', 'click back']);
});

void test('missing, disabled and inert controls receive no input while the page is settling', () => {
  const { events, activate } = fixture(`
    <button disabled data-open-subject="pr">Open PR</button>
    <button aria-disabled="true" data-open-subject="stack"></button>
    <div inert><button data-sidebar-destination="all"></button></div>
    <button data-open-explanation="previous">Open AI explanation</button>`);
  for (const key of ['openPr', 'openStack', 'queue', 'openExplanation'] as const) {
    assert.equal(activate(key), false);
  }
  assert.deepEqual(events, []);
});

void test('ambiguous targets fail before clicking either control', () => {
  const { events, activate } = fixture('<button data-open-subject="pr"></button>'.repeat(2));
  assert.throws(() => activate('openPr'), /Multiple visible controls.*data-open-subject/);
  assert.deepEqual(events, []);
});
