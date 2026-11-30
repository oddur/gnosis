import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Check, Copy, Maximize2, RotateCcw, Scan, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from './ui/button';
import { namespaceSVG } from '../lib/svg-ids';
import { settledObserver } from '../lib/resize-activity';
import {
  MAX_SCALE,
  ZOOM_STEP,
  clampView,
  expandedView,
  fitView,
  keyAction,
  minScale,
  panBy,
  previewLayout,
  svgSize,
  wheelZoomFactor,
  zoomAt,
  type View,
} from '../lib/diagram-view';

/** A pan-and-zoom canvas for a rendered diagram. Inline (`preview`) it renders at a readable scale inside a box as
 * tall as the diagram, so nothing is cut off vertically; a wide diagram pans sideways, and a vertical wheel always
 * scrolls the page. `expanded` fills its container and plain
 * wheel pans. Drag pans, ⌘/Ctrl-wheel and pinch zoom at the pointer, and the focused canvas takes arrows, + / − and 0.
 * Panning moves the art with a CSS transform; the SVG itself is not re-rendered. */
export function DiagramCanvas({
  svg,
  source,
  mode,
  onExpand,
  expandRef,
  expanded,
}: {
  svg: string;
  source: string;
  mode: 'preview' | 'expanded';
  onExpand?: () => void;
  expandRef?: Ref<HTMLButtonElement>;
  expanded?: boolean;
}) {
  const hintId = useId();
  const instanceId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const art = useMemo(() => svgSize(svg), [svg]);
  // A preview and its expanded copy are mounted together: give each copy its own marker and style IDs.
  const markup = useMemo(
    () => <div className="diagram-canvas-svg" dangerouslySetInnerHTML={{ __html: namespaceSVG(svg, instanceId) }} />,
    [svg, instanceId]
  );
  const [width, setWidth] = useState(0);
  const [fillHeight, setFillHeight] = useState(0);
  // Undefined until the reader pans or zooms: until then the view follows the box size.
  const [moved, setMoved] = useState<View>();
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; view: View } | undefined>(undefined);

  const preview = mode === 'preview' ? previewLayout(art, width) : undefined;
  const box = { width, height: preview ? preview.height : fillHeight };
  const initial = preview ? preview.view : expandedView(art, box);
  const view = moved ? clampView(moved, art, box) : initial;
  const latest = useRef({ view, box });
  latest.current = { view, box };
  // Events can arrive faster than renders (key repeat, wheel): each one starts from the last view, not the rendered one.
  const move = (next?: View) => {
    latest.current = { ...latest.current, view: next ?? initial };
    setMoved(next);
  };

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      if (mode === 'expanded') setFillHeight(el.clientHeight);
    };
    measure();
    // Fit once a window resize settles; pane changes apply at once.
    const observer = settledObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode]);

  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    // Wheel zoom must cancel the page's own zoom and scroll, so it needs a non-passive listener.
    const onWheel = (event: WheelEvent) => {
      const { view: current, box: size } = latest.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        move(zoomAt(current, current.scale * wheelZoomFactor(event.deltaY, event.deltaMode), point, art, size));
      } else if (mode === 'expanded') {
        event.preventDefault();
        move(panBy(current, -event.deltaX, -event.deltaY, art, size));
      } else if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        // Inline, a sideways swipe pans a wide diagram; a vertical wheel always scrolls the page.
        const next = panBy(current, -event.deltaX, 0, art, size);
        if (next.x !== current.x) {
          event.preventDefault();
          move(next);
        }
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [art, mode]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  function stopDragging(id = drag.current?.id) {
    if (id === undefined || drag.current?.id !== id) return;
    drag.current = undefined;
    if (viewport.current?.hasPointerCapture(id)) viewport.current.releasePointerCapture(id);
    setDragging(false);
  }
  useEffect(() => {
    const stop = () => stopDragging();
    window.addEventListener('blur', stop);
    return () => window.removeEventListener('blur', stop);
  }, []);

  const center = { x: box.width / 2, y: box.height / 2 };
  const low = minScale(art, box);
  const zoom = (factor: number) => {
    const current = latest.current.view;
    move(zoomAt(current, current.scale * factor, center, art, box));
  };

  return (
    <div
      ref={root}
      className="diagram-canvas"
      data-mode={mode}
      data-scale={view.scale.toFixed(3)}
      data-width={width}
      data-dragging={dragging}
      style={preview ? { height: preview.height } : undefined}
    >
      <div
        ref={viewport}
        className="diagram-canvas-viewport"
        role="group"
        aria-roledescription="diagram canvas"
        aria-label="Diagram"
        aria-describedby={hintId}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
          const action = keyAction(event.key, event.shiftKey);
          if (!action) return;
          if ('pan' in action) {
            const current = latest.current.view;
            const next = panBy(current, action.pan.dx, action.pan.dy, art, box);
            // The focused canvas owns ←/→ even at an edge, so they never fall through to page shortcuts such as the
            // explanation's previous/next section. ↑/↓ at an edge go back to the page, so they still scroll it.
            if (next.x === current.x && next.y === current.y) {
              if (action.pan.dx) event.preventDefault();
              return;
            }
            move(next);
          } else if ('zoom' in action) zoom(action.zoom);
          else move(undefined);
          event.preventDefault();
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.focus({ preventScroll: true });
          setDragging(true);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.id !== event.pointerId) return;
          move(panBy(current.view, event.clientX - current.x, event.clientY - current.y, art, box));
        }}
        onPointerUp={(event) => stopDragging(event.pointerId)}
        onPointerCancel={(event) => stopDragging(event.pointerId)}
        onLostPointerCapture={(event) => stopDragging(event.pointerId)}
      >
        {/* The art mounts with the SVG, before the box is measured: a canvas inside skipped content (content-visibility,
            a collapsed pane) can read 0 wide until it is shown, and the diagram must still be in the document. Its
            position corrects when the width arrives. */}
        <div
          className="diagram-canvas-art"
          style={{
            width: art.width * view.scale,
            height: art.height * view.scale,
            transform: `translate(${view.x}px, ${view.y}px)`,
          }}
        >
          {markup}
        </div>
      </div>
      <span id={hintId} className={mode === 'expanded' ? 'diagram-canvas-hint' : 'sr-only'}>
        {mode === 'expanded'
          ? 'Drag, scroll or use the arrow keys to pan · ⌘-scroll or + / − to zoom · 0 resets'
          : 'Drag or use the arrow keys to pan. Plus and minus zoom, 0 resets.'}
      </span>
      {/* One cluster at the top-right, where a tall diagram starts and the reader is looking. */}
      <div className="diagram-canvas-controls">
        <div className="diagram-canvas-zoom" role="group" aria-label="Diagram zoom">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Zoom out"
            title="Zoom out (−)"
            disabled={view.scale <= low + 1e-6}
            onClick={() => zoom(1 / ZOOM_STEP)}
          >
            <ZoomOut aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Zoom in"
            title="Zoom in (+)"
            disabled={view.scale >= MAX_SCALE - 1e-6}
            onClick={() => zoom(ZOOM_STEP)}
          >
            <ZoomIn aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Fit diagram"
            title="Fit the whole diagram"
            onClick={() => move(fitView(art, box))}
          >
            <Scan aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Reset view"
            title="Reset view (0)"
            disabled={!moved}
            onClick={() => move(undefined)}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
        </div>
        <div className="diagram-canvas-actions">
          {onExpand && (
            <Button
              ref={expandRef}
              variant="outline"
              size="icon-sm"
              aria-label="Expand diagram"
              title="Expand diagram"
              aria-haspopup="dialog"
              aria-expanded={expanded}
              onClick={onExpand}
            >
              <Maximize2 aria-hidden="true" />
            </Button>
          )}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={copied ? 'Copied diagram source' : 'Copy diagram source'}
            title={copied ? 'Copied' : 'Copy diagram source'}
            onClick={() =>
              void navigator.clipboard.writeText(source).then(
                () => setCopied(true),
                () => setCopied(false)
              )
            }
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          </Button>
        </div>
      </div>
    </div>
  );
}
