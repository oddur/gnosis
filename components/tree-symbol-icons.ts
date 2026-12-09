import { createFileTreeIconResolver, getBuiltInSpriteSheet, type FileTreeIconConfig } from '@pierre/trees';
import { CODE_END, FILE_MARK, rowCodes, type TreeRowIcon, type TreeRowTint } from '../lib/tree-symbol-paths';
import { DIFF_STAT_COLORS } from './DiffStats';
import { LUCIDE } from './symbol-kind-glyphs';
export { treeIconSvg } from './symbol-kind-glyphs';

/**
 * Icons and looks for the Changes tree's symbol rows (lib/tree-symbol-paths.ts), inside Pierre's shadow DOM:
 * - a symbol row with no children gets its kind icon through Pierre's own icon rules, by the invisible code in its
 *   name, from a sprite of lucide icons (ISC) tinted by the symbol's change;
 * - a row with children is a folder to Pierre, whose icon slot holds only its chevron: CSS adds the kind icon, or for
 *   a file of symbols its file-type icon, after the chevron;
 * - context rows and notes are muted, and the row the reader is in is lit.
 */

const TINT_COLORS: Record<TreeRowTint, string> = {
  added: DIFF_STAT_COLORS.added,
  modified: DIFF_STAT_COLORS.modified,
  removed: DIFF_STAT_COLORS.removed,
  context: 'var(--muted-foreground)',
  muted: 'var(--muted-foreground)',
};
const STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const symbolId = (icon: TreeRowIcon, tint: TreeRowTint) => `gnosis-tree-symbol-${icon}-${tint}`;

/** A string for a CSS attribute selector: the invisible marks escaped, so the rule reads the same in any editor. */
const cssString = (value: string) => `"${value.replace(/[^\w./ -]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}"`;
/** Both spellings of a row's path: Pierre gives a folder's with or without its slash. */
const endsWith = (suffix: string, folder: boolean) =>
  folder ? `[data-item-type="folder"]:is([data-item-path$=${cssString(`${suffix}/`)}], [data-item-path$=${cssString(suffix)}])` : `[data-item-type="file"][data-item-path$=${cssString(suffix)}]`;
