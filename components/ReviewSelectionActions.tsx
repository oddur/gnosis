import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { PopoverManager, setPopoverPositionStyles } from '@pierre/diffs/edit';
import { Bot, Copy, CornerDownRight } from 'lucide-react';
import { SUGGESTION_DRAFT_MAX_INSTRUCTION } from '../lib/chat-context';
import type { SelectionPlace } from '../lib/selection-suggest';
import { reviewCodeSelection } from './ReviewDiff';
import { diffSelectionRange, formatChatSelection, type SelectedDiffLine } from '../lib/chat-selection';
import { codeLine, datasetUp, lineOf, textOffsetIn } from '../lib/diff-code-dom';
import { resolveDiffIdentifier, type DiffIdentifier, type DiffPlace } from '../lib/diff-symbol-jump';
import { diffNameAt, useDiffSymbolLinks } from './DiffSymbolLinks';

interface CodeSelection {
  text: string;
  /** Where it sits: the file and the selected rows' lines, for the chip and the question. */
  path?: string;
  /** The `data-suggest-scope` around the diff it starts in. */
  scope?: string;
  lines: SelectedDiffLine[];
  range: Range;
  backward: boolean;
  root: Node;
  /** The selection is exactly one name on one row: "Go to <name>" when it resolves (components/DiffSymbolLinks.tsx). */
  name?: { identifier: DiffIdentifier; place: DiffPlace };
}

/** The file a diff row belongs to: tagged on the row, or on a group around the diff's shadow host. */
const filePathOf = (node: Node) => datasetUp(node, 'filePath');

/** Read code only, preserving partial lines and indentation but excluding gutter/annotation text. */
function selectedCode(container: HTMLElement): CodeSelection | null {
  const selection = reviewCodeSelection(container);
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const start = codeLine(range.startContainer),
    end = codeLine(range.endContainer);
  if (!start || !end) return null;
  const root = start.getRootNode();
  if (!container.contains(root instanceof ShadowRoot ? root.host : start)) return null;
  const column = start.closest('[data-code]') ?? start.parentElement;
  if (!column || !column.contains(end)) return null;
  const parts: string[] = [];
  const lines: SelectedDiffLine[] = [];
  for (const line of column.querySelectorAll<HTMLElement>('[data-line], [data-line-number], [data-base-line]')) {
    if (!range.intersectsNode(line)) continue;
    const row = lineOf(line);
    if (row) lines.push(row);
    const part = document.createRange();
    part.selectNodeContents(line);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
      part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    if (!part.collapsed) parts.push(part.toString().replace(/\n$/, ''));
  }
  const text = parts.join('\n');
  if (!text.trim()) return null;
  let name: CodeSelection['name'];
  if (start === end && /^[A-Za-z_$][\w$]*$/.test(text)) {
    const column = textOffsetIn(start, range.startContainer, range.startOffset);
    const found = diffNameAt(start, column);
    if (found && found.identifier.start === column && found.identifier.end === column + text.length) name = found;
  }
  return {
    name,
    text,
    path: filePathOf(start),
    scope: datasetUp(start, 'suggestScope'),
    lines,
    range: range.cloneRange(),
    backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
    root,
  };
}

export type { SelectionPlace };
/**
 * Suggest a change… (#405, phase 5): chat drafts replacement text for the selected new lines, which lands in the
 * comment composer as an unsaved draft. `problem` says why a selection can't take one (no provider, old lines, lines
 * outside the diff); the button then stays, disabled, with the reason.
 */
export interface SelectionSuggest {
  problem: (place: SelectionPlace) => string | undefined;
  onSuggest: (place: SelectionPlace, instruction: string) => void;
}

