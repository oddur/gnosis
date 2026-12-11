/**
 * Triage: the guided session (#596) as its own page. One list of what needs you now, grouped Next up, then the rest of
 * the work by bucket (Ready to merge, To reply, To review, To fix), then To decide, beside the selected step's card (components/GuidedSession.tsx). Pure: the steps come from
 * `sessionSteps(page, { caps: false })`, `now` is an argument, and nothing here reads the clock, storage or the network.
 * lib/triage-store.ts keeps the day on disk and shares it between windows.
 *
 * - **The day.** Outcomes and the selection last until the next morning boundary, the hour snooze's "Tomorrow morning"
 *   uses (`MORNING_HOUR`). Then the day starts empty: skipped steps come back.
 * - **A live list, outcomes kept.** The list is always the steps that need you now. A step handled today (merged,
 *   reviewed, skipped, snoozed, muted) keeps its place in the day and its mark until the day ends, and so does one
 *   that left the list by itself (it moved on elsewhere). The groups list open steps only: a handled step shows under
 *   Handled today, folded at the bottom, in the order it was handled, and goes back to its place in its group if it
 *   needs you again. Until the day's baseline is fixed the list simply follows the page, in its
 *   groups; after that a step that joins goes to the bottom, marked New, so no open step moves above the selection. The
 *   baseline is fixed once Triage was shown today and the first full status read since launch has finished (`settled`):
 *   steps that only appear because their status arrived late are not New.
 * - **Snoozed and muted** steps leave the page. One that comes back the same day (its snooze woke) is open again,
 *   at the bottom under New once the list holds. A parked step waits on its action in its own group.
 * - **Open steps** are on the page and not handled: never acted on, or only opened. Those in Next up and the buckets are
 *   the sidebar's badge and the page's "N open"; Decide's count is on its own group heading only, as a long backlog
 *   of decisions is a list to work through, not a count of what needs you now.
 */
import { settlePark, type Park, type ParkResult, type SessionStep, type StepKind, type StepOutcome } from './guided-session';
import type { QueueSignals } from './queue-signals';
import { MORNING_HOUR } from './snooze';
import type { ReviewMember } from './workbench';

/** What the list keeps of a step, so a step that left the page still has its row. */
export interface KeptStep {
  id: string;
  url: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  kind: StepKind;
  source: SessionStep['source'];
  why: string;
}
/** What a step's outcome came from, for the done summary's tally. */
export type TriageAct = 'merged' | 'closed' | 'approved' | 'changes' | 'replied' | 'reviewed';
export type TriageOutcome = Exclude<StepOutcome, 'open'>;
export interface TriageMark {
  outcome: TriageOutcome;
  at: number;
  act?: TriageAct;
  /** What the step's own write came to, as its card says it: "Merged #301.", "Closed #305.". */
  note?: string;
  /** A parked step's slow action (a rerun, a branch update), until it resolves. */
  park?: Park;
  /** A snoozed or muted step left the page: when it is back, its snooze woke and it is open again. */
  left?: boolean;
}
export interface TriageDay {
  version: 1;
  /** The day's start (`triageDayStart`). */
  day: number;
  /** Triage was shown today: steps that join from now on go to the bottom, marked New. */
  seen: boolean;
  /** Every step listed today, in the order they joined. */
  order: string[];
  steps: Partial<Record<string, KeptStep>>;
  marks: Partial<Record<string, TriageMark>>;
  /** Steps that joined after Triage was first shown. */
  fresh: string[];
  selected?: string;
  /** Steps whose PR was opened from Triage: a deep step's Approve is one press then. */
  read: string[];
  /** What a parked step's action came to, once it resolved. */
  results: Partial<Record<string, ParkResult>>;
  /** The open steps outside Decide when the list was last built, for a window that has not built it yet. */
  open: number;
  /** The reader showed all of Decide today ("Show all N"). */
  decideOpen?: boolean;
  /** The reader unfolded Handled today. */
  handledOpen?: boolean;
  /** When each step under Handled today stopped being open, for its order (`mergeTriage`). */
  handledAt?: Partial<Record<string, number>>;
}

