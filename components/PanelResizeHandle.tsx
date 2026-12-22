import { useEffect, useRef } from 'react';
import { cn } from '../lib/utils';

/**
 * A focusable separator that resizes the panel beside it: drag it, or focus it and use the arrow keys (Shift for larger
 * steps), Home and End. Double-click resets the default size. A drag belongs to one pointer and ends on release,
 * cancellation or window blur; the new size is committed once, when it ends.
 *
 * The handle sits at the start of a right panel, the end of a left panel, or the top of a bottom drawer.
 */
export function PanelResizeHandle({
  size,
  min,
  max,
  step,
  largeStep = step * 10,
  edge,
  label,
  className,
  onChange,
  onCommit,
  onReset,
}: {
  size: number;
  min: number;
  max: number;
  step: number;
  largeStep?: number;
  edge: 'start' | 'end' | 'top';
  label: string;
  className?: string;
  onChange: (size: number) => void;
  /** The size to keep: `pointer` once a drag ends, `key` on every key press (the caller may debounce those). */
  onCommit: (size: number, via: 'pointer' | 'key') => void;
  onReset?: () => void;
}) {
  const bottom = edge === 'top';
  const position = (event: { clientX: number; clientY: number }) => bottom ? event.clientY : event.clientX;
  const drag = useRef<{ id: number; element: HTMLDivElement; position: number; from: number } | undefined>(undefined);
  const current = useRef({ size, onCommit });
  // A second press at the same place within the double-click time resets: pointer capture can swallow dblclick.
  const lastPress = useRef({ time: -Infinity, position: 0 });
  // While a drag runs, the size it reached stays: a parent render between the last move and the release passes the
  // old size, and taking it would end the drag with no change to commit while the panel shows the dragged size.
  current.current = { size: drag.current ? current.current.size : size, onCommit };
  const clamp = (value: number) => Math.round(Math.max(min, Math.min(max, value)));
  function finish(event?: Event) {
    const active = drag.current;
    if (!active) return;
    drag.current = undefined;
    if (event?.type !== 'pointerup' || current.current.size !== active.from) lastPress.current.time = -Infinity;
    document.documentElement.removeAttribute('data-panel-resizing');
    if (active.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id);
    if (current.current.size !== active.from) current.current.onCommit(current.current.size, 'pointer');
  }
  useEffect(() => {
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('blur', finish);
      finish();
    };
  }, []);
  const grow = bottom ? 'ArrowUp' : edge === 'start' ? 'ArrowLeft' : 'ArrowRight';
  const shrink = bottom ? 'ArrowDown' : edge === 'start' ? 'ArrowRight' : 'ArrowLeft';
  return (
    <div
      className={cn('panel-resize-handle', className)}
      data-edge={edge}
      role="separator"
      aria-label={label}
      aria-orientation={bottom ? 'horizontal' : 'vertical'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={`${size} pixels`}
      aria-keyshortcuts={`${grow} ${shrink} Home End${onReset ? ' Enter' : ''}`}
      title={onReset ? `${label}. Double-click to reset.` : label}
      tabIndex={0}
      onKeyDown={(event) => {
        if (drag.current || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        const by = event.shiftKey ? largeStep : step;
        if (event.key === 'Enter' && onReset) {
          event.preventDefault();
          onReset();
          return;
        }
        const next =
          event.key === 'Home'
            ? min
            : event.key === 'End'
              ? max
              : event.key === grow
                ? size + by
                : event.key === shrink
                  ? size - by
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        const value = clamp(next);
        if (value === size) return;
        onChange(value);
        onCommit(value, 'key');
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || drag.current || document.documentElement.hasAttribute('data-panel-resizing')) return;
        event.preventDefault();
        const previous = lastPress.current;
        lastPress.current = { time: event.timeStamp, position: position(event) };
        if (onReset && event.timeStamp - previous.time < 500 && Math.abs(position(event) - previous.position) < 4) {
          lastPress.current = { time: -Infinity, position: 0 };
          onReset();
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        current.current.size = size;
        drag.current = { id: event.pointerId, element: event.currentTarget, position: position(event), from: size };
        // Text in the panels beside the handle must not select while the pointer crosses it.
        document.documentElement.setAttribute('data-panel-resizing', bottom ? 'height' : 'width');
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (active?.id !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const moved = position(event) - active.position;
        const value = clamp(active.from + (edge === 'end' ? moved : -moved));
        if (value === current.current.size) return;
        current.current.size = value;
        onChange(value);
      }}
      onPointerUp={(event) => {
        if (drag.current?.id === event.pointerId) finish(event.nativeEvent);
      }}
      onPointerCancel={(event) => {
        if (drag.current?.id === event.pointerId) finish(event.nativeEvent);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.id === event.pointerId) finish(event.nativeEvent);
      }}
    />
  );
}