/** Pierre's editor selection hook requires editing. Reuse its public placement engine for read-only diffs. */
export function ReviewSelectionActions({
  containerRef,
  onAsk,
  resetKey,
  path,
  url,
  suggest,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  /** The selection as lib/chat-selection.ts formats it: its file and lines first, then the code. */
  onAsk: (text: string) => void;
  resetKey: string;
  /** The file, when the diff does not tag its rows or groups with one. */
  path?: string;
  /** The PR the file belongs to, for "Go to <name>" (a stack lists several). */
  url?: string;
  suggest?: SelectionSuggest;
}) {
  const symbolLinks = useDiffSymbolLinks();
  const [selection, setSelection] = useState<CodeSelection | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  // Suggest a change…: the instruction field replaces the actions until it is sent or cancelled.
  const [instructing, setInstructing] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [suggestNote, setSuggestNote] = useState('');
  const popoverRef = useRef<HTMLDivElement>(null);
  const dismissed = useRef(false);
  // While the instruction field has the keyboard, the page selection may change under it: keep the one it is for.
  const held = useRef(false);
  held.current = instructing;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setSelection(null);
    let dragging = false,
      frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (dragging || dismissed.current || held.current) return;
        const next = selectedCode(container);
        setSelection((current) => {
          if (
            current &&
            next &&
            current.text === next.text &&
            current.backward === next.backward &&
            current.range.startContainer === next.range.startContainer &&
            current.range.startOffset === next.range.startOffset &&
            current.range.endContainer === next.range.endContainer &&
            current.range.endOffset === next.range.endOffset
          )
            return current;
          return next;
        });
      });
    };
    const down = (event: PointerEvent) => {
      if (popoverRef.current && event.composedPath().includes(popoverRef.current)) return;
      dragging = true;
      dismissed.current = false;
      held.current = false;
      setSelection(null);
    };
    const up = (event: Event) => {
      if (popoverRef.current && event.composedPath().includes(popoverRef.current)) return;
      dragging = false;
      update();
    };
    const keyUp = (event: KeyboardEvent) => {
      if (!popoverRef.current || !event.composedPath().includes(popoverRef.current)) update();
    };
    const changed = () => {
      dismissed.current = false;
      update();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dismissed.current = true;
      setSelection(null);
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up);
    document.addEventListener('mouseup', up);
    document.addEventListener('selectionchange', changed);
    document.addEventListener('keyup', keyUp);
    document.addEventListener('keydown', escape);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('mouseup', up);
      document.removeEventListener('selectionchange', changed);
      document.removeEventListener('keyup', keyUp);
      document.removeEventListener('keydown', escape);
    };
  }, [containerRef, resetKey]);

  // Escape in the instruction field goes back to the actions, the selection kept. It is caught first (window, capture
  // phase), so the page's own Escape handlers (closing this bar, a panel or a dialog) never see it.
  useEffect(() => {
    if (!instructing) return;
    const back = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !popoverRef.current || !event.composedPath().includes(popoverRef.current)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setInstructing(false);
    };
    window.addEventListener('keydown', back, true);
    return () => window.removeEventListener('keydown', back, true);
  }, [instructing]);
  useEffect(() => {
    setCopyStatus('');
    setInstructing(false);
    setInstruction('');
    setSuggestNote('');
  }, [selection]);

  useLayoutEffect(() => {
    const container = containerRef.current,
      popover = popoverRef.current;
    if (!selection || !container || !popover) return;
    const current = selection;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    const manager = new PopoverManager({ hasActivePopover: () => true, updateActivePopover: schedule });
    manager.setViewportElements(container, container);
    function position() {
      if (!popover || !container) return;
      const rects = Array.from(current.range.getClientRects()).filter((rect) => rect.width && rect.height);
      const bounds = manager.getPlacementBounds();
      const origin = container.getBoundingClientRect();
      if (!current.range.startContainer.isConnected || !rects.length || !bounds) {
        setSelection(null);
        return;
      }
      const viewport = {
        top: Math.max(8, origin.top + bounds.top - container.scrollTop),
        bottom: Math.min(innerHeight - 8, origin.top + bounds.bottom - container.scrollTop),
        left: Math.max(8, origin.left + bounds.left - container.scrollLeft),
        right: Math.min(innerWidth - 8, origin.left + bounds.right - container.scrollLeft),
      };
      const visible = rects.some(
        (r) => r.bottom > viewport.top && r.top < viewport.bottom && r.right > viewport.left && r.left < viewport.right
      );
      popover.hidden = !visible;
      if (!visible) return;
      const anchor = current.backward ? rects[0] : rects[rects.length - 1];
      const height = popover.offsetHeight,
        gap = 6;
      const below = { top: anchor.bottom + gap, bottom: anchor.bottom + gap + height };
      const above = { top: anchor.top - gap - height, bottom: anchor.top - gap };
      const fallback =
        manager.choosePlacement({
          preferred: current.backward ? above : below,
          fallback: current.backward ? below : above,
          viewport,
          popoverHeight: height,
          atDocumentEdge: false,
        }) === 'fallback';
      const placeAbove = current.backward !== fallback;
      const y = placeAbove ? anchor.top - gap : anchor.bottom + gap;
      setPopoverPositionStyles(popover, {
        gutterWidth: 0,
        placeAbove,
        viewport,
        x: anchor.left,
        y: Math.max(viewport.top + (placeAbove ? height : 0), Math.min(y, viewport.bottom - (placeAbove ? 0 : height))),
      });
      popover.style.setProperty('--selection-action-width', `${popover.offsetWidth}px`);
      popover.style.visibility = 'visible';
    }
    const resized = () => {
      manager.cleanUp();
      manager.setViewportElements(container, container);
      schedule();
    };
    const observer = new ResizeObserver(resized);
    observer.observe(container);
    observer.observe(popover);
    observer.observe(document.body);
    const mutations = new MutationObserver(resized);
    mutations.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    mutations.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    document.fonts.addEventListener('loadingdone', resized);
    // Pierre watches the nearest scroller; the portal also needs outer-page scrolls.
    window.addEventListener('scroll', resized, true);
    selection.root.addEventListener('scroll', schedule, true);
    position();
    return () => {
      cancelAnimationFrame(frame);
      manager.cleanUp();
      observer.disconnect();
      mutations.disconnect();
      document.fonts.removeEventListener('loadingdone', resized);
      window.removeEventListener('scroll', resized, true);
      selection.root.removeEventListener('scroll', schedule, true);
    };
  }, [selection, containerRef]);

  if (!selection) return null;
  const place: SelectionPlace = { path: selection.path ?? path, lines: selection.lines, code: selection.text, scope: selection.scope };
  const suggestProblem = suggest?.problem(place);
  const goTo =
    symbolLinks && selection.name
      ? resolveDiffIdentifier(symbolLinks.resolver, selection.name.identifier, {
          ...selection.name.place,
          path: selection.name.place.path ?? path,
          url,
        })
      : undefined;
  const close = () => {
    dismissed.current = true;
    held.current = false;
    setSelection(null);
  };
  // The instruction field takes clicks; elsewhere a press keeps the page selection.
  const keepSelection = (event: { target: EventTarget; preventDefault: () => void }) => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  };
  const note = suggestNote && (
    <span role="alert" className="review-selection-note">
      {suggestNote}
    </span>
  );
  return createPortal(
    <div
      ref={popoverRef}
      className="review-selection-actions"
      role="group"
      aria-label={instructing ? 'Suggest a change' : 'Code selection actions'}
      onPointerDown={keepSelection}
      onMouseDown={keepSelection}
    >
      {instructing && suggest ? (
        <form
          className="review-selection-suggest"
          onSubmit={(event) => {
            event.preventDefault();
            const problem = suggest.problem(place);
            if (problem) {
              setSuggestNote(problem);
              return;
            }
            suggest.onSuggest(place, instruction.trim());
            close();
          }}
        >
          <Bot size={14} aria-hidden="true" />
          <input
            autoFocus
            aria-label="What to change (optional)"
            placeholder="What to change (optional)"
            maxLength={SUGGESTION_DRAFT_MAX_INSTRUCTION}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
          />
          <button type="submit" className="review-selection-ask">
            Draft
          </button>
          <button type="button" onClick={() => setInstructing(false)}>
            Cancel
          </button>
          {note}
        </form>
      ) : (
        <>
          <button
            className="review-selection-ask"
            onClick={() => {
              onAsk(
                formatChatSelection({
                  code: selection.text,
                  path: selection.path ?? path,
                  ...diffSelectionRange(selection.lines),
                })
              );
              close();
            }}
          >
            <Bot size={14} aria-hidden="true" /> Ask about this
          </button>
          {suggest && (
            <button
              data-suggest-a-change
              // aria-disabled, not disabled: the reason stays in its tooltip and is read out on a press.
              aria-disabled={suggestProblem ? true : undefined}
              data-unavailable={suggestProblem ? '' : undefined}
              title={suggestProblem ?? 'Ask chat to draft a suggested change to these lines'}
              onClick={() => {
                if (suggestProblem) setSuggestNote(suggestProblem);
                else {
                  setSuggestNote('');
                  setInstructing(true);
                }
              }}
            >
              <Bot size={14} aria-hidden="true" /> Suggest a change…
            </button>
          )}
          {goTo && symbolLinks && (
            <button
              data-symbol-go={goTo.id}
              title={`Go to ${goTo.name} in ${goTo.path}`}
              onClick={() => {
                close();
                symbolLinks.open(goTo);
              }}
            >
              <CornerDownRight size={14} aria-hidden="true" /> Go to {goTo.name}
            </button>
          )}
          <button
            onClick={() => {
              void navigator.clipboard
                .writeText(selection.text)
                .then(() => setCopyStatus('Copied'))
                .catch(() => setCopyStatus('Could not copy'));
            }}
          >
            <Copy size={14} /> <span role="status">{copyStatus || 'Copy'}</span>
          </button>
          {note}
        </>
      )}
    </div>,
    document.body
  );
}
