import type { DiffHunk, ReviewGuide, Slide } from './types';
import type { GapHunk } from './diff-gaps';
import type { CodePalette } from './code-palette';
import type { D2Render } from './d2';
import { readExplanationDiagrams, orderDiagrams, type ExplanationDiagram } from './explanation-diagrams';
import { singleSection } from './explanation-shape';
import { normalizeReviewTerms } from './explanation-terms';
import { normalizeSectionExcerpts, resolveExcerptFence, type ExcerptScope } from './explanation-excerpts';
import { withoutCheckMarks } from './narrative-review';
import { sliceOwners, rangeBlockHunks } from './explanation-ranges';
import { groupSlideHunks } from './slide-file-groups';
import { reviewGapHunks } from './review-gap-hunks';
import { DEFAULT_DIFF_APPEARANCE, diffContextLines, reviewFileStatus, type DiffAppearance } from './review-diff';
import { topToBottomSource } from './diagram-direction';
import { looksLikePackedList, splitIntoProseChecks } from './review-checks';
import { normalizeMechanism } from './mechanism';
import { normalizeD2Diagram } from './diagram-spec';
import { sectionDiagramEvidence } from './diagram-evidence';
import { imageMimeType } from './review-images';
import type { MermaidKind } from './mermaid-diagram';
import { sourceForPath } from './workbench';
import { showHiddenCharacters } from './visible-characters';
import {
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  omitEvidence,
  withoutEvidence,
  type ExplanationSnapshot,
  type SnapshotCode,
  type SnapshotD2,
  type SnapshotDiagram,
  type SnapshotFile,
  type SnapshotPr,
  type SnapshotSection,
} from './explanation-snapshot';

/**
 * Builds an explanation snapshot (lib/explanation-snapshot.ts) from a saved explanation, with what the reader already
 * has: no model call, no GitHub read. Only content that was generated goes in; a diagram planned On request and never
 * drawn, or an illustration never created, is left out. The drawing and highlighting are passed in
 * (lib/explanation-snapshot-render.ts in the app; fakes in the unit tests), so this stays pure.
 */
export interface SnapshotRenderers {
  /** A Mermaid diagram's SVG for a theme, as the Explanation tab draws it. */
  mermaid: (source: string, dark: boolean, kind: MermaidKind) => Promise<string>;
  /** A D2 diagram's frames for a theme. Without it, D2 diagrams are left out. */
  d2?: (source: string, dark: boolean) => Promise<D2Render>;
  /** Each shown hunk of a file block, pre-highlighted as the Explanation tab highlights it. */
  diff: (file: SnapshotDiffInput) => Promise<string[]>;
  /** The palette of the diffs' syntax theme, for file headers and gap bars. */
  palette?: (theme: string) => Promise<CodePalette | undefined>;
  /** The Pierre theme the section's saved hunks were highlighted in (components/ReviewDiff.tsx `reviewDiffTheme`). */
  theme: (hunks: readonly DiffHunk[]) => string;
}

/** One file block of a section, as its code column shows it. */
export interface SnapshotDiffInput {
  path: string;
  status?: SnapshotFile['status'];
  theme: string;
  /** The hunks the section shows (lib/review-gap-hunks.ts), the same ones ReviewDiff hands to ChangesDiff. */
  hunks: GapHunk[];
}

export interface SnapshotOptions {
  code: SnapshotCode;
  gnosisVersion: string;
  now?: Date;
  /** The reader's diff appearance; its context lines decide which unchanged lines show. */
  appearance?: DiffAppearance;
}

/** The file blocks a section's code column shows, cut as SlideView and ReviewDiff cut them. */
export function sectionDiffInputs(
  review: ReviewGuide,
  slide: Slide,
  section: number,
  theme: (hunks: readonly DiffHunk[]) => string,
  appearance: DiffAppearance = DEFAULT_DIFF_APPEARANCE
): (SnapshotDiffInput & { previousPath?: string })[] {
  const context = diffContextLines(appearance);
  const owners = sliceOwners(review.slides);
  const metadata = new Map(review.changedFiles?.map((file) => [file.filename, file]));
  return groupSlideHunks(slide.diffHunks).flatMap((group) => {
    if (imageMimeType(group.filePath)) return [];
    const ranged = rangeBlockHunks(group.hunks, { context, owners, section });
    const known = metadata.get(group.filePath);
    const status = reviewFileStatus(known?.status, ranged.hunks);
    // Review checks stay in view with context around them, as in the tab (components/SlideView.tsx `pinnedLines`).
    const pins = (slide.reviewChecks ?? [])
      .filter((check) => check.filePath === group.filePath && check.startLine != null)
      .map((check) => ({ line: check.startLine as number }));
    const shown = reviewGapHunks(ranged.hunks, { status, context, pins });
    if (!shown.hunks.length) return [];
    return [
      {
        path: displayPath(review, group.filePath),
        ...(known?.previousFilename ? { previousPath: displayPath(review, known.previousFilename) } : {}),
        ...(isStatus(status) ? { status } : {}),
        theme: theme(group.hunks),
        // Bidi controls and invisible characters show as markers, in the highlighted code too (lib/visible-characters.ts).
        hunks: shown.hunks.map((hunk) => ({ ...hunk, rows: hunk.rows.map((row) => ({ ...row, text: showHiddenCharacters(row.text) })) })),
      },
    ];
  });
}

