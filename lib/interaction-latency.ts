/**
 * Records slow interactions in the renderer (#345), in the style of INP: a click, tap or key press that takes more
 * than about 100 ms from input to the next paint. Each record says what was pressed, where the time went (input
 * delay, event handlers, rendering the next frame) and, from long-animation-frame entries, which scripts ran.
 *
 * Records stay in memory, in a bounded ring buffer. The diagnostics export includes them, and an optional console
 * log prints each one as it happens. Nothing leaves the machine.
 */

/** One script that ran during a slow interaction's frames, from the Long Animation Frames API. */
export interface InteractionScript {
  /** `event-listener`, `user-callback`, `resolve-promise`, `classic-script` and so on. */
  invokerType: string;
  /** What called the script, such as `BUTTON#id.onclick` or `Window.requestAnimationFrame`. */
  invoker: string;
  /** The script's file name and function, without the origin or query: `ReviewDiff.tsx renderHunks`. */
  source: string;
  /** The script's URL without its origin or query, its function and the character position the browser reports. */
  sourceURL?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
  /** When the script started, in ms relative to the input: negative when it was already running as the input arrived. */
  start?: number;
  duration: number;
  /** Time the script spent forcing synchronous style and layout. */
  forcedLayout: number;
}

export interface SlowInteraction {
  /** Wall-clock time of the input, in epoch milliseconds. */
  at: number;
  /** The slowest event of the interaction: `click`, `keydown`, `pointerdown`… */
  type: string;
  /** The key for keyboard interactions, only when it is a named or navigation key such as `j` or `Enter`. */
  key?: string;
  /** A stable description of the target: tag, classes, role and data-attribute names, never text or values. */
  target: string;
  /** From the input to the next paint, as the Event Timing API reports it (rounded to 8 ms). */
  duration: number;
  /** From the input to the start of its event handlers. */
  inputDelay: number;
  /** Event handlers. */
  processing: number;
  /** From the end of the handlers to the next paint: rendering, style, layout and paint. */
  presentation: number;
  /** Totals from the long animation frames that overlap the interaction, when the API is available. */
  frames?: { count: number; blocking: number; script: number; styleAndLayout: number; render: number };
  /** Long tasks that overlap the interaction, when long animation frames are unavailable. */
  longTasks?: number;
  /** The slowest scripts in those frames, slowest first. */
  scripts: InteractionScript[];
  /**
   * What kept the main thread busy between the input and its handlers: the long animation frames and long tasks that
   * overlap the input delay, which began before the input arrived. Present when the input delay is at least 16 ms.
   */
  delay?: InputDelayAttribution;
}

/** The work an input waited behind. */
export interface InputDelayAttribution {
  /** Long animation frames overlapping the input delay, and long tasks when frames are unavailable or missed it. */
  frames: number;
  longTasks: number;
  /** How long before the input the earliest of that work started, in ms. */
  startedBefore: number;
  /** Their total blocking time, in ms. */
  blocking: number;
  /** The scripts that ran in that work, slowest first. Empty when the work was not script, such as garbage
   * collection, or a callback the browser does not attribute, such as an IPC message. */
  scripts: InteractionScript[];
  /**
   * Where the time of the overlapping frames went, in ms: attributed script, style and layout, rendering, and the
   * rest, which is work the browser names no script for (IPC messages and their copies, garbage collection).
   */
  split?: { script: number; styleAndLayout: number; render: number; unattributed: number };
  /** The app's own spans (lib/perf-spans.ts) that overlap that work, longest first, relative to the input. */
  spans?: { name: string; start: number; duration: number }[];
}

export interface InteractionMonitorOptions {
  /** Record interactions at least this long. The Event Timing API reports from 16 ms. */
  threshold?: number;
  /** Ring buffer size. */
  capacity?: number;
  /** Print each slow interaction to the console. */
  log?: boolean;
}

export const DEFAULT_INTERACTION_THRESHOLD = 100;
const DEFAULT_CAPACITY = 200;
const LOG_KEY = 'gnosis:log-slow-interactions';

