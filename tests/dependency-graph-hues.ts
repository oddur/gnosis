import assert from 'node:assert/strict';

/**
 * The dependency graph's change colours as drawn under `root` (an expression for its card), beside the diff's added
 * and removed inks read from the page (DESIGN.md "Change emphasis"). An expression for the page to evaluate.
 */
export const diffHues = (root: string) =>
  `(()=>{const ink=(v)=>{const p=document.createElement('span');p.style.color='var('+v+')';document.body.append(p);const c=getComputedStyle(p).color;p.remove();return c};` +
  `const at=(sel,prop)=>{const e=${root}.querySelector(sel);return e?getComputedStyle(e)[prop]:'missing '+sel};` +
  `return {added:ink('--color-success'),removed:ink('--color-danger'),summaryAdded:at('.dependency-summary-added','color'),summaryRemoved:at('.dependency-summary-removed','color'),` +
  `nodeAdded:at('svg g.node.added .label-container','stroke'),nodeRemoved:at('svg g.node.removed .label-container','stroke'),` +
  `edgeAdded:at('svg path.edge-thickness-thick','stroke'),edgeRemoved:at('svg path.edge-pattern-dotted','stroke')}})()`;

/** Every added mark in the diff's added hue (`--color-success`), every removed one in its removed hue (`--color-danger`). */
export function assertDiffHues(hues: Record<string, string>): void {
  for (const key of ['summaryAdded', 'nodeAdded', 'edgeAdded']) assert.equal(hues[key], hues.added, `${key} in the diff's added hue: ${JSON.stringify(hues)}`);
  for (const key of ['summaryRemoved', 'nodeRemoved', 'edgeRemoved']) assert.equal(hues[key], hues.removed, `${key} in the diff's removed hue: ${JSON.stringify(hues)}`);
}