/** The start of the Triage day `now` is in: the last morning boundary, on the local calendar. */
export function triageDayStart(now: number): number {
  const date = new Date(now);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), MORNING_HOUR);
  if (start.getTime() > now) return new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1, MORNING_HOUR).getTime();
  return start.getTime();
}
export const newTriageDay = (now: number): TriageDay => ({ version: 1, day: triageDayStart(now), seen: false, order: [], steps: {}, marks: {}, fresh: [], read: [], results: {}, open: 0 });
/** The day as it stands at `now`: the same one, or a new day once the morning boundary has passed. */
export const triageDayAt = (day: TriageDay | undefined, now: number): TriageDay => (day && day.day === triageDayStart(now) ? day : newTriageDay(now));

export function keptStep(step: SessionStep): KeptStep {
  return { id: step.id, url: step.member.url, repo: step.member.repo, number: step.member.number, title: step.title, author: step.member.author, kind: step.kind, source: step.source, why: step.why };
}
const sameKept = (a: KeptStep | undefined, b: KeptStep) =>
  !!a && a.url === b.url && a.repo === b.repo && a.number === b.number && a.title === b.title && a.author === b.author && a.kind === b.kind && a.source === b.source && a.why === b.why;
const setAside = (outcome: TriageOutcome | undefined) => outcome === 'snoozed' || outcome === 'muted';

/** The outcome a step shows: its mark, or Moved once it left the page by itself. Undefined: open. */
export function shownOutcome(mark: TriageMark | undefined, live: boolean): StepOutcome | undefined {
  const outcome = mark?.outcome;
  if (setAside(outcome)) return outcome;
  return live ? outcome : 'done';
}
const isOpen = (mark: TriageMark | undefined, live: boolean) => {
  const outcome = shownOutcome(mark, live);
  return live && (outcome === undefined || outcome === 'opened');
};
/** Under Handled today: not open, and not parked (a parked step waits on its action in its own group). */
const isHandled = (mark: TriageMark | undefined, live: boolean) => !isOpen(mark, live) && !(live && mark?.outcome === 'parked');
/** Counted in the badge and "N open": open, and not a decision. */
const counts = (entry: Pick<TriageEntry, 'open' | 'kept'>) => entry.open && entry.kept.source !== 'decide';

/**
 * The day with the page's steps merged in: new steps join (at the bottom, marked New, once the baseline is fixed),
 * kept rows are refreshed, and a snoozed step that came back is open again. The same object when nothing changed, so
 * a status tick writes nothing. `settled`: the first full status read since launch has finished (no PR left
 * unchecked, the PR list read done). Until then, and until Triage is shown, the list follows the page. `now` stamps a
 * step that stopped being open without a mark of its own (it moved on elsewhere), for Handled today's order.
 */