const maskOf = (body: string, viewBox: string, attributes = '') =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" ${attributes}>${body}</svg>`)}")`;
const afterIcon = (mask: string, color: string) =>
  `content:"";width:16px;height:16px;flex:none;background:${color};mask:${mask} center / 14px 14px no-repeat;`;

/** The extensions of the languages with symbol rows (lib/tree-symbols.ts), for their files' icons. */
const EXTENSIONS = ['ts', 'mts', 'cts', 'tsx', 'js', 'mjs', 'cjs', 'jsx', 'py', 'pyi', 'go', 'rs', 'java', 'cs'];

let built: { icons: FileTreeIconConfig; css: string } | undefined;
/** The tree's icon rules and CSS, made once. */
export function treeSymbolLook(): { icons: FileTreeIconConfig; css: string } {
  if (built) return built;
  const codes = rowCodes();
  const sprite = codes
    .map(({ icon, tint }) => `<symbol id="${symbolId(icon, tint)}" viewBox="0 0 24 24"><g ${STROKE} style="color:${TINT_COLORS[tint]}">${LUCIDE[icon]}</g></symbol>`)
    .join('');
  const icons: FileTreeIconConfig = {
    set: 'complete',
    colored: true,
    spriteSheet: `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">${sprite}</svg>`,
    byFileNameContains: Object.fromEntries(codes.map(({ icon, tint, code }) => [code, { name: symbolId(icon, tint), viewBox: '0 0 24 24' }])),
  };
  // A folder row of symbols, or of a file, shows its chevron and then its own icon.
  const rules: string[] = [];
  for (const { icon, tint, code } of codes) {
    rules.push(`${endsWith(code, true)} > [data-item-section="icon"] { width:auto; gap:2px; }`);
    rules.push(`${endsWith(code, true)} > [data-item-section="icon"]::after { ${afterIcon(maskOf(`<g ${STROKE.replace('currentColor', 'black')}>${LUCIDE[icon]}</g>`, '0 0 24 24'), TINT_COLORS[tint])} }`);
    if (tint === 'context' || tint === 'muted')
      rules.push(`:is(${endsWith(code, true)}, ${endsWith(code, false)}) > [data-item-section="content"] { color:var(--muted-foreground); }`);
  }
  // "Loading symbols…" turns its loader, as the app's spinners do (.loading-spinner): Pierre's sprite icons are still,
  // and a still loader reads as stuck. Reduced motion keeps it still.
  const loading = codes.filter(({ icon }) => icon === 'loading').map(({ code }) => endsWith(code, false));
  if (loading.length) {
    rules.push(`@keyframes gnosis-tree-loading-spin { to { transform: rotate(360deg); } }`);
    rules.push(`:is(${loading.join(', ')}) > [data-item-section="icon"] svg { animation: gnosis-tree-loading-spin 1.1s linear infinite; transform-origin: 50% 50%; }`);
    rules.push(`@media (prefers-reduced-motion: reduce) { :is(${loading.join(', ')}) > [data-item-section="icon"] svg { animation: none; } }`);
  }
  // A file of symbols keeps its file-type icon, from Pierre's own set.
  const resolver = createFileTreeIconResolver({ set: 'complete', colored: true });
  const spriteSheet = getBuiltInSpriteSheet('complete');
  for (const extension of EXTENSIONS) {
    const resolved = resolver.resolveIcon('file-tree-icon-file', `file.${extension}`);
    const symbol = new RegExp(`<symbol id="${resolved.name}" viewBox="([^"]+)">([\\s\\S]*?)</symbol>`).exec(spriteSheet);
    if (!symbol) continue;
    const body = symbol[2].replaceAll('currentColor', 'black').replaceAll('currentcolor', 'black');
    const color = resolved.token ? `var(--trees-file-icon-color-${resolved.token}, var(--trees-fg-muted))` : 'var(--trees-fg-muted)';
    const row = endsWith(`.${extension}${FILE_MARK}`, true);
    rules.push(`${row} > [data-item-section="icon"] { width:auto; gap:2px; }`);
    rules.push(`${row} > [data-item-section="icon"]::after { ${afterIcon(maskOf(body, symbol[1]), color).replace('14px 14px', '16px 16px')} }`);
  }
  // A row without children (a plain file, a leaf symbol, Top level) keeps an empty chevron column, so every icon at a
  // depth sits in one column: rows with children show their chevron, then their icon.
  rules.push(`[data-item-type="file"] > [data-item-section="icon"] { margin-inline-start:calc(var(--trees-icon-width) + 2px); }`);
  // The symbol the reader is in (lib/tree-symbol-sync.ts) carries the one status no file has here: a tint of the whole
  // row with a soft ring all round, which follows the row's radius; no bar on its edge (DESIGN.md, No side-stripe
  // indicators). Forced colours drop both, so an outline keeps it marked.
  rules.push(
    `[data-item-git-status="untracked"] { background:color-mix(in oklab, var(--trees-theme-list-active-selection-bg, var(--accent)) 55%, transparent); box-shadow:inset 0 0 0 1px color-mix(in oklab, var(--trees-focus-ring-color) 40%, transparent); }`,
    `@media (forced-colors: active) { [data-item-git-status="untracked"] { outline:1px solid Highlight; outline-offset:-1px; } }`,
    `[data-item-git-status="untracked"] > [data-item-section="content"] { color:var(--trees-fg) !important; font-weight:var(--trees-font-weight-semibold); }`,
    `[data-item-git-status="untracked"] > [data-item-section="icon"] { opacity:1 !important; }`,
    `[data-item-git-status="untracked"] > [data-item-section="git"] { visibility:hidden; }`,
    // Symbol names end-truncate: the start of a name is what reads (a_followed_store_feeds_every…). Pierre's middle
    // truncation suits file names, whose extension it keeps, but halves a long function name and lays its marker over
    // a cut letter. Its two halves flow as one line here, and the content box adds the ellipsis.
    `:is([data-item-path$=${cssString(CODE_END)}], [data-item-path$=${cssString(`${CODE_END}/`)}]) > [data-item-section="content"] { display:block; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }`,
    // Each half is drawn twice, a visible copy and a measuring copy; only the visible one stays, in one inline run.
    `:is([data-item-path$=${cssString(CODE_END)}], [data-item-path$=${cssString(`${CODE_END}/`)}]) > [data-item-section="content"] * { display:contents; direction:ltr; }`,
    `:is([data-item-path$=${cssString(CODE_END)}], [data-item-path$=${cssString(`${CODE_END}/`)}]) > [data-item-section="content"] :is([data-truncate-content="overflow"], [data-truncate-marker-cell], [data-truncate-marker], [data-truncate-fill]) { display:none; }`,
    // Symbol rows have no Git status of their own: the dot that marks a folder holding the lit row stays off them.
    `:is([data-item-path$=${cssString(CODE_END)}], [data-item-path$=${cssString(`${CODE_END}/`)}]) > [data-item-section="git"] { visibility:hidden; }`
  );
  built = { icons, css: rules.join('\n') };
  return built;
}