/** Ring buffer that keeps the newest `capacity` items. */
export class RingBuffer<T> {
  private items: T[] = [];
  private next = 0;
  constructor(readonly capacity: number) {}
  push(item: T): void {
    if (this.items.length < this.capacity) this.items.push(item);
    else this.items[this.next] = item;
    this.next = (this.next + 1) % this.capacity;
  }
  /** Oldest first. */
  toArray(): T[] {
    return this.items.length < this.capacity ? [...this.items] : [...this.items.slice(this.next), ...this.items.slice(0, this.next)];
  }
  clear(): void {
    this.items = [];
    this.next = 0;
  }
  get size(): number {
    return this.items.length;
  }
}

/** Attributes whose names, not values, identify an element across renders. */
const stableData = /^data-(?!state$|index$|active$|selected$|highlighted$|focus|disabled$|orientation$|side$|align$)/;
const utilityClass = /[:[\]/]|^(?:-?[a-z]{1,3}-|flex|grid|block|inline|hidden|relative|absolute|items-|justify-|gap-|text-|font-|w-|h-|min-|max-|p[xytrbl]?-|m[xytrbl]?-|rounded|border|bg-|shadow|truncate|overflow|shrink|grow)/;

function describeElement(element: Element): string {
  let part = element.tagName.toLowerCase();
  if (part.includes('-')) return part; // Custom elements such as diffs-container name themselves.
  const classes = [...element.classList].filter((name) => !utilityClass.test(name)).slice(0, 2);
  if (classes.length) part += '.' + classes.join('.');
  const role = element.getAttribute('role');
  if (role) part += `[role=${role}]`;
  for (const attribute of element.getAttributeNames()) if (stableData.test(attribute)) part += `[${attribute}]`;
  return part;
}

/** A selector-like description of where an interaction happened, such as
 * `.queue-list > [data-queue-id] > button.queue-row-main`. It names structure only: no text, ids or values, so
 * diagnostics never carry PR titles or file names. */
export function describeTarget(target: EventTarget | null | undefined): string {
  if (!target || typeof (target as Element).tagName !== 'string') return target === document ? 'document' : '(none)';
  const parts: string[] = [];
  let element: Element | null = target as Element;
  // Walk up through shadow roots too: diff lines live inside diffs-container.
  while (parts.length < 4) {
    const part = describeElement(element);
    const meaningful = part.includes('.') || part.includes('[') || part.includes('-') || parts.length === 0;
    if (meaningful) parts.unshift(part);
    if (element === document.body) break;
    const next: Element | null = element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host ?? null;
    if (!next) break;
    element = next;
  }
  return parts.join(' > ');
}

function scriptSource(url: string, name: string): string {
  const file = url ? (url.split('?')[0].split('/').pop() ?? '') : '';
  return [file, name].filter(Boolean).join(' ') || '(anonymous)';
}

interface FrameEntry {
  startTime: number;
  duration: number;
  blockingDuration?: number;
  renderStart?: number;
  styleAndLayoutStart?: number;
  scripts?: {
    invoker?: string;
    invokerType?: string;
    sourceURL?: string;
    sourceFunctionName?: string;
    sourceCharPosition?: number;
    startTime?: number;
    duration: number;
    forcedStyleAndLayoutDuration?: number;
  }[];
}

/** A script URL without its origin or query, so exports name the bundle file and never a user path. */
const scriptPath = (url: string) => {
  if (!url) return '';
  try {
    return new URL(url).pathname.split('/').slice(-2).join('/');
  } catch {
    return url.split('?')[0].split('/').slice(-2).join('/');
  }
};
const describeScript = (s: NonNullable<FrameEntry['scripts']>[number], origin = 0): InteractionScript => ({
  invokerType: s.invokerType ?? '',
  invoker: (s.invoker ?? '').slice(0, 120),
  source: scriptSource(s.sourceURL ?? '', s.sourceFunctionName ?? ''),
  ...(s.sourceURL ? { sourceURL: scriptPath(s.sourceURL) } : {}),
  ...(s.sourceFunctionName ? { sourceFunctionName: s.sourceFunctionName } : {}),
  ...(s.sourceCharPosition !== undefined && s.sourceCharPosition >= 0 ? { sourceCharPosition: s.sourceCharPosition } : {}),
  ...(s.startTime !== undefined ? { start: Math.round(s.startTime - origin) } : {}),
  duration: Math.round(s.duration),
  forcedLayout: Math.round(s.forcedStyleAndLayoutDuration ?? 0),
});

