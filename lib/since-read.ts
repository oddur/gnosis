import { OTHER_CHANGES_ID, sectionStableId } from './section-ids';
import type { Slide } from './types';

/**
 * "Since you read" (docs: section reuse after a push, design §4). When an explanation was updated after a push, the
 * reader sees what changed since the version they last opened: each section is New, Rewritten or Unchanged, and the
 * sections that are gone are named. Pure and renderer-safe; components/PrExplanation.tsx records the baseline.
 *
 * Sections are matched by their stable ids (lib/section-ids.ts). A kept section keeps its id, so it is Unchanged.
 * A section written again gets a fresh id: it is Rewritten when it takes the place of a section of the baseline that
 * is gone (the same title, else the most files in common), and New otherwise. "Other changes" keeps its id but is
 * always written again (lib/explanation-reuse.ts), so it is Rewritten.
 *
 * The rule fails closed. When the versions between the baseline and the explanation shown are not one chain of
 * updates (a full regenerate happened), nothing can be Unchanged: the whole explanation is rewritten.
 */

/** A section as the baseline keeps it: enough to match it and to name it when it is gone. */
export interface ReadSection {
  id: string;
  title: string;
  /** The files its code shows, for matching a rewritten section to the one it replaces. */
  files: string[];
}

/** A version of the explanation the reader opened. */
export interface ReadVersion {
  reviewId: string;
  /** When the version was saved (ISO), to tell an older version from a newer one. */
  savedAt?: string;
  headSha?: string;
  sections: ReadSection[];
  /** A fingerprint of the Brief, or the change overview without one (`briefFingerprint`): absent in older records. */
  brief?: string;
  /**
   * The changed sections the reader has read in this version (`sectionsNowSeen`), and `REMOVALS_SHOWN` once a strip of
   * removals alone has shown. The strip clears once every changed section is in it.
   */
  seen?: string[];
}

/**
 * What is saved per PR: the version the reader opened last (`current`), and the one they had opened before it
 * (`previous`), which `current` is compared against while the reader reads it.
 */
export interface SinceReadRecord {
  current: ReadVersion;
  previous?: ReadVersion;
}

/** The record's key in the review state, per PR (or stack), beside its viewed parts. */
export const sinceReadKey = (subject: string) => `gnosis-explanation-read:${subject}`;

/** A version's sections as the record keeps them. */
export function readSections(slides: readonly Pick<Slide, 'id' | 'stableId' | 'slideNumber' | 'title' | 'diffHunks'>[]): ReadSection[] {
  return slides.map((slide) => ({
    id: sectionStableId(slide),
    title: slide.title,
    files: [...new Set(slide.diffHunks.map((hunk) => hunk.filePath))],
  }));
}

const isString = (value: unknown): value is string => typeof value === 'string';
function readVersion(value: unknown): ReadVersion | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (!isString(raw.reviewId) || !Array.isArray(raw.sections)) return undefined;
  const sections = raw.sections.flatMap((section: unknown): ReadSection[] => {
    if (!section || typeof section !== 'object') return [];
    const s = section as Record<string, unknown>;
    if (!isString(s.id) || !isString(s.title)) return [];
    return [{ id: s.id, title: s.title, files: Array.isArray(s.files) ? s.files.filter(isString) : [] }];
  });
  return {
    reviewId: raw.reviewId,
    ...(isString(raw.savedAt) ? { savedAt: raw.savedAt } : {}),
    ...(isString(raw.headSha) ? { headSha: raw.headSha } : {}),
    sections,
    ...(isString(raw.brief) ? { brief: raw.brief } : {}),
    ...(Array.isArray(raw.seen) ? { seen: raw.seen.filter(isString) } : {}),
  };
}

/** A saved record, or undefined for none or one that does not read. */
export function readSinceReadRecord(value: unknown): SinceReadRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const current = readVersion((value as Record<string, unknown>).current);
  if (!current) return undefined;
  const previous = readVersion((value as Record<string, unknown>).previous);
  return previous ? { current, previous } : { current };
}