export function mergeTriage(day: TriageDay, live: readonly SessionStep[], { settled = true, now }: { settled?: boolean; now?: number } = {}): TriageDay {
  const ids = live.map((step) => step.id);
  const here = new Set(ids);
  let order = day.order;
  let fresh = day.fresh;
  if (!day.seen || !settled) {
    // Before the baseline the list follows the page: what left it unhandled is gone, and nothing new is New. Once
    // anything was handled today, rows already listed keep their place (a restart does not reorder the day) and
    // what joins goes after them in the page's order. Steps marked New after an earlier baseline keep their mark.
    const handled = Object.keys(day.marks).length > 0;
    const kept = day.order.filter((id) => (handled && here.has(id)) || !!day.marks[id]);
    const listedBefore = new Set(kept);
    const next = handled ? [...kept, ...ids.filter((id) => !listedBefore.has(id))] : [...ids, ...kept];
    if (next.length !== order.length || next.some((id, i) => id !== order[i])) order = next;
    const listed = new Set(next);
    if (fresh.some((id) => !listed.has(id))) fresh = fresh.filter((id) => listed.has(id));
  } else {
    const known = new Set(day.order);
    const joined = ids.filter((id) => !known.has(id));
    if (joined.length) {
      order = [...day.order, ...joined];
      fresh = [...day.fresh, ...joined];
    }
  }
  let steps = day.steps;
  const listed = new Set(order);
  const stale = Object.keys(steps).filter((id) => !listed.has(id));
  if (stale.length || live.some((step) => !sameKept(steps[step.id], keptStep(step)))) {
    steps = Object.fromEntries(Object.entries(steps).filter(([id]) => listed.has(id)));
    for (const step of live) steps[step.id] = sameKept(steps[step.id], keptStep(step)) ? steps[step.id] : keptStep(step);
  }
  let marks = day.marks;
  const woke: string[] = [];
  for (const [id, mark] of Object.entries(day.marks)) {
    if (!mark || !setAside(mark.outcome)) continue;
    if (!here.has(id) && !mark.left) marks = { ...marks, [id]: { ...mark, left: true } };
    // Its snooze woke, or it was unmuted: it needs you again.
    else if (here.has(id) && mark.left) {
      marks = without(marks, id);
      woke.push(id);
    }
  }
  // Once Triage was shown, a step that woke joins at the bottom, under New, so no open step moves above the selection,
  // even while the first status read is still running.
  if (day.seen && woke.length) {
    const back = new Set(woke);
    order = [...order.filter((id) => !back.has(id)), ...woke];
    fresh = [...fresh.filter((id) => !back.has(id)), ...woke];
  }
  // When each step stopped being open: its mark's time, else now (it moved on by itself, or left after it was opened);
  // without `now` such a step waits for a merge that has one. A newer mark (skipped, then snoozed) stamps it again.
  const before = day.handledAt ?? {};
  let handledAt = before;
  for (const id of order) {
    const mark = marks[id];
    const handled = isHandled(mark, here.has(id));
    const marked = mark && mark.outcome !== 'opened' ? mark.at : undefined;
    const stamp = before[id];
    if (handled && (stamp === undefined || (marked !== undefined && marked > stamp))) {
      const at = marked ?? now;
      if (at !== undefined) handledAt = { ...handledAt, [id]: at };
    } else if (!handled && stamp !== undefined) handledAt = without(handledAt, id);
  }
  if (Object.keys(handledAt).some((id) => !listed.has(id))) handledAt = Object.fromEntries(Object.entries(handledAt).filter(([id]) => listed.has(id)));
  const open = order.filter((id) => isOpen(marks[id], here.has(id)) && steps[id]?.source !== 'decide').length;
  if (order === day.order && fresh === day.fresh && steps === day.steps && marks === day.marks && open === day.open && handledAt === before) return day;
  return { ...day, order, fresh, steps, marks, open, ...(Object.keys(handledAt).length || day.handledAt ? { handledAt } : {}) };
}

/**
 * Triage's groups, in the buckets every surface names (DESIGN.md, One vocabulary): Next up, then the work Next up had no
 * room for under its bucket, then To decide, then the steps that joined later, all open; then what was handled today.
 */
export type TriageGroup = 'next' | 'merge' | 'reply' | 'review' | 'fix' | 'decide' | 'new' | 'handled';
export const TRIAGE_GROUP_LABEL: Readonly<Record<TriageGroup, string>> = {
  next: 'Next up',
  merge: 'Ready to merge',
  reply: 'To reply',
  review: 'To review',
  fix: 'To fix',
  decide: 'To decide',
  new: 'New',
  handled: 'Handled today',
};
/** A group an open step is in. */
export type TriagePlace = Exclude<TriageGroup, 'handled'>;
export const TRIAGE_GROUPS: readonly TriageGroup[] = ['next', 'merge', 'reply', 'review', 'fix', 'decide', 'new', 'handled'];
/** The bucket a step's kind belongs to: a change request is answered under To reply, as on the Overview. */
const KIND_GROUP: Readonly<Record<KeptStep['kind'], TriagePlace>> = { merge: 'merge', reply: 'reply', changes: 'reply', review: 'review', rereview: 'review', fix: 'fix', decide: 'decide' };
/** A kept step's group: its source, with the work Next up had no room for (`more`) under its bucket. */
export const triageGroup = (kept: Pick<KeptStep, 'source' | 'kind'>): TriagePlace => (kept.source === 'more' ? KIND_GROUP[kept.kind] : kept.source);
export interface TriageEntry {
  id: string;
  kept: KeptStep;
  /** On the page now. */
  live: boolean;
  /** Undefined: open. */
  outcome?: StepOutcome;
  open: boolean;
  /** Joined after Triage was first shown today. */
  fresh: boolean;
  /** Where it shows: its group while open, Handled today once handled. */
  group: TriageGroup;
  /** Its group while open: where it goes back to when it needs you again. */
  place: TriagePlace;
  /** When it stopped being open (`TriageDay.handledAt`, else its mark's time), for Handled today's order. */
  at?: number;
}
/**
 * Every step listed today in its own group, handled or not, each group in joining order: the place a step keeps all
 * day. The next open step after an action is read from here, so a step handled a moment ago is still where it was.
 */