interface EventEntry extends PerformanceEntry {
  processingStart: number;
  processingEnd: number;
  interactionId?: number;
  target?: Node | null;
}

/** Splits one Event Timing entry into input delay, processing and presentation. */
export function splitDuration(entry: { startTime: number; duration: number; processingStart: number; processingEnd: number }) {
  const inputDelay = Math.max(0, entry.processingStart - entry.startTime);
  const processing = Math.max(0, entry.processingEnd - entry.processingStart);
  return {
    duration: Math.round(entry.duration),
    inputDelay: Math.round(inputDelay),
    processing: Math.round(processing),
    presentation: Math.max(0, Math.round(entry.duration - inputDelay - processing)),
  };
}

/** Totals and top scripts from the frames that overlap `[start, end]`. */
export function attributeFrames(frames: readonly FrameEntry[], start: number, end: number, topScripts = 5) {
  const overlapping = frames.filter((f) => f.startTime < end && f.startTime + f.duration > start);
  if (!overlapping.length) return undefined;
  let script = 0;
  let styleAndLayout = 0;
  let render = 0;
  let blocking = 0;
  const scripts: InteractionScript[] = [];
  for (const frame of overlapping) {
    const frameEnd = frame.startTime + frame.duration;
    const renderStart = frame.renderStart || frameEnd;
    const styleStart = frame.styleAndLayoutStart || frameEnd;
    blocking += frame.blockingDuration ?? 0;
    render += Math.max(0, frameEnd - renderStart);
    styleAndLayout += Math.max(0, frameEnd - styleStart);
    for (const s of frame.scripts ?? []) {
      script += s.duration;
      scripts.push(describeScript(s, start));
    }
  }
  scripts.sort((a, b) => b.duration - a.duration);
  return {
    frames: {
      count: overlapping.length,
      blocking: Math.round(blocking),
      script: Math.round(script),
      styleAndLayout: Math.round(styleAndLayout),
      render: Math.round(render),
    },
    scripts: scripts.slice(0, topScripts),
  };
}

import { spansBetween } from './perf-spans';

/**
 * The work an input waited behind: frames and long tasks that overlap `[input, handlers start]`, the input delay. That
 * work started before the input, so it is told apart from the frames that ran the handlers and painted.
 */
export function attributeInputDelay(
  frames: readonly FrameEntry[],
  tasks: readonly { startTime: number; duration: number }[],
  input: number,
  handlers: number,
  topScripts = 5,
  spansBetween?: (start: number, end: number) => readonly { name: string; start: number; end: number }[]
): InputDelayAttribution | undefined {
  if (handlers - input < 16) return undefined;
  const overlaps = (f: { startTime: number; duration: number }) => f.startTime < handlers && f.startTime + f.duration > input;
  const blockingFrames = frames.filter(overlaps);
  const blockingTasks = tasks.filter(overlaps);
  const earliestWork = Math.min(input, ...[...blockingFrames, ...blockingTasks].map((f) => f.startTime));
  const spans = (spansBetween?.(earliestWork, handlers) ?? []).slice(0, topScripts).map((s) => ({
    name: s.name,
    start: Math.round(s.start - input),
    duration: Math.round(s.end - s.start),
  }));
  if (!blockingFrames.length && !blockingTasks.length && !spans.length) return undefined;
  const earliest = earliestWork;
  const scripts = blockingFrames
    .flatMap((frame) => frame.scripts ?? [])
    // Scripts that started after the handlers belong to the interaction itself.
    .filter((s) => s.startTime === undefined || s.startTime < handlers)
    .map((s) => describeScript(s, input))
    .sort((a, b) => b.duration - a.duration);
  const blocking = blockingFrames.length
    ? blockingFrames.reduce((sum, f) => sum + (f.blockingDuration ?? 0), 0)
    : blockingTasks.reduce((sum, t) => sum + Math.max(0, t.duration - 50), 0);
  let split: InputDelayAttribution['split'];
  if (blockingFrames.length) {
    let script = 0;
    let styleAndLayout = 0;
    let render = 0;
    let total = 0;
    for (const frame of blockingFrames) {
      const end = frame.startTime + frame.duration;
      total += frame.duration;
      render += Math.max(0, end - (frame.renderStart || end));
      styleAndLayout += Math.max(0, end - (frame.styleAndLayoutStart || end));
      for (const s of frame.scripts ?? []) script += s.duration;
    }
    // renderStart covers style and layout too; keep the two apart.
    render = Math.max(0, render - styleAndLayout);
    split = {
      script: Math.round(script),
      styleAndLayout: Math.round(styleAndLayout),
      render: Math.round(render),
      unattributed: Math.max(0, Math.round(total - script - styleAndLayout - render)),
    };
  }
  return {
    frames: blockingFrames.length,
    longTasks: blockingTasks.length,
    startedBefore: Math.max(0, Math.round(input - earliest)),
    blocking: Math.round(blocking),
    scripts: scripts.slice(0, topScripts),
    ...(split ? { split } : {}),
    ...(spans.length ? { spans } : {}),
  };
}

