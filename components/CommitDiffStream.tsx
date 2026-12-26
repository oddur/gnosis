import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useCallback, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import type { PrChangeFile } from '../lib/pr-changes';
import { noteLayout, registerSettled, useVirtualizerSettled } from '../lib/test-settled';
import { registerDiffHeights } from '../lib/diff-heights';
import { captureDiffLineAnchor, diffLineAnchorTop, diffLineHost, diffLineOffsetInRow, followScrollAnchor, keepsPlaceOnRowResize, readerLineCorrection, rowStillDrawing } from '../lib/diff-layout';
import { streamHolds } from '../lib/jump-retry';
import { findStore, type ActiveFindQuery } from '../lib/find-controller';
import { findFold, findMatches, streamFindNotes, streamFindPlan, type FindQuery, type FindStreamPlan } from '../lib/find-in-page';
import type { ViewedEnd } from './ViewedNextButton';

export interface CommitDiffStreamHandle {
  scrollToFile: (key: string) => void;
  preservePosition: () => void;
  /** Keep the diff line at the top of the stream in place while files change height, as on a layout switch. */
  keepAnchor: () => void;
  /**
   * Stops holding a file's top in place after `scrollToFile`: a jump inside the file (the file tree's symbol rows)
   * takes over the scroll, as the reader's own wheel or pointer would.
   */
  releasePosition: () => void;
}
interface StreamFile {
  key: string;
  file: PrChangeFile;
  viewed: boolean;
}
/** One scroll surface, with bounded diff mounts and measured file heights. */
export function CommitDiffStream({
  files: comparison,
  singleFile,
  initialPosition,
  selected,
  onPosition,
  renderFile,
  completion,
  header,
  ref,
}: {
  files: StreamFile[];
  /** Local Work can show just the selected file. Viewed & next still walks the comparison. */
  singleFile?: boolean;
  initialPosition: { key: string; offset: number };
  selected: string;
  onPosition: (key: string, offset: number) => void;
  renderFile: (key: string, next: () => ViewedEnd | undefined) => ReactNode;
  completion?: ReactNode;
  header?: ReactNode;
  ref?: Ref<CommitDiffStreamHandle>;
}) {
  const only = singleFile ? selected : undefined;
  const files = useMemo(
    () => only === undefined ? comparison : comparison.filter((file) => file.key === only),
    [comparison, only]
  );
  const viewport = useRef<HTMLDivElement>(null);
  const headerElement = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  useLayoutEffect(() => {
    const element = headerElement.current;
    if (!element) { setHeaderHeight(0); return; }
    setHeaderHeight(element.getBoundingClientRect().height);
    // Later sizes come from the observer entries, so a window resize forces no extra layout here.
    const observer = new ResizeObserver((entries) => setHeaderHeight(entries[entries.length - 1].borderBoxSize[0].blockSize));
    observer.observe(element);
    return () => observer.disconnect();
  }, [!!header]);
  const initial = useRef(initialPosition);
  // The file whose top the stream holds in place, until the hold ends (lib/jump-retry.ts `streamHolds`).
  const pending = useRef<
    { key: string; offset: number; asked: number; placedAt?: number; released?: boolean; focus?: boolean; placed?: string } | undefined
  >(initial.current.key ? { ...initial.current, asked: Date.now() } : undefined);
  // For the browser checks: a jump to a file has put the file where it was asked, as far as the stream scrolls. The hold
  // (`streamHolds`) may last past that, and only puts the file back there if a row moves; a check that scrolls on its
  // own ends it first, as the reader's wheel does. A layout effect: the jump shows from the commit that mounts the stream.
  useLayoutEffect(
    () =>
      registerSettled('diff-stream-hold', () => {
        const hold = pending.current;
        const el = viewport.current;
        if (!hold || !el || !streamHolds(hold, Date.now()) || !el.checkVisibility()) return true;
        const index = current.current.files.findIndex((f) => f.key === hold.key);
        const item = latestVirtual.current.getVirtualItems().find((row) => row.index === index);
        if (!item) return `${hold.key} is not rendered yet`;
        const wanted = Math.max(0, item.start + Math.min(hold.offset, Math.max(0, item.size - 60)));
        const reach = Math.min(wanted, el.scrollHeight - el.clientHeight);
        return Math.abs(el.scrollTop - reach) <= 1 ? true : `${hold.key} is not placed yet: scrollTop ${el.scrollTop}, asked ${wanted}`;
      }),
    []
  );
  const current = useRef({ files, comparison, onPosition });
  current.current = { files, comparison, onPosition };
  const [focused, setFocused] = useState<string>();
  // Keep interacted discussions alive until leaving this comparison. In-flight
  // writes and unsaved edits must not disappear when their row scrolls offscreen.
  const [discussions, setDiscussions] = useState<Set<string>>(() => new Set());
  function retainDiscussion(target: HTMLElement) {
    if (!target.closest('.github-thread, .changes-comment-composer, .changes-draft-comment')) return;
    const key = target.closest<HTMLElement>('[data-file]')?.dataset.file;
    if (key) setDiscussions((old) => (old.has(key) ? old : new Set([...old, key])));
  }
  // Find on this screen (lib/find-in-page.ts): while the bar has a query, the files whose data matches it mount too, so
  // Chromium's find reaches their lines. Planned when the query changes, from the file in view, and only while the
  // stream shows: a hidden tab mounts nothing for it, and plans when it shows again (a tab switch with the bar open).
  const find = useSyncExternalStore(findStore.subscribe, findStore.get);
  const [findPlan, setFindPlan] = useState<{ query: ActiveFindQuery; plan: FindStreamPlan }>();
  const findPlanRef = useRef(findPlan);
  findPlanRef.current = findPlan;
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    setShown(el.checkVisibility());
    // A hidden tab panel is display: none, so the viewport's size changes as it hides and shows.
    const observer = new ResizeObserver(() => setShown(el.checkVisibility()));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!find || !el?.checkVisibility()) {
      setFindPlan(undefined);
      return;
    }
    const rows = latestVirtual.current.getVirtualItems();
    const top = latestVirtual.current.scrollOffset ?? el.scrollTop;
    const start = (rows.find((row) => row.end > top + 2) ?? rows[0])?.index ?? 0;
    // Viewed files the reader opened show their lines, so they are searched like the others.
    const open = new Set(rows.filter((row) => files[row.index]?.viewed && findRowOpen(el, files[row.index].key)).map((row) => row.index));
    setFindPlan({ query: find, plan: streamFindPlan(files, find, start, new Set(rows.map((row) => row.index)), undefined, open) });
  }, [find, files, shown]);
  const keyAt = useCallback((i: number) => current.current.files[i].key, [only]);
  // The row across the view's top edge when the stream last scrolled, if it showed no line of its diff there and its
  // diff was still drawing (keepsPlaceOnRowResize).
  const drawingAtTop = useRef<string>(undefined);
  const virtual = useVirtualizer({
    count: files.length,
    paddingStart: headerHeight,
    getScrollElement: () => viewport.current,
    getItemKey: keyAt,
    estimateSize: (i) =>
      files[i].viewed
        ? 92
        : Math.min(1200, Math.max(240, (files[i].file.additions + files[i].file.deletions + 8) * 22 + 92)),
    overscan: 2,
    rangeExtractor: (range) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          ...files.flatMap((file, index) => (discussions.has(file.key) ? [index] : [])),
          ...(focused ? [files.findIndex((f) => f.key === focused)].filter((i) => i >= 0) : []),
          ...(findPlan?.plan.mount.filter((i) => i < files.length) ?? []),
        ]),
      ].sort((a, b) => a - b),
  });
  virtual.shouldAdjustScrollPositionOnItemSizeChange ??= (item, _delta, instance) =>
    keepsPlaceOnRowResize(
      { start: item.start, end: item.end, measured: instance.itemSizeCache.has(item.key) },
      { top: instance.scrollOffset ?? 0, backward: instance.scrollDirection === 'backward', drawingAtTop: drawingAtTop.current === item.key }
    );
  useVirtualizerSettled('diff-stream', virtual);
  const latestVirtual = useRef(virtual);
  latestVirtual.current = virtual;
  // The find waits until the planned files have mounted and drawn their lines, and says what the plan left out.
  useLayoutEffect(
    () =>
      findStore.register({
        ready: () => {
          const query = findStore.get();
          const el = viewport.current;
          if (!query || !el?.checkVisibility()) return true;
          const planned = findPlanRef.current;
          if (planned?.query !== query) return false;
          return planned.plan.mount.every((index) => findRowReady(el, current.current.files[index]?.key));
        },
        notes: () => {
          const planned = findPlanRef.current;
          const el = viewport.current;
          if (!planned || planned.query !== findStore.get() || !el?.checkVisibility()) return [];
          let folded = 0;
          let hidden = 0;
          for (const index of planned.plan.content) {
            const row = findRow(el, current.current.files[index]?.key);
            if (!row) continue;
            if (findRowFolded(row)) folded++;
            else if (!findRowShows(row, planned.query)) hidden++;
          }
          return streamFindNotes(planned.plan, folded, hidden);
        },
        more: () => {
          const planned = findPlanRef.current;
          return !!planned && planned.query === findStore.get() && planned.plan.more > 0 && !!viewport.current?.checkVisibility();
        },
      }),
    []
  );
  const items = virtual.getVirtualItems();
  // A filter can hide an edited file while its reply or save is still in flight.
  // Keep the same keyed row (and editor instances) mounted outside the measured list.
  const rows = [
    ...items.map((item) => ({ key: String(item.key), index: item.index, start: item.start, hidden: false })),
    ...[...discussions]
      .filter((key) => !files.some((file) => file.key === key))
      .map((key) => ({ key, index: -1, start: 0, hidden: true })),
  ];
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  // Stable across virtualizer renders, so measuring or moving rows does not re-render their files.
  // Viewed & next goes only forward. With nothing unviewed after the file, it stays: the file says how many earlier
  // files are unviewed, and Go to first goes to the first of them, only when chosen (components/ViewedNextButton.tsx).
  const viewNextUnviewed = useCallback((index: number): ViewedEnd | undefined => {
    const { files, comparison } = current.current;
    const key = files[index]?.key;
    const at = files === comparison ? index : comparison.findIndex((f) => f.key === key);
    const next = comparison.slice(at + 1).find((f) => !f.viewed);
    if (next) {
      jumpRef.current(next.key, 0, true);
      return undefined;
    }
    return {
      // The files before this one now, as the stream has them when the file renders.
      earlier: () => {
        const now = current.current.comparison;
        const at = now.findIndex((f) => f.key === key);
        return now.slice(0, Math.max(0, at)).filter((f) => !f.viewed).length;
      },
      // A file after this one unviewed again (unticked, or a new push): the end no longer holds.
      later: () => {
        const now = current.current.comparison;
        const at = now.findIndex((f) => f.key === key);
        return at >= 0 && now.slice(at + 1).some((f) => !f.viewed);
      },
      goFirst: () => {
        const first = current.current.comparison.find((f) => !f.viewed);
        if (first) jumpRef.current(first.key, 0, true);
      },
    };
  }, []);
  function jump(key: string, offset = 0, focus = false) {
    const index = current.current.files.findIndex((f) => f.key === key);
    if (index < 0) {
      // The next row mounts only after its selection is published.
      if (singleFile && current.current.comparison.some((f) => f.key === key)) {
        stopFollow();
        pending.current = { key, offset, focus, asked: Date.now() };
        current.current.onPosition(key, offset);
      }
      return;
    }
    stopFollow();
    pending.current = { key, offset, focus, asked: Date.now() };
    // Publish the target even if scrolling does not move the viewport. A layout
    // effect may have restored the previous position before this deferred jump.
    current.current.onPosition(key, offset);
    virtual.scrollToIndex(index, { align: 'start' });
  }
  const stopFollowing = useRef<ReturnType<typeof followScrollAnchor>>(undefined);
  /** The line the stream follows, for the browser checks; cleared wherever following stops. */
  const following = useRef<() => number | undefined>(undefined);
  function stopFollow() {
    stopFollowing.current?.();
    stopFollowing.current = undefined;
    following.current = undefined;
  }
  useLayoutEffect(() => () => stopFollow(), []);
  // A find moving to a match scrolls the stream: that scroll wins over a held file top, as the reader's own does.
  useEffect(
    () =>
      findStore.onStep(() => {
        // A hidden stream's held position is not the find's to give up: the match is on the screen that shows.
        if (!viewport.current?.checkVisibility()) return;
        pending.current = undefined;
        stopFollow();
      }),
    []
  );
  // The reader's line keeps its place while the file row it is in changes size above it: a slice drawing at its real
  // height, a hunk's diff filling in. The stream turns off the browser's scroll anchoring (it fights the virtualizer),
  // and the virtualizer only keeps the place for rows wholly above the view. The line at the top of the view is noted
  // whenever the stream stops scrolling, or the app scrolls it; when its row resizes and the line moved inside it, the
  // stream scrolls by as much, in the observer's callback, before the frame paints. The reader's own scrolling, a jump's
  // hold and a layout switch's follow keep the position themselves, so it does nothing then.
  const rowObserver = useRef<{ observe: () => void }>(undefined);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    // The line by its diff host element and line, not the host's index: a slice mounting above it in the row inserts a
    // host before it.
    let reader: { key: string; host: HTMLElement; line: number; offset: number } | undefined;
    let readerScrolling = false;
    // Whether the stream scrolled since the reader's last input (`input`, below).
    let scrolledSinceInput = false;
    let inputFrame = 0;
    let corrected: number | undefined;
    const held = () =>
      readerScrolling || !!stopFollowing.current?.active() || (!!pending.current && streamHolds(pending.current, Date.now()));
    const rowOf = (key: string) => el.querySelector<HTMLElement>(`.commit-stream-row[data-file="${CSS.escape(key)}"]`);
    const note = () => {
      reader = undefined;
      drawingAtTop.current = undefined;
      if (!el.clientHeight) return;
      const top = el.getBoundingClientRect().top;
      const row = [...el.querySelectorAll<HTMLElement>('.commit-stream-row:not([hidden])')].find((row) => {
        const bounds = row.getBoundingClientRect();
        return bounds.top <= top + 1 && bounds.bottom > top + 1;
      });
      const key = row?.dataset.file;
      if (!row || !key) return;
      const anchor = captureDiffLineAnchor(row, top);
      const host = diffLineHost(row, anchor);
      const offset = diffLineOffsetInRow(row, host, anchor.line);
      if (host && anchor.line !== undefined && offset !== undefined) reader = { key, host, line: anchor.line, offset };
      else if (anchor.line === undefined && rowStillDrawing(row)) drawingAtTop.current = key;
    };
    const observed = new Set<Element>();
    const observer = new ResizeObserver(() => {
      if (!reader) return;
      const row = rowOf(reader.key);
      if (!row) {
        reader = undefined;
        return;
      }
      const offset = diffLineOffsetInRow(row, reader.host, reader.line);
      const shift = readerLineCorrection(reader.offset, offset, held());
      if (offset !== undefined) reader.offset = offset;
      if (!shift) return;
      el.scrollTop += shift;
      corrected = el.scrollTop;
      noteLayout({ kind: 'reader-line', where: 'changes', scrollTop: Math.round(el.scrollTop), shift: Math.round(shift), detail: reader.key });
    });
    rowObserver.current = {
      observe() {
        for (const row of observed)
          if (!row.isConnected) {
            observer.unobserve(row);
            observed.delete(row);
          }
        for (const row of el.querySelectorAll('.commit-stream-row'))
          if (!observed.has(row)) {
            observed.add(row);
            observer.observe(row);
          }
      },
    };
    rowObserver.current.observe();
    const scrolled = () => {
      scrolledSinceInput = true;
      // This stream's own correction keeps the line it noted.
      if (corrected !== undefined && Math.abs(el.scrollTop - corrected) <= 1) return;
      corrected = undefined;
      // The reader's scrolling is noted where it ends; the app's scrolls (jumps, aims) at once.
      if (readerScrolling) {
        reader = undefined;
        drawingAtTop.current = undefined;
      } else note();
    };
    const ended = () => {
      readerScrolling = false;
      corrected = undefined;
      note();
    };
    const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    const input = (event: Event) => {
      if (!event.isTrusted) return;
      if (event instanceof KeyboardEvent) {
        const target = event.target as HTMLElement | null;
        if (!SCROLL_KEYS.has(event.key) || target?.isContentEditable || target?.matches('input, textarea, select')) return;
      }
      // A press on the scroller itself is its scrollbar.
      if (event.type === 'pointerdown' && event.target !== el) return;
      readerScrolling = true;
      // Input that does not scroll the stream (a sideways scroll in a wide diff, a wheel at an end, a key a control
      // takes) has no scrollend to end it: unless the stream scrolls within two frames, it was not the reader scrolling.
      scrolledSinceInput = false;
      cancelAnimationFrame(inputFrame);
      inputFrame = requestAnimationFrame(() => {
        inputFrame = requestAnimationFrame(() => {
          inputFrame = 0;
          if (!scrolledSinceInput) readerScrolling = false;
        });
      });
    };
    const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    el.addEventListener('scroll', scrolled, { passive: true });
    el.addEventListener('scrollend', ended, { passive: true });
    for (const type of inputs) el.addEventListener(type, input, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(inputFrame);
      observer.disconnect();
      rowObserver.current = undefined;
      el.removeEventListener('scroll', scrolled);
      el.removeEventListener('scrollend', ended);
      for (const type of inputs) el.removeEventListener(type, input, { capture: true });
    };
  }, []);
  // Rows mount and unmount as the reader scrolls: watch the ones on screen now.
  useLayoutEffect(() => rowObserver.current?.observe());
  function keepAnchor() {
    const el = viewport.current;
    if (!el || !el.clientHeight) return;
    const top = el.getBoundingClientRect().top;
    // Rows are absolutely positioned, so find the one under the top edge by geometry.
    const row = [...el.querySelectorAll<HTMLElement>('.commit-stream-row:not([hidden])')].find((row) => {
      const bounds = row.getBoundingClientRect();
      return bounds.top <= top + 1 && bounds.bottom > top + 1;
    });
    // The commit message above the first file does not change with the layout.
    if (!row?.dataset.file) return;
    const key = row.dataset.file;
    const anchor = captureDiffLineAnchor(row, top);
    pending.current = undefined;
    stopFollow();
    const resolve = () => {
      const current = el.querySelector<HTMLElement>(`.commit-stream-row[data-file="${CSS.escape(key)}"]`);
      return current ? diffLineAnchorTop(el, current, anchor) : undefined;
    };
    following.current = resolve;
    stopFollowing.current = followScrollAnchor(el, resolve);
  }
  // For the browser checks: while the stream follows a line (a layout switch), the line is back where it was.
  useLayoutEffect(
    () =>
      registerSettled('diff-stream-anchor', () => {
        const resolve = following.current;
        const el = viewport.current;
        if (!resolve || !stopFollowing.current?.active() || !el?.isConnected || !el.checkVisibility()) return true;
        const top = resolve();
        if (top === undefined) return 'the followed line is not rendered yet';
        const target = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight));
        return Math.abs(target - el.scrollTop) <= 1 ? true : `the followed line is ${Math.round(target - el.scrollTop)}px from its place`;
      }),
    []
  );
  useImperativeHandle(ref, () => ({ scrollToFile: jump, keepAnchor, releasePosition: () => {
    pending.current = undefined;
  }, preservePosition: () => {
    if (pending.current) return;
    const top = viewport.current?.scrollTop ?? 0;
    const item = virtual.getVirtualItems().find(row => row.end > top + 2);
    if (item) pending.current = { key: String(item.key), offset: top - item.start, asked: Date.now() };
  } }));
  // The same viewport survives file changes. Put the new row at its start before remembering scroll.
  const previousOnly = useRef(only);
  useLayoutEffect(() => {
    if (previousOnly.current === only) return;
    const toggled = previousOnly.current === undefined || only === undefined;
    previousOnly.current = only;
    const key = only ?? selected;
    if (key && pending.current?.key !== key) {
      stopFollow();
      pending.current = { key, offset: toggled ? initialPosition.offset : 0, asked: Date.now() };
    }
  }, [only, selected, initialPosition.offset]);
  useLayoutEffect(() => {
    const target = pending.current;
    if (!target) return;
    // A row a slow machine has not rendered yet is still waited for, not given up on after a fixed time.
    // An ended hold stays the remembered place until the reader moves (as before #447): dropping it made the stream
    // report the row at its top instead, which re-rendered the view on every scroll frame and lost a file placed short.
    if (!streamHolds(target, Date.now())) return;
    const index = files.findIndex((f) => f.key === target.key);
    if (index < 0) {
      pending.current = undefined;
      return;
    }
    const item = items.find((item) => item.index === index);
    if (!item) {
      virtual.scrollToIndex(index, { align: 'start' });
      return;
    }
    const el = viewport.current;
    // Re-placed only when the row moved or resized since the last placement. A render that changed neither must not
    // undo a scroll made since, such as find in page or a link scrolling the stream: before the layout switch's
    // anchor reads the top line, an unrelated render put the file's top back (--changes, unified → split).
    const placement = `${item.start}:${item.size}`;
    if (el && target.placed !== placement && target.placed !== `${placement}:${el.scrollHeight}`) {
      const wanted = Math.max(0, item.start + Math.min(target.offset, Math.max(0, item.size - 60)));
      el.scrollTop = wanted;
      // Landed: done until the row moves. Short, because the stream is not yet tall enough (rows below still at their
      // estimates), or at its end: tried again once the stream's height changes, not on every render.
      const landed = Math.abs(el.scrollTop - wanted) <= 1;
      // A placement that fell short is at the stream's end, as far as it scrolls: that counts as placed too, or a file
      // near the end would be held for JUMP_CEILING_MS, undoing later scrolls whenever a row moves.
      target.placedAt ??= Date.now();
      target.placed = landed ? placement : `${placement}:${el.scrollHeight}`;
    }
    if (el) {
      if (target.focus) {
        const action = el.querySelector<HTMLButtonElement>(`[data-index="${index}"] [data-viewed-next]`);
        if (action) {
          target.focus = false;
          action.focus({ preventScroll: true });
        }
      }
    }
  });
  function remember() {
    const el = viewport.current;
    if (!el) return;
    const target = pending.current;
    if (target && current.current.files.some((f) => f.key === target.key)) {
      current.current.onPosition(target.key, target.offset);
      return;
    }
    // The virtualizer's offset follows scroll events. Reading scrollTop here would force a layout in the middle of a
    // commit, which costs about 150 ms when a 3,000-line file has just expanded (#346).
    const top = virtual.scrollOffset ?? el.scrollTop;
    const rows = virtual.getVirtualItems();
    const active = rows.find((row) => row.end > top + 2) ?? rows.at(-1);
    if (active) current.current.onPosition(current.current.files[active.index].key, top - active.start);
  }
  useLayoutEffect(() => {
    remember();
  }, [virtual.scrollOffset, files, headerHeight]);
  // For the browser checks: the diffs near the view have taken their real heights (lib/diff-heights.ts).
  useLayoutEffect(() => registerDiffHeights(viewport.current), []);
  return (
    <div
      className="changes-code-scroll commit-diff-stream"
      ref={viewport}
      tabIndex={0}
      aria-label={singleFile ? 'Selected file in this comparison' : 'All files in this comparison'}
      onWheel={() => {
        pending.current = undefined;
      }}
      onPointerDown={(event) => {
        retainDiscussion(event.target as HTMLElement);
        pending.current = undefined;
      }}
      onKeyDown={() => {
        pending.current = undefined;
      }}
      // A tick (a file's Viewed box) is the reader's own action, however it came, a click or a script: the place a jump
      // left stops being held, so the file folding does not put the stream back there. The ticked header keeps its own
      // place (keepInPlace, PrFileInspection). The file stays the remembered place, as an ended hold does: dropping it
      // made the stream report the row at its top instead, another file when the jump fell short at the stream's end.
      onChangeCapture={(event) => {
        if (!(event.target as HTMLElement).matches('.changes-file-actions input[type=checkbox]')) return;
        if (pending.current) pending.current.released = true;
        stopFollow();
      }}
      onClickCapture={(event) => retainDiscussion(event.target as HTMLElement)}
      onFocusCapture={(event) => {
        retainDiscussion(event.target);
        // A jump to a line has scrolled it into view: keep it there rather than the file's top.
        if ((event.target as HTMLElement).dataset.jumpTarget !== undefined) pending.current = undefined;
        const row = (event.target as HTMLElement).closest<HTMLElement>('[data-file]');
        if (row) setFocused(row.dataset.file);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
      }}
      onScroll={remember}
    >
      <div className="commit-stream-content" style={{ height: virtual.getTotalSize() }}>
        {header && <div ref={headerElement}>{header}</div>}
        {rows.map((item) => {
          return (
            <div
              key={item.key}
              ref={item.hidden ? undefined : virtual.measureElement}
              hidden={item.hidden}
              data-index={item.index}
              data-file={item.key}
              data-active={!item.hidden && item.key === selected}
              className="commit-stream-row"
              style={{ position: 'absolute', top: item.start, left: 0, width: '100%' }}
            >
              <StreamRow fileKey={item.key} index={item.index} render={renderFile} next={viewNextUnviewed} />
            </div>
          );
        })}
      </div>
      {completion}
    </div>
  );
}