/** Saved later than `than`: unknown times count as later, so the record moves on. */
const savedAfter = (version: ReadVersion, than: ReadVersion) =>
  !version.savedAt || !than.savedAt || version.savedAt >= than.savedAt;

/**
 * The reader opens `opened`: the record to save (undefined when it stays as it is) and the version to compare
 * `opened` against. Opening a newer version moves the record on; opening the same one again keeps its baseline, so the
 * markers stay while the reader reads it; opening an older version changes nothing and shows no markers.
 */
export function openVersion(
  record: SinceReadRecord | undefined,
  opened: ReadVersion
): { save?: SinceReadRecord; baseline?: ReadVersion } {
  if (!record) return { save: { current: opened } };
  if (record.current.reviewId === opened.reviewId) return { baseline: record.previous };
  if (record.previous?.reviewId === opened.reviewId || !savedAfter(opened, record.current)) return {};
  return { save: { current: opened, previous: record.current }, baseline: record.current };
}

/**
 * Whether `current` is an update of `baseline` through updates alone (`updatedFrom` names the version each one
 * updated, lib/explanation-reuse.ts `ReuseInfo.from`). A version written whole breaks the chain.
 */
export function reuseChain(current: string, baseline: string, updatedFrom: (id: string) => string | undefined, limit = 100): boolean {
  let id: string | undefined = current;
  for (let step = 0; step < limit && id; step++) {
    id = updatedFrom(id);
    if (id === baseline) return true;
  }
  return false;
}

export type SectionChange = 'new' | 'rewritten' | 'unchanged';

export type SinceRead =
  /** Each section's change by its stable id, and the titles of the baseline's sections that are gone. */
  | { kind: 'sections'; status: Map<string, SectionChange>; replaces?: Map<string, string>; removed: string[]; counts: Record<SectionChange, number> }
  /** A full regenerate between the two versions: every section was written again, none can be called Unchanged. */
  | { kind: 'rewritten' };

const titleKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * What changed in `current` since `baseline`, or undefined without a baseline (the reader never opened an earlier
 * version) or when it is the same version. `chained`: `current` updated `baseline` through updates alone (`reuseChain`).
 */
export function sinceRead(
  current: { reviewId: string; sections: readonly ReadSection[] },
  baseline: ReadVersion | undefined,
  chained: boolean
): SinceRead | undefined {
  if (!baseline || baseline.reviewId === current.reviewId) return undefined;
  if (!chained) return { kind: 'rewritten' };
  const before = new Set(baseline.sections.map((section) => section.id));
  const now = new Set(current.sections.map((section) => section.id));
  const status = new Map<string, SectionChange>();
  const fresh: ReadSection[] = [];
  for (const section of current.sections) {
    if (before.has(section.id)) status.set(section.id, section.id === OTHER_CHANGES_ID ? 'rewritten' : 'unchanged');
    else fresh.push(section);
  }
  // The baseline's sections that are gone, each taken by at most one section written again.
  const open = baseline.sections.filter((section) => !now.has(section.id));
  const replaces = new Map<string, string>();
  const take = (section: ReadSection, match: ReadSection | undefined) => {
    if (!match) return;
    open.splice(open.indexOf(match), 1);
    replaces.set(section.id, match.id);
    status.set(section.id, 'rewritten');
  };
  for (const section of fresh) take(section, open.find((gone) => titleKey(gone.title) === titleKey(section.title)));
  for (const section of fresh) {
    if (status.has(section.id)) continue;
    let best: ReadSection | undefined;
    let shared = 0;
    for (const gone of open) {
      const count = gone.files.filter((file) => section.files.includes(file)).length;
      if (count > shared) [best, shared] = [gone, count];
    }
    take(section, best);
    if (!status.has(section.id)) status.set(section.id, 'new');
  }
  const counts = { new: 0, rewritten: 0, unchanged: 0 };
  for (const change of status.values()) counts[change]++;
  return { kind: 'sections', status, replaces, removed: open.map((section) => section.title), counts };
}