/** A long animation frame or long task kept for the diagnostics export, whether or not input waited behind it. */
export interface LongFrame {
  /** Wall-clock start, in epoch milliseconds. */
  at: number;
  duration: number;
  blocking: number;
  /** The slowest scripts in it, slowest first. */
  scripts: InteractionScript[];
}
/** Frames at least this long are kept for the export, in a ring buffer of `LONG_FRAME_CAPACITY`. */
const LONG_FRAME_MS = 100;
const LONG_FRAME_CAPACITY = 100;

/**
 * The event that stands for an interaction: among the events within 8 ms of the slowest, the one whose handlers did
 * the most. Durations are rounded to 8 ms, and a pointerdown ends at the same paint as the click after it, so it can
 * read 8 ms slower while the click's handler did the work (#447, macOS). The interaction's duration is the slowest's.
 */
export function representative<T extends { duration: number; processingStart: number; processingEnd: number }>(events: readonly T[]): { entry: T; duration: number } {
  const duration = Math.max(...events.map((e) => e.duration));
  const work = (e: T) => e.processingEnd - e.processingStart;
  const entry = events
    .filter((e) => duration - e.duration <= 8)
    .reduce((best, e) => (work(e) > work(best) || (work(e) === work(best) && e.duration > best.duration) ? e : best));
  return { entry, duration };
}

/**
 * The events of each interaction among one batch of Event Timing entries. An interaction is several events
 * (pointerdown, pointerup, click); keep one of each with `representative`. Events with no interaction id are kept
 * only when they are discrete inputs. Of those, a compatibility mouse event (mousedown, mouseup) that ends at the same paint
 * as an interaction on the same target is part of it, not an interaction of its own: when the input waited, mousedown and the click after it paint together, and mousedown, whose handlers did nothing, read as the
 * slowest interaction while the click's handlers did the work (interaction-perf, macOS).
 */
export function groupInteractions<T extends { name: string; startTime: number; duration: number; interactionId?: number; target?: unknown }>(
  entries: readonly T[],
  threshold: number
): T[][] {
  const groups = new Map<number | string, T[]>();
  const loose: T[] = [];
  for (const entry of entries) {
    if (entry.duration < threshold) continue;
    if (entry.interactionId) {
      const group = groups.get(entry.interactionId);
      if (group) group.push(entry);
      else groups.set(entry.interactionId, [entry]);
    } else if (/^(?:click|keydown|keyup|pointerdown|pointerup|mousedown|mouseup|input|beforeinput|dblclick|contextmenu)$/.test(entry.name)) {
      // Hover and scroll-like events have no interaction id; only count those that are discrete inputs.
      loose.push(entry);
    }
  }
  const end = (e: T) => e.startTime + e.duration;
  const interactions = [...groups.values()];
  for (const entry of loose) {
    // Durations are rounded to 8 ms, so events that ended at one paint can read up to 8 ms apart.
    const owner = /^(?:mousedown|mouseup)$/.test(entry.name)
      ? interactions.find((group) => group.some((e) => e.target === entry.target && Math.abs(end(e) - end(entry)) <= 8))
      : undefined;
    if (owner) owner.push(entry);
    else groups.set(`${entry.name}:${entry.startTime}`, [entry]);
  }
  return [...groups.values()];
}