export function placedEntries(day: TriageDay, live: ReadonlySet<string>): TriageEntry[] {
  const fresh = new Set(day.fresh);
  const entries = day.order.flatMap((id): TriageEntry[] => {
    const kept = day.steps[id];
    if (!kept) return [];
    const here = live.has(id);
    const mark = day.marks[id];
    const outcome = shownOutcome(mark, here);
    const open = isOpen(mark, here);
    const handled = isHandled(mark, here);
    const place: TriagePlace = fresh.has(id) ? 'new' : triageGroup(kept);
    const at = day.handledAt?.[id] ?? mark?.at;
    return [{ id, kept, live: here, ...(outcome ? { outcome } : {}), open, fresh: fresh.has(id), group: handled ? 'handled' : place, place, ...(handled && at !== undefined ? { at } : {}) }];
  });
  return TRIAGE_GROUPS.flatMap((group) => entries.filter((entry) => entry.place === group));
}
/**
 * The list as it shows: the open steps in Next up, the buckets, To decide and New, each group in joining order, then
 * Handled today in the order the steps were handled. A step that left the page by itself, with no mark, comes last.
 */
export function triageEntries(day: TriageDay, live: ReadonlySet<string>): TriageEntry[] {
  const placed = placedEntries(day, live);
  const handled = placed.filter((entry) => entry.group === 'handled').sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return [...placed.filter((entry) => entry.group !== 'handled'), ...handled];
}
/** The open steps the badge and "N open" count: Next up and the buckets, New included, never decisions. */
export const openCount = (entries: readonly Pick<TriageEntry, 'open' | 'kept'>[]) => entries.filter(counts).length;
/** Steps handled today: they have an outcome other than only opened. */
export const doneCount = (entries: readonly Pick<TriageEntry, 'outcome'>[]) => entries.filter((entry) => entry.outcome !== undefined && entry.outcome !== 'opened').length;
/** Decide lists this many until "Show all N". */
export const DECIDE_SHOWN = 5;
/**
 * The list as it shows: Decide past its first `DECIDE_SHOWN` folded until the reader shows all, and Handled today
 * folded until the reader unfolds it, except the selected step, which always shows. j and k walk these.
 */
export function shownEntries(entries: readonly TriageEntry[], decideOpen: boolean, selected: string | undefined, handledOpen = false): TriageEntry[] {
  let decide = 0;
  return entries.filter((entry) => {
    if (entry.group === 'handled') return handledOpen || entry.id === selected;
    return entry.group !== 'decide' || decideOpen || decide++ < DECIDE_SHOWN || entry.id === selected;
  });
}

/**
 * The open step after `from`, in list order, else the first open one before it: where the selection goes after an
 * action. Undefined when nothing is open: Triage is done.
 */
export function nextOpen(entries: readonly Pick<TriageEntry, 'id' | 'open'>[], from: string | undefined): string | undefined {
  const at = entries.findIndex((entry) => entry.id === from);
  const after = entries.slice(at + 1).find((entry) => entry.open && entry.id !== from);
  return (after ?? entries.slice(0, Math.max(0, at)).find((entry) => entry.open && entry.id !== from))?.id;
}
/**
 * Where j and k go: the next or previous step as the list shows (`shown`), from the selection, else the first or last.
 * A handled step that shows only because it is selected (Handled today folded) moves from its place in its own group
 * (`placed`), so j goes on to the step after it, as it did before it was handled. Undefined: nothing to move to.
 */