/** A section's badge: New and Rewritten have one; Unchanged has none. Every section is rewritten after a regenerate. */
export function sectionBadge(result: SinceRead | undefined, id: string): 'new' | 'rewritten' | undefined {
  if (!result || result.kind === 'rewritten') return undefined;
  const change = result.status.get(id);
  return change === 'unchanged' ? undefined : change;
}

/** The sections, by stable id, the reader still has to view for the strip to clear: the new and rewritten ones. */
export function changedSections(result: SinceRead, ids: readonly string[]): string[] {
  return result.kind === 'rewritten' ? [...ids] : ids.filter((id) => sectionBadge(result, id));
}

/** Reader positions are 1-based. Start after the current topic, wrapping back to earlier unread changes. */
export function unreadTopics(ids: readonly string[], changed: readonly string[], seen: ReadonlySet<string>, reading: number) {
  if (!changed.length) return { positions: [], next: undefined };
  const remaining = new Set(changed.filter((id) => !seen.has(id)));
  const positions = ids.flatMap((id, i) => remaining.has(id) ? [i + 1] : []);
  return { positions, next: positions.find((index) => index > reading) ?? positions.at(0) };
}

/** How many commits came after `from` up to `to`, in the PR's commits (oldest first); undefined when unknown. */
export function commitsSince(shas: readonly string[], from: string | undefined, to: string | undefined): number | undefined {
  if (!from || !to || from === to) return undefined;
  const start = shas.indexOf(from);
  const end = shas.indexOf(to);
  return start >= 0 && end > start ? end - start : undefined;
}

/** Saved once a strip with removals and nothing to read has shown: it shows on that one open. */
export const REMOVALS_SHOWN = '#removals';

/**
 * The changed sections (`changedSections`) the reader reads now in this version, by stable id: one they mark viewed
 * here, or, for one that already read as viewed when it opened (carried marks) or has no files to mark, one they
 * scroll to (`reading`, 1-based). Viewed marks carried from the version before never count by themselves.
 */
export function sectionsNowSeen(input: {
  changed: readonly string[];
  ids: readonly string[];
  /** Each section's Viewed state; undefined for one with no files. */
  viewed: readonly (boolean | undefined)[];
  viewedAtOpen: ReadonlySet<string>;
  reading: number;
  seen: ReadonlySet<string>;
}): string[] {
  return input.changed.filter((id) => {
    if (input.seen.has(id)) return false;
    const at = input.ids.indexOf(id);
    if (at < 0) return false;
    const viewed = input.viewed[at];
    if (viewed === undefined || input.viewedAtOpen.has(id)) return input.reading === at + 1;
    return viewed;
  });
}

/** What the reader had already read of `opened` when it opens: nothing on its first open. */
export const seenOnOpen = (record: SinceReadRecord | undefined, opened: Pick<ReadVersion, 'reviewId'>): string[] =>
  record?.current.reviewId === opened.reviewId ? (record.current.seen ?? []) : [];

/**
 * Saves sections as seen on the newest record this session knows (`latest`, the one it read or wrote at open), not on
 * what saved state holds: a mark made while an earlier save is still in flight keeps the earlier one.
 */
export function seenRecorder(reviewId: string, latest: SinceReadRecord | undefined, write: (record: SinceReadRecord) => void) {
  let record = latest;
  return (ids: readonly string[]) => {
    const next = ids.length ? withSeen(record, reviewId, ids) : undefined;
    if (!next) return;
    record = next;
    write(next);
  };
}