const isStatus = (value: unknown): value is SnapshotFile['status'] =>
  value === 'added' || value === 'deleted' || value === 'modified' || value === 'renamed';

/** A stack's file paths carry their PR's prefix; the reader shows the path in its repository. */
const displayPath = (review: ReviewGuide, filePath: string) => sourceForPath(review, filePath).path;

/** A copy with every `filePath` in it shown as in the repository: diagram links and evidence land on the code's paths. */
function withDisplayPaths<T>(value: T, review: ReviewGuide): T {
  if (Array.isArray(value)) return value.map((item: unknown) => withDisplayPaths(item, review)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, key === 'filePath' && typeof item === 'string' ? displayPath(review, item) : withDisplayPaths(item, review)])
  ) as T;
}

const FENCE = /^([ \t]*)(`{3,}|~{3,})[ \t]*excerpt[ \t]*\n([\s\S]*?)\n\1\2[ \t]*$/gm;

/**
 * The narrative's ```excerpt fences: with code, each becomes a plain ```diff block of the lines it names; without,
 * each is removed. The tab draws them from the section's hunks, which a snapshot without code does not have.
 */
export function resolveExcerptFences(text: string, hunks: readonly DiffHunk[], scope: ExcerptScope, code: SnapshotCode): string {
  return text
    .replace(FENCE, (_match, indent: string, fence: string, body: string) => {
      if (code === 'none') return '';
      const excerpt = resolveExcerptFence(body, hunks, scope);
      if (!excerpt) return '';
      const lines = excerpt.hunks.flatMap((hunk) => [hunk.header, ...hunk.content.split('\n')]);
      return [`${indent}${fence}diff`, ...lines.map((line) => `${indent}${line}`), `${indent}${fence}`].join('\n');
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** "What to check" as the tab lists it: the structured checks, else the focus split into sentences. */
export function sectionChecks(slide: Pick<Slide, 'reviewChecks' | 'reviewFocus'>): string[] {
  const checks = (slide.reviewChecks ?? []).map((check) => check.text.trim()).filter(Boolean);
  if (checks.length === 1 && (looksLikePackedList(checks[0]) || checks[0].length > 180)) return splitIntoProseChecks(checks[0]);
  if (checks.length) return checks;
  const focus = slide.reviewFocus?.trim() ?? '';
  if (!focus) return [];
  return looksLikePackedList(focus) || focus.length > 180 ? splitIntoProseChecks(focus) : [focus];
}

function prsOf(review: ReviewGuide): SnapshotPr[] {
  const members = review.snapshot?.subject.members ?? [];
  const fromUrl = (url: string, title: string, author?: string, headSha?: string): SnapshotPr | undefined => {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    return match
      ? { number: Number(match[2]), title, url, repo: match[1], ...(author ? { author } : {}), ...(headSha ? { headSha } : {}) }
      : undefined;
  };
  const prs = members.length
    ? members.map((member) => fromUrl(member.url, member.title, member.author, member.headSha))
    : [fromUrl(review.prUrl, review.prTitle, review.author, review.headSha)];
  return prs.filter((pr): pr is SnapshotPr => !!pr);
}

async function snapshotDiagram(diagram: ExplanationDiagram, code: SnapshotCode, renderers: SnapshotRenderers): Promise<SnapshotDiagram | undefined> {
  const base = { id: diagram.id, kind: diagram.kind, title: diagram.title, question: diagram.question, takeaway: diagram.takeaway };
  const links = code === 'diffs' && diagram.links?.length ? { links: diagram.links } : {};
  if (diagram.mermaid) {
    const kind: MermaidKind = diagram.kind === 'sequence' ? 'sequence' : 'architecture';
    try {
      const [light, dark] = await Promise.all([renderers.mermaid(diagram.mermaid, false, kind), renderers.mermaid(diagram.mermaid, true, kind)]);
      // A wide architecture diagram is drawn top to bottom in a narrow column (components/ExplanationDiagrams.tsx).
      const turned = kind === 'architecture' ? topToBottomSource(diagram.mermaid) : undefined;
      const topToBottom = turned
        ? await Promise.all([renderers.mermaid(turned, false, 'architecture'), renderers.mermaid(turned, true, 'architecture')]).then(
            ([l, d]) => ({ light: l, dark: d }),
            () => undefined
          )
        : undefined;
      return { ...base, mermaid: { source: diagram.mermaid, svg: { light, dark, ...(topToBottom ? { topToBottom } : {}) } }, ...links };
    } catch {
      // A diagram that does not draw shows nothing in the tab either.
      return undefined;
    }
  }
  if (diagram.svgIllustration)
    return { ...base, illustration: code === 'none' ? withoutEvidence(diagram.svgIllustration) : diagram.svgIllustration, ...links };
  return undefined;
}

async function snapshotDiagrams(review: ReviewGuide, diagrams: readonly ExplanationDiagram[], code: SnapshotCode, renderers: SnapshotRenderers) {
  const drawn = await Promise.all(orderDiagrams(diagrams).map((diagram) => snapshotDiagram(withDisplayPaths(diagram, review), code, renderers)));
  return drawn.filter((diagram): diagram is SnapshotDiagram => !!diagram);
}

async function snapshotD2(slide: Slide, code: SnapshotCode, renderers: SnapshotRenderers): Promise<SnapshotD2 | undefined> {
  const spec = slide.d2Diagram && normalizeD2Diagram(slide.d2Diagram);
  if (!spec || !renderers.d2 || slide.svgIllustration || slide.mechanism) return undefined;
  try {
    const [light, dark] = await Promise.all([renderers.d2(spec.source, false), renderers.d2(spec.source, true)]);
    const steps = spec.steps && code === 'none' ? spec.steps.map(omitEvidence) : spec.steps;
    return { spec: { ...spec, ...(steps ? { steps } : {}) }, frames: { light: light.frames, dark: dark.frames } };
  } catch {
    return undefined;
  }
}

/** The snapshot of what the Explanation tab shows for this explanation. */
export async function buildExplanationSnapshot(
  review: ReviewGuide,
  options: SnapshotOptions,
  renderers: SnapshotRenderers
): Promise<ExplanationSnapshot> {
  const { code } = options;
  const appearance = options.appearance ?? DEFAULT_DIFF_APPEARANCE;
  const context = diffContextLines(appearance);
  const owners = sliceOwners(review.slides);
  const single = singleSection(review);
  const terms = normalizeReviewTerms(review.terms);
  const prs = prsOf(review);
  if (!prs.length) throw new Error('Only a GitHub PR’s explanation can be exported.');
  const kind = review.snapshot?.subject.kind === 'stack' ? 'stack' : 'pr';
  const themes = new Set<string>();
  // Pierre puts its stylesheets and icon sprite in every hunk: kept once, for every diff (lib/explanation-snapshot.ts).
  const styles = new Set<string>();
  const sections: SnapshotSection[] = [];
  // Drafts are never exported: only written topics (`draftStatus` marks one still being written).
  const written = review.slides.filter((slide) => !slide.draftStatus);
  for (const [index, slide] of written.entries()) {
    const number = review.slides.indexOf(slide) + 1;
    const scope: ExcerptScope = { context, owners, section: number };
    const text = normalizeSectionExcerpts({ narrative: slide.narrative, details: slide.details }, slide.diffHunks, scope);
    const narrative = resolveExcerptFences(withoutCheckMarks(text.narrative), slide.diffHunks, scope, code);
    const details = text.details ? resolveExcerptFences(withoutCheckMarks(text.details), slide.diffHunks, scope, code) : '';
    // Saved D2 diagrams and mechanisms keep their stale click-to-code out, as the tab does (lib/diagram-evidence.ts).
    const legacy = sectionDiagramEvidence({ mechanism: slide.mechanism, d2Diagram: slide.d2Diagram }, slide.diffHunks, scope);
    const mechanism = !slide.svgIllustration && legacy.mechanism ? normalizeMechanism(withDisplayPaths(legacy.mechanism, review)) : null;
    let files: SnapshotFile[] = [];
    if (code === 'diffs') {
      const inputs = sectionDiffInputs(review, slide, number, renderers.theme, appearance);
      files = await Promise.all(
        inputs.map(async ({ previousPath, ...input }) => {
          themes.add(input.theme);
          const html = (await renderers.diff(input)).map((rendered) => splitDiffHtml(rendered, styles));
          const rows = input.hunks.flatMap((hunk) => hunk.rows);
          return {
            path: input.path,
            ...(previousPath ? { previousPath } : {}),
            ...(input.status ? { status: input.status } : {}),
            additions: rows.filter((row) => row.type === '+').length,
            deletions: rows.filter((row) => row.type === '-').length,
            hunks: input.hunks.map((hunk, i) => ({
              oldStart: hunk.oldStart,
              newStart: hunk.newStart,
              oldLines: hunk.rows.filter((row) => row.type !== '+').length,
              newLines: hunk.rows.filter((row) => row.type !== '-').length,
              html: html[i] ?? '',
            })),
          };
        })
      );
    }
    const own = readExplanationDiagrams(slide);
    // One section has no overview: its diagrams join the section's, as in the tab.
    const diagrams = single && index === 0 ? [...readExplanationDiagrams({ id: 'overview', diagrams: review.overviewDiagrams ?? [] }), ...own] : own;
    const d2 = await snapshotD2({ ...slide, d2Diagram: withDisplayPaths(legacy.d2Diagram ?? null, review) }, code, renderers);
    const checks = sectionChecks(slide);
    sections.push({
      id: slide.id,
      title: showHiddenCharacters(slide.title),
      narrative: showHiddenCharacters(narrative),
      ...(details ? { details: showHiddenCharacters(details) } : {}),
      checks: checks.map(showHiddenCharacters),
      diagrams: await snapshotDiagrams(review, diagrams, code, renderers),
      ...(d2 ? { d2 } : {}),
      ...(mechanism ? { mechanism: code === 'none' ? stripMechanism(mechanism) : mechanism } : {}),
      files,
      ...(slide.shownIn?.length && code === 'diffs' ? { shownIn: slide.shownIn.filter((n) => n >= 1 && n <= review.slides.length) } : {}),
    });
  }
  if (!sections.length) throw new Error('This explanation has no written sections yet.');
  const overview = single
    ? undefined
    : {
        summary: showHiddenCharacters(review.summary),
        diagrams: await snapshotDiagrams(review, readExplanationDiagrams({ id: 'overview', diagrams: review.overviewDiagrams ?? [] }), code, renderers),
      };
  const theme = [...themes][0];
  const palette = theme && renderers.palette ? await renderers.palette(theme).catch(() => undefined) : undefined;
  const first = prs[0];
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    meta: {
      title: showHiddenCharacters(kind === 'stack' ? (review.snapshot?.subject.title ?? review.prTitle) : review.prTitle),
      repo: first.repo,
      author: review.author || first.author || '',
      prs,
      scope: kind,
      ...(review.headSha ? { headSha: review.headSha } : {}),
      ...(review.baseSha ? { baseSha: review.baseSha } : {}),
      ...(review.generatedAt ? { generatedAt: review.generatedAt } : {}),
      exportedAt: (options.now ?? new Date()).toISOString(),
      gnosisVersion: options.gnosisVersion,
      code,
    },
    ...(overview ? { overview } : {}),
    ...(terms && Object.keys(terms).length ? { terms } : {}),
    sections,
    ...(theme ? { codeTheme: { name: theme, ...(palette ? { palette } : {}), styles: [...styles] } } : {}),
  };
}

function stripMechanism(scene: NonNullable<ReturnType<typeof normalizeMechanism>>) {
  return {
    ...scene,
    scenarios: scene.scenarios.map((scenario) => ({
      ...scenario,
      events: scenario.events.map(omitEvidence),
    })),
  };
}

/**
 * A hunk's pre-rendered HTML without what Pierre repeats in every one: its icon sprite (the shown hunks use none) and
 * its stylesheets, which go to `styles` once.
 */
export function splitDiffHtml(html: string, styles: Set<string>): string {
  return html
    .replace(/^\s*<svg data-icon-sprite[\s\S]*?<\/svg>/, '')
    .replace(/<style[^>]*>([\s\S]*?)<\/style>/g, (_match, css: string) => {
      styles.add(css);
      return '';
    })
    .trim();
}