export function moveSelection(shown: readonly TriageEntry[], placed: readonly Pick<TriageEntry, 'id'>[], selected: string | undefined, direction: 1 | -1, handledOpen: boolean): string | undefined {
  const folded = !handledOpen && shown.some((entry) => entry.id === selected && entry.group === 'handled');
  const listed = new Set(shown.map((entry) => entry.id));
  const walk = folded ? placed.filter((entry) => listed.has(entry.id)) : shown;
  if (!walk.length) return undefined;
  const at = walk.findIndex((entry) => entry.id === selected);
  const to = at < 0 ? (direction > 0 ? 0 : walk.length - 1) : Math.max(0, Math.min(walk.length - 1, at + direction));
  return walk[to].id;
}
/**
 * The Triage bar's steps: the open steps the list shows, and the selected step when it is not open, each in its place in
 * its own group (`placed`), so a PR opened from a handled step reads its place and Next goes on to the step after it.
 */
export function barSteps<T extends Pick<TriageEntry, 'id' | 'open'>>(shown: readonly Pick<TriageEntry, 'id'>[], placed: readonly T[], selected: string | undefined): T[] {
  const listed = new Set(shown.map((entry) => entry.id));
  return placed.filter((entry) => listed.has(entry.id) && (entry.open || entry.id === selected));
}
/**
 * The selected step as the page shows it: the saved selection while it is listed, else the first open step (none, or
 * a selection no longer listed). Undefined only when nothing is open: Triage is done.
 */
export function selectedEntry(day: Pick<TriageDay, 'selected'>, entries: readonly TriageEntry[]): TriageEntry | undefined {
  return entries.find((entry) => entry.id === day.selected) ?? entries.find((entry) => entry.open);
}
/**
 * The open steps the sidebar's badge counts, straight from the page's steps and the day's marks: Next up and the
 * buckets not handled. It needs no merged list, so a page that is not on screen can count.
 */
export function liveOpenCount(day: Pick<TriageDay, 'marks'>, live: readonly Pick<SessionStep, 'id' | 'source'>[]): number {
  return live.filter((step) => {
    const mark = day.marks[step.id];
    // The same wake rule as `mergeTriage`: a snoozed or muted step that left the page and is back is open again.
    const woke = !!mark && setAside(mark.outcome) && mark.left;
    return step.source !== 'decide' && isOpen(woke ? undefined : mark, true);
  }).length;
}

/** What the parked steps' actions came to, against the page now (`settlePark`), with the park each was read from. */
export interface ParkPlan {
  settled: Partial<Record<string, ParkResult>>;
  going: Partial<Record<string, Park>>;
  /** The park each id was settled from (`Park.at`): a park another window already settled or restarted is left alone. */
  from: Partial<Record<string, number>>;
}
/**
 * Settles the day's parked steps against the page. A step missing from the page moved on only when `readComplete`
 * (the page has read every PR's status and the PR list now): a step gone for one render while a new head is unread is
 * not done. Undefined when nothing changes.
 */
export function planParks(
  day: Pick<TriageDay, 'marks'>,
  live: ReadonlyMap<string, { member: { headSha: string; url: string } }>,
  statusOf: (member: { url: string }) => QueueSignals | undefined,
  now: number,
  readComplete: boolean
): ParkPlan | undefined {
  const plan: ParkPlan = { settled: {}, going: {}, from: {} };
  let changed = false;
  for (const [id, value] of Object.entries(day.marks)) {
    if (value?.outcome !== 'parked' || !value.park) continue;
    const park = value.park;
    const step = live.get(id);
    if (!step) {
      if (!readComplete) continue;
      plan.settled[id] = { outcome: 'done', tone: 'success', text: 'It left your list.' };
    } else {
      const next = settlePark(park, step.member.headSha, statusOf(step.member), now);
      if ('result' in next) plan.settled[id] = next.result;
      else if (next.park !== park) plan.going[id] = next.park;
      else continue;
    }
    plan.from[id] = park.at;
    changed = true;
  }
  return changed ? plan : undefined;
}
/**
 * The plan applied to the day as saved now: only to parks still the ones it was read from, so a window with an older
 * day never overwrites what another window settled. `resolved`: the parks this update settled, for their toasts.
 */
