import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

void test('the PR diff’s line lookups skip the rows of Only what changed', async () => {
  const dom = new JSDOM('<main></main>');
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement });
  const { COMPARISON_HOLDER, diffHosts, lineElement } = await import('../lib/diff-line-lookup');
  const document = dom.window.document;
  const main = document.querySelector('main')!;
  /** A rendered diff with one deleted row: old line 4. */
  const host = (parent: Element, name: string) => {
    const element = document.createElement('diffs-container');
    element.dataset.name = name;
    const root = element.attachShadow({ mode: 'open' });
    root.innerHTML = '<div data-code><div data-line="4" data-line-type="change-deletion">-const value3 = 3;</div></div>';
    parent.append(element);
    return element;
  };
  // The comparison comes first in the document, as it does when it replaces the hunk above another.
  const holder = document.createElement('div');
  holder.setAttribute(COMPARISON_HOLDER.slice(1, -1), '');
  main.append(holder);
  host(holder, 'comparison');
  host(main, 'pr');
  assert.deepEqual(diffHosts(main).map((one) => one.dataset.name), ['pr'], 'only the PR diff’s hosts');
  const row = lineElement(main, 'before', 4);
  assert.equal(row?.getRootNode() && (row.getRootNode() as ShadowRoot).host.getAttribute('data-name'), 'pr', 'a left-side jump finds the PR diff’s row');
  holder.remove();
  main.querySelector('diffs-container')!.remove();
  assert.equal(lineElement(main, 'before', 4), undefined);
});
