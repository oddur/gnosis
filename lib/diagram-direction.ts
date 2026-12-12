/**
 * Architecture diagrams that would be too wide for the code column are drawn top to bottom instead (docs/diagrams.md).
 * A long `flowchart LR` chain scaled into a 500–700px column shrinks its labels below reading size; the same source
 * with `TB` usually fits at full size. The reader's inline stack (components/ExplanationDiagrams.tsx) and the reviewer's
 * offscreen render (src/diagram-render.ts) share this rule, so the reviewer judges what the reader sees inline. The
 * expanded view keeps the author's direction.
 */

/** Mermaid's base label size in explanation diagrams (lib/diagram-theme.ts mermaidThemeVariables). */
export const BASE_LABEL_PX = 14;
/** The smallest effective label size a diagram may scale to in its column before it is drawn top to bottom. */
export const READABLE_LABEL_PX = 11;
/** The column width the reviewer's render assumes: a typical code column beside the narrative. */
export const REVIEW_COLUMN_WIDTH = 640;
/** Column widths are compared in steps of this size, so resizing the split does not decide again on every pixel. */
export const COLUMN_BUCKET_PX = 40;
/** A top-to-bottom drawing taller than this once scaled is not an improvement (the reviewer's MAX_HEIGHT). */
const MAX_INLINE_HEIGHT = 1700;
/** How much larger the top-to-bottom labels must be to replace the author's drawing. */
const MIN_GAIN_PX = 0.5;

export interface DiagramSize {
  width: number;
  height: number;
}

/** The column width at the bottom of its bucket. */
export const columnBucket = (width: number) => Math.max(0, Math.floor(width / COLUMN_BUCKET_PX) * COLUMN_BUCKET_PX);

/** A label's effective size once a drawing of this width is scaled down to fit the column (never scaled up). */
export const effectiveLabelPx = (naturalWidth: number, columnWidth: number) =>
  naturalWidth > 0 && columnWidth > 0 ? BASE_LABEL_PX * Math.min(1, columnWidth / naturalWidth) : BASE_LABEL_PX;

/**
 * Which drawing an architecture diagram shows in a column: 'original' when it fits at a readable size, else 'TB'.
 * Without `topToBottom` the answer says whether a top-to-bottom drawing is worth rendering; with it, whether that
 * drawing should replace the original (its labels are larger once fitted, and it is not too tall).
 */
export function preferredDirection(
  original: DiagramSize,
  columnWidth: number,
  topToBottom?: DiagramSize
): 'original' | 'TB' {
  const before = effectiveLabelPx(original.width, columnWidth);
  if (!(original.width > 0) || !(columnWidth > 0) || before >= READABLE_LABEL_PX) return 'original';
  if (!topToBottom) return 'TB';
  if (!(topToBottom.width > 0)) return 'original';
  const after = effectiveLabelPx(topToBottom.width, columnWidth);
  const scaledHeight = topToBottom.height * Math.min(1, columnWidth / topToBottom.width);
  return after >= before + MIN_GAIN_PX && scaledHeight <= MAX_INLINE_HEIGHT ? 'TB' : 'original';
}

/**
 * The source with its flowchart header turned top to bottom: only the first statement, and only when it is
 * `flowchart LR|RL` or `graph LR|RL`, or a state or class diagram's first `direction LR|RL` line. Undefined when there is
 * nothing to turn (already vertical, or a sequence).
 * Subgraph `direction` lines and everything else stay as written.
 */
export function topToBottomSource(source: string): string | undefined {
  const lines = source.split('\n');
  const index = lines.findIndex((line) => line.trim() !== '' && !line.trim().startsWith('%%'));
  if (index < 0) return undefined;
  // A state or class diagram says its direction on a `direction LR` line of its own (lib/state-diagram.ts,
  // lib/class-diagram.ts): the first one, at the top level, turns.
  if (/^\s*(?:stateDiagram(?:-v2)?|classDiagram(?:-v2)?)\b/.test(lines[index])) {
    const at = lines.findIndex((line, i) => i > index && /^\s*direction\s+(?:LR|RL)\s*$/i.test(line));
    if (at < 0) return undefined;
    lines[at] = lines[at].replace(/direction\s+(?:LR|RL)/i, 'direction TB');
    return lines.join('\n');
  }
  const turned = lines[index].replace(/^(\s*(?:flowchart|graph)\s+)(?:LR|RL)\b/i, '$1TB');
  if (turned === lines[index]) return undefined;
  lines[index] = turned;
  return lines.join('\n');
}

/** A rendered SVG's natural size, from its root viewBox. Undefined when it has none. */
export function svgNaturalSize(svg: string): DiagramSize | undefined {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  const box = root && /\sviewBox\s*=\s*["']([^"']+)["']/i.exec(root)?.[1];
  if (!box) return undefined;
  const [, , width, height] = box
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return width > 0 && height > 0 ? { width, height } : undefined;
}