export function applyParks(day: TriageDay, plan: ParkPlan, now: number): { day: TriageDay; resolved: string[] } {
  const current = (id: string) => day.marks[id]?.park?.at === plan.from[id] && day.marks[id]?.outcome === 'parked';
  let marks = { ...day.marks };
  const results = { ...day.results };
  const resolved: string[] = [];
  for (const [id, park] of Object.entries(plan.going)) {
    const kept = marks[id];
    if (park && kept && current(id)) marks[id] = { ...kept, park };
  }
  // A resolved step is open again, or moved on when its action came to that.
  for (const [id, result] of Object.entries(plan.settled)) {
    if (!result || !current(id)) continue;
    resolved.push(id);
    if (result.outcome === 'done') marks[id] = { outcome: 'done', at: now };
    else marks = without(marks, id);
    results[id] = result;
  }
  return { day: { ...day, marks, results }, resolved };
}

/**
 * A day this window could not save, laid over the day on disk: per step, the newer mark wins, and a step only this
 * window listed keeps its row. A day that has ended gives way to the newer one.
 */
export function overlayDay(disk: TriageDay, mine: TriageDay): TriageDay {
  if (mine.day !== disk.day) return mine.day > disk.day ? mine : disk;
  const order = [...disk.order];
  const steps = { ...disk.steps };
  const marks = { ...disk.marks };
  for (const id of mine.order) {
    const kept = mine.steps[id];
    if (!order.includes(id) && kept) {
      order.push(id);
      steps[id] = kept;
    }
  }
  // Each step's stamp comes with its mark: from this window where its mark won, else from the disk.
  let handledAt: Partial<Record<string, number>> = { ...disk.handledAt };
  for (const id of mine.order) if (!disk.order.includes(id) && mine.handledAt?.[id] !== undefined) handledAt[id] = mine.handledAt[id];
  for (const [id, mark] of Object.entries(mine.marks)) {
    const other = disk.marks[id];
    if (!mark || (other && mark.at < other.at)) continue;
    marks[id] = mark;
    handledAt = mine.handledAt?.[id] === undefined ? without(handledAt, id) : { ...handledAt, [id]: mine.handledAt[id] };
  }
  return {
    ...disk,
    // A fold either window opened stays open.
    ...(disk.decideOpen || mine.decideOpen ? { decideOpen: true } : {}),
    ...(disk.handledOpen || mine.handledOpen ? { handledOpen: true } : {}),
    ...(Object.keys(handledAt).length ? { handledAt } : {}),
    seen: disk.seen || mine.seen,
    order,
    steps,
    marks,
    fresh: [...new Set([...disk.fresh, ...mine.fresh])],
    read: [...new Set([...disk.read, ...mine.read])],
  };
}
export const markTriage = (day: TriageDay, id: string, mark: TriageMark): TriageDay => ({ ...day, marks: { ...day.marks, [id]: mark } });
export const selectTriage = (day: TriageDay, id: string | undefined): TriageDay => {
  if (day.selected === id) return day;
  const next: TriageDay = { ...day };
  if (id === undefined) delete next.selected;
  else next.selected = id;
  return next;
};
/** The record without `id`. */
export const without = <T>(record: Partial<Record<string, T>>, id: string): Partial<Record<string, T>> => Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
/** Triage was shown: the list holds from here, and steps that join are New. */
export const seeTriage = (day: TriageDay): TriageDay => (day.seen ? day : { ...day, seen: true });
/** Show all of Decide, or fold it back, for the rest of the day. */
export const showDecide = (day: TriageDay, open: boolean): TriageDay => (!!day.decideOpen === open ? day : { ...day, decideOpen: open });
/** Unfold Handled today, or fold it back, for the rest of the day. */
export const showHandled = (day: TriageDay, open: boolean): TriageDay => (!!day.handledOpen === open ? day : { ...day, handledOpen: open });