/**
 * True when the entries that overlap an input's delay, `[input, handlers]`, together reach from the input to its
 * handlers: the work it waited behind has been reported, so its record can name it.
 */
export function delayCovered(entries: readonly { startTime: number; duration: number }[], input: number, handlers: number): boolean {
  const overlapping = entries
    .filter((f) => f.startTime < handlers && f.startTime + f.duration > input)
    .sort((a, b) => a.startTime - b.startTime);
  // They must meet, with no gap of more than 1 ms, from the input to the handlers.
  let reached = input + 1;
  for (const f of overlapping) {
    if (f.startTime > reached) return false;
    reached = Math.max(reached, f.startTime + f.duration + 1);
    if (reached >= handlers) return true;
  }
  return false;
}

/**
 * Recording waits up to this long for the frame entries that cover an input's delay. On a busy macOS runner the long
 * task came in first and the frame later (#447).
 */
const ATTRIBUTION_WAIT_MS = 2000;
/** Once a long task covers an input's delay, recording waits this much longer for the frame that names its scripts. */
const FRAME_AFTER_TASK_MS = 300;

const namedKey = /^(?:[a-z]|Enter|Escape|Tab|Arrow\w+|Page\w+|Home|End|Backspace|Delete| )$/;

class InteractionMonitor {
  private buffer = new RingBuffer<SlowInteraction>(DEFAULT_CAPACITY);
  private longFrames = new RingBuffer<LongFrame>(LONG_FRAME_CAPACITY);
  private frames: FrameEntry[] = [];
  private tasks: { startTime: number; duration: number }[] = [];
  private cleanups: (() => void)[] = [];
  private keys = new Map<number, string>();
  private listeners = new Set<(entry: SlowInteraction) => void>();
  threshold = DEFAULT_INTERACTION_THRESHOLD;
  log = false;
  supported = false;
  frameTiming = false;

  start(options: InteractionMonitorOptions = {}): void {
    this.stop();
    this.threshold = Math.max(16, options.threshold ?? DEFAULT_INTERACTION_THRESHOLD);
    if (options.capacity && options.capacity !== this.buffer.capacity) this.buffer = new RingBuffer(options.capacity);
    this.log = options.log ?? readLogPreference();
    if (typeof PerformanceObserver === 'undefined') return;
    const types = PerformanceObserver.supportedEntryTypes as readonly string[] | undefined ?? [];
    this.supported = types.includes('event');
    if (!this.supported) return;
    this.frameTiming = types.includes('long-animation-frame');
    // Keep frames for a few seconds: event entries arrive after the frame that painted them.
    const frames = new PerformanceObserver((list) => {
      const now = performance.now();
      for (const entry of list.getEntries()) {
        const frame = entry as unknown as FrameEntry;
        this.frames.push(frame);
        if (frame.duration >= LONG_FRAME_MS)
          this.longFrames.push({
            at: Math.round(performance.timeOrigin + frame.startTime),
            duration: Math.round(frame.duration),
            blocking: Math.round(frame.blockingDuration ?? Math.max(0, frame.duration - 50)),
            scripts: (frame.scripts ?? []).map((script) => describeScript(script, frame.startTime)).sort((a, b) => b.duration - a.duration).slice(0, 5),
          });
      }
      this.frames = this.frames.filter((f) => now - (f.startTime + f.duration) < 5000);
    });
    try {
      frames.observe({ type: this.frameTiming ? 'long-animation-frame' : 'longtask', buffered: true });
      this.cleanups.push(() => frames.disconnect());
    } catch {
      // Neither API: records keep the Event Timing split alone.
    }
    // Long tasks too, alongside frames: a task that blocked input is reported even when no frame entry covers it.
    if (this.frameTiming && types.includes('longtask')) {
      const tasks = new PerformanceObserver((list) => {
        const now = performance.now();
        for (const entry of list.getEntries()) this.tasks.push({ startTime: entry.startTime, duration: entry.duration });
        this.tasks = this.tasks.filter((t) => now - (t.startTime + t.duration) < 5000);
      });
      try {
        tasks.observe({ type: 'longtask', buffered: true });
        this.cleanups.push(() => tasks.disconnect());
      } catch {
        // Frames alone still attribute most delays.
      }
    }
    // Keys are only on the event object, not on the timing entry. Note them by timestamp, which equals startTime.
    const remember = (event: KeyboardEvent) => {
      if (!event.isTrusted || !namedKey.test(event.key)) return;
      this.keys.set(Math.round(event.timeStamp * 10), event.key === ' ' ? 'Space' : event.key);
      if (this.keys.size > 50) this.keys.delete(this.keys.keys().next().value as number);
    };
    window.addEventListener('keydown', remember, { capture: true, passive: true });
    this.cleanups.push(() => window.removeEventListener('keydown', remember, { capture: true }));
    const events = new PerformanceObserver((list) => this.onEvents(list.getEntries() as EventEntry[]));
    events.observe({ type: 'event', durationThreshold: this.threshold, buffered: true } as PerformanceObserverInit);
    this.cleanups.push(() => events.disconnect());
  }

