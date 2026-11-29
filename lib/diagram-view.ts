/** Pan and zoom geometry for diagram canvases (Mermaid previews and their expanded view).
 *
 * A view places the diagram's art inside a box: `scale` multiplies the art's natural size, and `x`/`y` are the
 * art's top-left corner in box pixels. Mermaid renders its labels at 14px, so a scale below `READABLE_SCALE`
 * makes them smaller than caption text: the initial view never goes below it. Readers may zoom out further. */

export interface Size {
  width: number;
  height: number;
}
export interface View {
  scale: number;
  x: number;
  y: number;
}

/** The smallest scale the initial view uses: Mermaid's 14px labels stay at about 12px, the caption size. */
export const READABLE_SCALE = 0.85;
export const MAX_SCALE = 4;
/** Space between the art and the box edge at rest. */
export const DIAGRAM_PADDING = 16;
/** One zoom step (buttons, + and − keys). */
export const ZOOM_STEP = 1.25;
/** One arrow-key pan step in box pixels; Shift pans four steps. */
export const PAN_STEP = 48;

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The scale that shows the whole diagram, never above its natural size. */
export function fitScale(art: Size, box: Size, padding = DIAGRAM_PADDING) {
  return Math.min(
    1,
    Math.max(1, box.width - 2 * padding) / art.width,
    Math.max(1, box.height - 2 * padding) / art.height
  );
}

/** The smallest scale zooming out reaches: the whole diagram, or a quarter of its size when that is smaller. */
export function minScale(art: Size, box: Size, padding = DIAGRAM_PADDING) {
  return Math.min(fitScale(art, box, padding), 0.25);
}

/** The scale that fits the diagram's width, never above its natural size. */
export function fitWidthScale(art: Size, width: number, padding = DIAGRAM_PADDING) {
  return Math.min(1, Math.max(1, width - 2 * padding) / art.width);
}

/** Keeps the art reachable: art larger than the box (with its padding) pans until its far edge meets the padding;
 * art that fits stays centered on that axis, so there is nothing to pan. */
export function clampOffset(offset: number, size: number, box: number, padding = DIAGRAM_PADDING) {
  if (size + 2 * padding <= box) return (box - size) / 2;
  return clamp(offset, box - size - padding, padding);
}

export function clampView(view: View, art: Size, box: Size, padding = DIAGRAM_PADDING): View {
  return {
    scale: view.scale,
    x: clampOffset(view.x, art.width * view.scale, box.width, padding),
    y: clampOffset(view.y, art.height * view.scale, box.height, padding),
  };
}

/** Centered on an axis when the art fits it, else anchored at the start (top or left). */
function place(size: number, box: number, padding: number) {
  return size + 2 * padding <= box ? (box - size) / 2 : padding;
}

/** A view of the whole diagram, centered. */
export function fitView(art: Size, box: Size, padding = DIAGRAM_PADDING): View {
  const scale = fitScale(art, box, padding);
  return {
    scale,
    x: (box.width - art.width * scale) / 2,
    y: (box.height - art.height * scale) / 2,
  };
}

/** The inline preview's box height and starting view. The box is always as tall as the diagram at that scale, so
 * the reader sees the whole height without opening it; only width can overflow. The diagram fits the column's width
 * when its labels stay readable at that scale; otherwise it shows at natural size from the left, and the reader pans
 * sideways to the rest. A narrower diagram is centered. */
export function previewLayout(art: Size, width: number, padding = DIAGRAM_PADDING): { height: number; view: View } {
  const fit = fitWidthScale(art, width, padding);
  const scale = fit >= READABLE_SCALE ? fit : 1;
  return {
    height: Math.ceil(art.height * scale + 2 * padding),
    view: { scale, x: place(art.width * scale, width, padding), y: padding },
  };
}

/** The expanded view's starting view: the whole diagram when its labels stay readable, else the full width when that
 * stays readable, else natural size; the parts that do not fit start at the top-left. */
export function expandedView(art: Size, box: Size, padding = DIAGRAM_PADDING): View {
  const whole = fitScale(art, box, padding);
  if (whole >= READABLE_SCALE) return fitView(art, box, padding);
  const width = fitWidthScale(art, box.width, padding);
  const scale = width >= READABLE_SCALE ? width : 1;
  return {
    scale,
    x: place(art.width * scale, box.width, padding),
    y: place(art.height * scale, box.height, padding),
  };
}

/** Zooms to `scale` (clamped) keeping the art point under `point` (box pixels) still. */
export function zoomAt(
  view: View,
  scale: number,
  point: { x: number; y: number },
  art: Size,
  box: Size,
  padding = DIAGRAM_PADDING
): View {
  const next = clamp(scale, minScale(art, box, padding), MAX_SCALE);
  const ratio = next / view.scale;
  return clampView(
    { scale: next, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio },
    art,
    box,
    padding
  );
}

/** Moves the art by (dx, dy) box pixels, within reach. */
export function panBy(view: View, dx: number, dy: number, art: Size, box: Size, padding = DIAGRAM_PADDING): View {
  return clampView({ ...view, x: view.x + dx, y: view.y + dy }, art, box, padding);
}

/** What a key does to a focused diagram: arrows pan (the art moves the other way, as when scrolling), + and − zoom,
 * 0 resets. Returns undefined for keys the diagram leaves alone. */
export function keyAction(
  key: string,
  shift: boolean
): { pan: { dx: number; dy: number } } | { zoom: number } | { reset: true } | undefined {
  const step = shift ? PAN_STEP * 4 : PAN_STEP;
  switch (key) {
    case 'ArrowLeft':
      return { pan: { dx: step, dy: 0 } };
    case 'ArrowRight':
      return { pan: { dx: -step, dy: 0 } };
    case 'ArrowUp':
      return { pan: { dx: 0, dy: step } };
    case 'ArrowDown':
      return { pan: { dx: 0, dy: -step } };
    case '+':
    case '=':
      return { zoom: ZOOM_STEP };
    case '-':
    case '_':
      return { zoom: 1 / ZOOM_STEP };
    case '0':
      return { reset: true };
    default:
      return undefined;
  }
}

/** The zoom factor for one ⌘/Ctrl-wheel or trackpad-pinch event (Chromium reports a pinch as a Ctrl wheel). */
export function wheelZoomFactor(deltaY: number, deltaMode = 0) {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-clamp(pixels, -100, 100) / 400);
}

/** Reads the natural size from a rendered SVG's viewBox. */
export function svgSize(svg: string): Size {
  const match = /<svg\b[^>]*\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svg);
  const parts =
    (match?.[1] ?? match?.[2])
      ?.trim()
      .split(/[\s,]+/)
      .map(Number) ?? [];
  const valid = Number.isFinite(parts[2]) && parts[2] > 0 && Number.isFinite(parts[3]) && parts[3] > 0;
  return valid ? { width: parts[2], height: parts[3] } : { width: 640, height: 480 };
}