export interface TallyLine {
  key: TriageAct | 'snoozed' | 'muted' | 'skipped' | 'moved';
  count: number;
  text: string;
}
/**
 * Today's tally, for the done summary: what was merged, reviewed, answered and closed from Triage, what was snoozed,
 * muted or skipped, and what moved on elsewhere (it left the list while still open). Lines with nothing are left out.
 */
export function triageTally(day: Pick<TriageDay, 'marks'>, entries: readonly TriageEntry[]): TallyLine[] {
  const count = { merged: 0, reviewed: 0, replied: 0, closed: 0, snoozed: 0, muted: 0, skipped: 0, moved: 0 };
  for (const entry of entries) {
    const mark = day.marks[entry.id];
    const act = mark?.act;
    if (act === 'merged' || act === 'closed' || act === 'replied') count[act]++;
    else if (act === 'approved' || act === 'changes' || act === 'reviewed') count.reviewed++;
    else if (entry.outcome === 'snoozed' || entry.outcome === 'muted' || entry.outcome === 'skipped') count[entry.outcome]++;
    else if (entry.outcome === 'done') count.moved++;
  }
  const words: [TallyLine['key'], number, string][] = [
    ['merged', count.merged, 'merged'],
    ['reviewed', count.reviewed, 'reviewed'],
    ['replied', count.replied, count.replied === 1 ? 'reply sent' : 'replies sent'],
    ['closed', count.closed, 'closed'],
    ['snoozed', count.snoozed, 'snoozed'],
    ['muted', count.muted, 'muted'],
    ['skipped', count.skipped, 'skipped'],
    ['moved', count.moved, 'moved on elsewhere'],
  ];
  return words.filter(([, n]) => n > 0).map(([key, n, text]) => ({ key, count: n, text: `${n} ${text}` }));
}

/**
 * What is likely to land next, for the done summary: your open PRs that are approved and whose checks are running for
 * their head, at most `limit`, the nearest to done first. Status read for an older head does not count.
 */
export function likelyToLand(
  members: readonly Pick<ReviewMember, 'url' | 'number' | 'title' | 'author' | 'headSha' | 'state' | 'merged' | 'isDraft'>[],
  statusOf: (member: { url: string }) => Pick<QueueSignals, 'headSha' | 'checks' | 'readiness'> | undefined,
  login: string,
  limit = 3
): { url: string; number: number; title: string; running: number; total: number }[] {
  const me = login.toLowerCase();
  const seen = new Set<string>();
  const found: { url: string; number: number; title: string; running: number; total: number }[] = [];
  for (const member of members) {
    if (seen.has(member.url) || member.author.toLowerCase() !== me || member.state !== 'open' || member.merged || member.isDraft) continue;
    seen.add(member.url);
    const signals = statusOf(member);
    if (!signals || signals.headSha !== member.headSha || signals.checks.state !== 'pending' || signals.readiness?.reviewDecision !== 'APPROVED') continue;
    found.push({ url: member.url, number: member.number, title: member.title, running: signals.checks.running ?? 0, total: signals.checks.total });
  }
  return found.sort((a, b) => a.running / Math.max(1, a.total) - b.running / Math.max(1, b.total)).slice(0, limit);
}