  stop(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
  }

  private onEvents(entries: EventEntry[]): void {
    const groups = groupInteractions(entries, this.threshold);
    if (!groups.length) return;
    const pending = groups.map((group) => {
      const { entry, duration } = representative(group);
      return { entry, duration, target: describeTarget(entry.target), since: performance.now(), taskCovered: undefined as number | undefined };
    });
    // The long animation frame that painted the interaction is reported at about the same time; the one the input
    // waited behind can arrive later still when the thread is busy. Wait a frame or two, and up to a second for an
    // entry that covers the input delay.
    const settle = () => {
      const now = performance.now();
      const waiting = pending.filter((item) => {
        const { entry, since } = item;
        if (now - since >= ATTRIBUTION_WAIT_MS || entry.processingStart - entry.startTime < 50) return false;
        // With frame timing, a long task alone is not enough: it has no scripts, and the frame that names them can
        // come in after it (#447). Without frame timing, this.frames holds the long tasks.
        if (delayCovered(this.frames, entry.startTime, entry.processingStart)) return false;
        // A long task covers it but no frame came: give the frame a moment more, not the whole wait.
        if (this.frameTiming && delayCovered(this.tasks, entry.startTime, entry.processingStart)) {
          item.taskCovered ??= now;
          if (now - item.taskCovered >= FRAME_AFTER_TASK_MS) return false;
        }
        return true;
      });
      for (const item of pending.splice(0)) {
        if (waiting.includes(item)) pending.push(item);
        else this.record(item.entry, item.target, item.duration);
      }
      if (pending.length) setTimeout(settle, 100);
    };
    setTimeout(settle, 50);
  }

  /** `duration` is the interaction's, when it is slower than `entry` (`representative`): the rest goes to presentation. */
  private record(entry: EventEntry, target: string, duration = entry.duration): void {
    const end = entry.startTime + entry.duration;
    const own = splitDuration(entry);
    const split = { ...own, duration: Math.round(duration), presentation: Math.max(0, Math.round(duration) - own.inputDelay - own.processing) };
    const attribution = this.frameTiming ? attributeFrames(this.frames, entry.startTime, end) : undefined;
    const longTasks = this.frameTiming
      ? undefined
      : Math.round(this.frames.filter((t) => t.startTime < end && t.startTime + t.duration > entry.startTime).reduce((sum, t) => sum + t.duration, 0));
    const key = this.keys.get(Math.round(entry.startTime * 10));
    const delay = attributeInputDelay(this.frameTiming ? this.frames : [], this.frameTiming ? this.tasks : this.frames, entry.startTime, entry.processingStart, 5, spansBetween);
    const interaction: SlowInteraction = {
      at: Math.round(performance.timeOrigin + entry.startTime),
      type: entry.name,
      ...(key ? { key } : {}),
      target,
      ...split,
      ...(attribution ? { frames: attribution.frames } : {}),
      ...(longTasks !== undefined ? { longTasks } : {}),
      scripts: attribution?.scripts ?? [],
      ...(delay ? { delay } : {}),
    };
    this.buffer.push(interaction);
    if (this.log) logInteraction(interaction);
    for (const listener of this.listeners) listener(interaction);
  }