/** The record with `ids` added to what the reader has seen of `reviewId`; undefined when it records another version. */
export function withSeen(record: SinceReadRecord | undefined, reviewId: string, ids: readonly string[]): SinceReadRecord | undefined {
  if (!record || record.current.reviewId !== reviewId) return undefined;
  const seen = [...new Set([...(record.current.seen ?? []), ...ids])];
  return { ...record, current: { ...record.current, seen } };
}

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** The strip's words: its lead, the counts (none that are zero), and the removed line. */
export interface SinceReadStrip {
  lead: string;
  counts: string[];
  removed?: { label: string; titles: string[] };
}

/** "Since you read (2 commits ago): 1 new · 2 rewritten · 5 unchanged", as parts. */
export function sinceReadStrip(result: SinceRead, commits?: number): SinceReadStrip {
  const ago = commits ? ` (${plural(commits, 'commit')} ago)` : '';
  if (result.kind === 'rewritten') return { lead: `Explanation rewritten since you read${ago}`, counts: [] };
  const { counts } = result;
  return {
    lead: `Since you read${ago}`,
    counts: [
      counts.new && `${counts.new.toLocaleString()} new`,
      counts.rewritten && `${counts.rewritten.toLocaleString()} rewritten`,
      counts.unchanged && `${counts.unchanged.toLocaleString()} unchanged`,
    ].filter((part): part is string => !!part),
    ...(result.removed.length
      ? { removed: { label: `${plural(result.removed.length, 'section')} removed since you read`, titles: result.removed } }
      : {}),
  };
}

/**
 * Whether an explanation is an update the reader has not opened, after a version they did open: undefined when it is
 * not (never opened, opened already, or written whole). `written`, how many sections it wrote again, is known when it
 * updated the very version opened; further behind, the counts of the updates between are not at hand, so none.
 */
export function explanationUpdate(entry: { id: string; reuse?: { from: string; written: number } }, opened: string | undefined): { written?: number } | undefined {
  if (!entry.reuse || !opened || entry.id === opened) return undefined;
  return entry.reuse.from === opened ? { written: entry.reuse.written } : {};
}

/**
 * The queue's line for an explanation (components/QueueRow.tsx and the saved list): an update of the version the
 * reader opened says how many sections it wrote again (lib/explanation-reuse.ts); else "Explanation ready".
 */
export function explanationStateLabel(entry: { id: string; reuse?: { from: string; written: number } }, opened: string | undefined): string {
  const update = explanationUpdate(entry, opened);
  if (!update) return 'Explanation ready';
  // An update that wrote nothing again says only that it updated: "0 sections rewritten" reads as a fault.
  if (update.written === 0) return 'Explanation updated';
  return update.written !== undefined ? `Explanation updated · ${sectionsRewritten(update.written)}` : 'Explanation updated since you read';
}

/** The same update in a badge's few words (Triage's rows, lib/triage-badges.ts): "Updated · 2 rewritten". */
export const explanationUpdateBadge = (update: { written?: number }) =>
  update.written === 0 ? 'Updated' : update.written !== undefined ? `Updated · ${update.written.toLocaleString()} rewritten` : 'Updated since you read';

/** "2 sections rewritten": what an update after a push wrote again. */
export const sectionsRewritten = (written: number) => `${plural(written, 'section')} rewritten`;

/** A short fingerprint of the Brief, or the change overview without one: what "Brief updated" compares. */
export function briefFingerprint(review: { brief?: unknown; summary?: string }): string {
  const text = JSON.stringify(review.brief ?? review.summary ?? '');
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

/**
 * Whether the Brief (or overview) changed since the version the reader read: by fingerprint when both versions have
 * one; else, for an older record, when the update changed any section (a Brief is written from its sections). A full
 * regenerate with no fingerprint says nothing either way, so no.
 */
export function briefChanged(result: SinceRead | undefined, baseline?: string, current?: string): boolean {
  if (!result) return false;
  if (baseline !== undefined && current !== undefined) return baseline !== current;
  return result.kind === 'sections' && (result.counts.new > 0 || result.counts.rewritten > 0 || result.removed.length > 0);
}