// ── On disk ──

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const KINDS: readonly StepKind[] = ['reply', 'changes', 'review', 'rereview', 'merge', 'fix', 'decide'];
const SOURCES: readonly SessionStep['source'][] = ['next', 'more', 'decide'];
const OUTCOMES: readonly TriageOutcome[] = ['done', 'skipped', 'snoozed', 'muted', 'parked', 'opened'];
const ACTS: readonly TriageAct[] = ['merged', 'closed', 'approved', 'changes', 'replied', 'reviewed'];
function readKept(id: string, value: unknown): KeptStep | undefined {
  if (!isRecord(value)) return;
  const { url, repo, number, title, author, kind, source, why } = value;
  if (typeof url !== 'string' || typeof repo !== 'string' || typeof number !== 'number' || typeof title !== 'string') return;
  if (!KINDS.includes(kind as StepKind) || !SOURCES.includes(source as SessionStep['source'])) return;
  return { id, url, repo, number, title, author: typeof author === 'string' ? author : '', kind: kind as StepKind, source: source as SessionStep['source'], why: typeof why === 'string' ? why : '' };
}
function readPark(value: unknown): Park | undefined {
  if (!isRecord(value)) return;
  const { action, headSha, at, running } = value;
  if ((action !== 'rerun-failed' && action !== 'update-branch') || typeof headSha !== 'string' || typeof at !== 'number') return;
  return { action, headSha, at, ...(running === true ? { running: true } : {}) };
}
function readMark(value: unknown): TriageMark | undefined {
  if (!isRecord(value) || !OUTCOMES.includes(value.outcome as TriageOutcome) || typeof value.at !== 'number') return;
  const park = readPark(value.park);
  return {
    outcome: value.outcome as TriageOutcome,
    at: value.at,
    ...(ACTS.includes(value.act as TriageAct) ? { act: value.act as TriageAct } : {}),
    ...(typeof value.note === 'string' ? { note: value.note } : {}),
    ...(park ? { park } : {}),
    ...(value.left === true ? { left: true } : {}),
  };
}
function readResult(value: unknown): ParkResult | undefined {
  if (!isRecord(value) || (value.outcome !== 'done' && value.outcome !== 'open') || typeof value.text !== 'string') return;
  if (!['neutral', 'danger', 'success', 'attention'].includes(value.tone as string)) return;
  return { outcome: value.outcome, tone: value.tone as ParkResult['tone'], text: value.text };
}

export const serializeTriage = (day: TriageDay): string => JSON.stringify(day);
/**
 * A saved day, read back. Fail closed: anything that is not a day of this version, or a day that has ended, reads
 * as a new day; a row or mark that does not read is dropped, never guessed.
 */
export function parseTriage(text: string | null | undefined, now: number): TriageDay {
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  if (!isRecord(value) || value.version !== 1 || typeof value.day !== 'number' || value.day !== triageDayStart(now)) return newTriageDay(now);
  const steps: Record<string, KeptStep> = {};
  if (isRecord(value.steps))
    for (const [id, kept] of Object.entries(value.steps)) {
      const read = readKept(id, kept);
      if (read) steps[id] = read;
    }
  const order = [...new Set(strings(value.order))].filter((id) => id in steps);
  const listed = new Set(order);
  const marks: Record<string, TriageMark> = {};
  if (isRecord(value.marks))
    for (const [id, mark] of Object.entries(value.marks)) {
      const read = readMark(mark);
      if (read && listed.has(id)) marks[id] = read;
    }
  const results: Record<string, ParkResult> = {};
  if (isRecord(value.results))
    for (const [id, result] of Object.entries(value.results)) {
      const read = readResult(result);
      if (read && listed.has(id)) results[id] = read;
    }
  const selected = typeof value.selected === 'string' && listed.has(value.selected) ? value.selected : undefined;
  const handledAt = isRecord(value.handledAt)
    ? Object.fromEntries(Object.entries(value.handledAt).filter(([id, at]) => listed.has(id) && typeof at === 'number' && Number.isFinite(at)) as [string, number][])
    : undefined;
  return {
    version: 1,
    day: value.day,
    seen: value.seen === true,
    order,
    steps: Object.fromEntries(order.map((id) => [id, steps[id]])),
    marks,
    fresh: strings(value.fresh).filter((id) => listed.has(id)),
    ...(selected ? { selected } : {}),
    read: strings(value.read).filter((id) => listed.has(id)),
    results,
    open: typeof value.open === 'number' && Number.isFinite(value.open) && value.open >= 0 ? Math.floor(value.open) : 0,
    ...(value.decideOpen === true ? { decideOpen: true } : {}),
    ...(value.handledOpen === true ? { handledOpen: true } : {}),
    ...(handledAt ? { handledAt } : {}),
  };
}