  entries(): SlowInteraction[] {
    return this.buffer.toArray();
  }

  frameEntries(): LongFrame[] {
    return this.longFrames.toArray();
  }

  clear(): void {
    this.buffer.clear();
  }

  subscribe(listener: (entry: SlowInteraction) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function readLogPreference(): boolean {
  try {
    return localStorage.getItem(LOG_KEY) === '1';
  } catch {
    return false;
  }
}

function logInteraction(entry: SlowInteraction): void {
  const scripts = entry.scripts.slice(0, 3).map((s) => `${s.source} ${s.duration}ms`).join(', ');
  const delay = entry.delay ? ` · ${describeDelay(entry.delay)}` : '';
  console.warn(
    `[slow interaction] ${entry.type}${entry.key ? ` ${entry.key}` : ''} on ${entry.target}: ${entry.duration}ms ` +
      `(input ${entry.inputDelay}, handlers ${entry.processing}, paint ${entry.presentation})${scripts ? ` · ${scripts}` : ''}${delay}`
  );
}

/** One line for what an input waited behind: scripts, the app's spans, and where the frames' time went. */
export function describeDelay(delay: InputDelayAttribution): string {
  const parts: string[] = [];
  if (delay.scripts.length)
    parts.push(delay.scripts.slice(0, 3).map((s) => `${s.source} ${s.duration}ms [${s.invokerType ? `${s.invokerType} ` : ''}${s.invoker}${s.sourceCharPosition !== undefined ? ` @${s.sourceCharPosition}` : ''}]`).join(', '));
  if (delay.spans?.length) parts.push(`app: ${delay.spans.slice(0, 3).map((s) => `${s.name} ${s.duration}ms`).join(', ')}`);
  if (delay.split)
    parts.push(`frames: script ${delay.split.script}, style+layout ${delay.split.styleAndLayout}, render ${delay.split.render}, unattributed ${delay.split.unattributed}`);
  return `waited behind ${delay.blocking}ms of work started ${delay.startedBefore}ms earlier: ${parts.join(' · ') || 'nothing attributed'}`;
}

const monitor = new InteractionMonitor();

/** Starts recording slow interactions. Calling it again restarts with new options. */
export function startInteractionMonitor(options?: InteractionMonitorOptions): void {
  monitor.start(options);
}

/** Recorded slow interactions, oldest first. */
export function slowInteractions(): SlowInteraction[] {
  return monitor.entries();
}

export function clearSlowInteractions(): void {
  monitor.clear();
}

/** Long animation frames of 100 ms or more, oldest first, whether or not an input waited behind them. */
export function longFrames(): LongFrame[] {
  return monitor.frameEntries();
}

export function onSlowInteraction(listener: (entry: SlowInteraction) => void): () => void {
  return monitor.subscribe(listener);
}

export function interactionMonitorState() {
  return { supported: monitor.supported, frameTiming: monitor.frameTiming, threshold: monitor.threshold, log: monitor.log };
}

/** Turns the console log on or off, and remembers the choice on this machine. */
export function setSlowInteractionLog(enabled: boolean): void {
  monitor.log = enabled;
  try {
    if (enabled) localStorage.setItem(LOG_KEY, '1');
    else localStorage.removeItem(LOG_KEY);
  } catch {
    // Storage can be unavailable; the setting then lasts for this session.
  }
}

/** The slowest recorded interactions, slowest first. */
export function slowestInteractions(entries: readonly SlowInteraction[], count = 10): SlowInteraction[] {
  return [...entries].sort((a, b) => b.duration - a.duration).slice(0, count);
}