function findRow(el: HTMLElement, key: string | undefined) {
  return key === undefined ? null : el.querySelector<HTMLElement>(`.commit-stream-row[data-file="${CSS.escape(key)}"]`);
}

/**
 * A file mounted for a find has its lines in the DOM: every slice mounted, every shown hunk's diff drawn
 * (lib/diff-heights.ts). Hidden ones (a folded file's body) are not searched, so they are not waited for.
 */
function findRowReady(el: HTMLElement, key: string | undefined) {
  const row = findRow(el, key);
  if (!row) return false;
  for (const slice of row.querySelectorAll('.changes-slice:not([data-mounted])')) if (slice.checkVisibility()) return false;
  for (const host of row.querySelectorAll('diffs-container'))
    if (host.checkVisibility() && !host.shadowRoot?.querySelector('[data-line]')) return false;
  return true;
}

/** A file shows folded (Viewed, or Collapse test files): its lines are not in the DOM. */
function findRowFolded(row: HTMLElement) {
  return !!row.querySelector('.changes-file-fold[aria-expanded="false"]');
}

/** A mounted file shows open: a viewed file the reader expanded. */
function findRowOpen(el: HTMLElement, key: string) {
  const row = findRow(el, key);
  return !!row && !findRowFolded(row);
}

/**
 * A file whose patch matches shows the match: in a line drawn and visible, or in its header. A match only in a part
 * the file shows collapsed (quiet changes, a tag fold, unchanged since your review) is not, and Chromium cannot find it.
 */
