import type { Hast } from './token-gradient';
import type { LineMark, TokenMarks } from './token-diff';

/**
 * Paints token marks (lib/token-diff.ts) on the lines Pierre is about to write (lib/diff-token-flatten.ts), in place of
 * Pierre's own word marks. A mark is the same element Pierre uses for its word marks, a `data-diff-span` span around
 * the token spans it covers, so it looks the same, dims with quiet and moved lines, and leaves the text alone: find,
 * selection and copy read the line as before. Painted lines and marks also carry `data-token-diff`, for the checks.
 *
 * Pierre keeps a diff's rendered lines in its cache and hands the same line objects back on the next render. Each
 * changed line's children as Pierre made them are kept here the first time a line is seen, so every render starts
 * from Pierre's own line: marks that land, change or leave, and the one-text-node flattening that runs next
 * (lib/token-gradient.ts), never build on an earlier render's changes.
 */

/** Set on a diff's options: the marks of its file's compared blocks (lib/token-diff.ts `lineMarks`). */
export const TOKEN_MARKS = 'gnosisTokenMarks';
export const TOKEN_DIFF_ATTRIBUTE = 'data-token-diff';
const SPAN = 'data-diff-span';

const pierreChildren = new WeakMap<Hast, Hast[]>();

/** The token spans of a line, with Pierre's word-mark wrappers taken off; undefined for any other shape. */
function tokenLeaves(children: readonly Hast[]): Hast[] | undefined {
  const leaves: Hast[] = [];
  for (const child of children) {
    if (child.type === 'text') leaves.push(child);
    else if (child.type === 'element' && child.properties?.[SPAN] != null && child.children) {
      for (const inner of child.children) {
        if (!isLeaf(inner)) return undefined;
        leaves.push(inner);
      }
    } else if (isLeaf(child)) leaves.push(child);
    else return undefined;
  }
  return leaves;
}
const isLeaf = (node: Hast) =>
  node.type === 'text' || (node.type === 'element' && node.children?.length === 1 && node.children[0].type === 'text');
const leafText = (node: Hast) => (node.type === 'text' ? (node.value ?? '') : (node.children?.[0].value ?? ''));
/** A leaf with part of its text: a token span keeps its style. */
const sliced = (node: Hast, text: string): Hast =>
  node.type === 'text' ? { type: 'text', value: text } : { ...node, children: [{ type: 'text', value: text }] };

/**
 * A line's children with `mark` painted, from Pierre's children; undefined when the line does not match the mark (a
 * different length: another text than the one compared) or has a shape this does not know.
 */
export function paintLine(children: readonly Hast[], mark: LineMark): Hast[] | undefined {
  const leaves = tokenLeaves(children);
  if (!leaves) return undefined;
  let length = 0;
  for (const leaf of leaves) length += leafText(leaf).length;
  const last = leaves.at(-1);
  // Pierre may end a line with its line break or a carriage return, which the comparison left out.
  const tail = last ? /\r?\n?$/.exec(leafText(last))?.[0].length ?? 0 : 0;
  if (length !== mark[0] && length - tail !== mark[0]) return undefined;
  const ranges: [number, number][] = [];
  for (let i = 1; i + 1 < mark.length; i += 2) if (mark[i + 1] > mark[i]) ranges.push([mark[i], mark[i + 1]]);
  const out: Hast[] = [];
  let wrapper: Hast | undefined;
  let r = 0;
  let column = 0;
  for (const leaf of leaves) {
    const text = leafText(leaf);
    let at = 0;
    while (at < text.length) {
      while (r < ranges.length && ranges[r][1] <= column + at) r++;
      const range = ranges[r];
      const inside = !!range && range[0] <= column + at;
      const stop = !range ? text.length : inside ? Math.min(text.length, range[1] - column) : Math.min(text.length, range[0] - column);
      const piece = at === 0 && stop === text.length ? leaf : sliced(leaf, text.slice(at, stop));
      if (inside) {
        if (!wrapper) {
          wrapper = { type: 'element', tagName: 'span', properties: { [SPAN]: '', [TOKEN_DIFF_ATTRIBUTE]: '' }, children: [] };
          out.push(wrapper);
        }
        wrapper.children?.push(piece);
      } else {
        wrapper = undefined;
        out.push(piece);
      }
      at = stop;
      if (inside && column + at >= range[1]) wrapper = undefined;
    }
    column += text.length;
  }
  return out;
}

/** Paints a diff's lines in place, before Pierre writes them. Lines with no mark go back to Pierre's own. */
export function paintLines(lines: readonly Hast[] | undefined, marks: TokenMarks | undefined) {
  if (!lines) return;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const props = line.properties;
    const type = props?.['data-line-type'];
    const side = type === 'change-deletion' ? 'b' : type === 'change-addition' ? 'a' : undefined;
    if (!side || !props || !line.children) continue;
    // Kept before the flattening runs, even with no marks yet: marks that land later paint Pierre's token spans.
    let own = pierreChildren.get(line);
    if (!own) pierreChildren.set(line, (own = line.children));
    const mark = marks?.lines.get(`${side}${String(props['data-line'])}`);
    const painted = mark && paintLine(own, mark);
    line.children = painted ?? own;
    if (painted) props['data-token-diff'] = '';
    else delete props['data-token-diff'];
  }
}