function findRowShows(row: HTMLElement, query: FindQuery) {
  const needle = query.matchCase ? query.text : findFold(query.text);
  const has = (node: Element) => {
    const text = node.textContent ?? '';
    return (query.matchCase ? text : findFold(text)).includes(needle);
  };
  const header = row.querySelector('.changes-file-header, [data-file-header]');
  if (header && findMatches(header.textContent ?? '', query)) return true;
  for (const host of row.querySelectorAll('diffs-container')) {
    if (!host.checkVisibility()) continue;
    for (const line of host.shadowRoot?.querySelectorAll('[data-line]') ?? []) if (has(line) && line.checkVisibility()) return true;
  }
  // Text outside the diffs (a rendered Markdown or schema view) is searched as a whole.
  for (const body of row.querySelectorAll('.commit-stream-file-body'))
    if (body.checkVisibility() && has(body) && ![...body.querySelectorAll('diffs-container')].length) return true;
  return false;
}

/** A row's file renders again when the stream's renderer changes, not when the virtualizer only measures or moves
 * rows. A window resize re-measures every mounted row; re-rendering their files gave Pierre new options and made it
 * rewrite every mounted diff on each step. */
const StreamRow = memo(function StreamRow({
  fileKey,
  index,
  render,
  next,
}: {
  fileKey: string;
  index: number;
  render: (key: string, next: () => ViewedEnd | undefined) => ReactNode;
  next: (index: number) => ViewedEnd | undefined;
}) {
  return render(fileKey, () => next(index));
});
