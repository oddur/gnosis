import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, ChevronRight, ExternalLink, GitPullRequest, Layers, Moon, PanelLeft, Sun, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Markdown } from './Markdown';
import { SymbolKindTitles } from './SymbolLink';
import { ExplanationOpenPoints } from './ExplanationOpenPoints';
import { ExplanationCantTell } from './ExplanationCantTell';
import { DiagramStack } from './ExplanationDiagrams';
import { D2Diagram } from './D2Diagram';
import { MechanismDiagram } from './MechanismDiagram';
import { DiffFileHeader } from './DiffFileHeader';
import { ELSEWHERE, HeaderRow, HunkScopeLabel, TopLevelLabel, elsewhereBody, hiddenBody, hiddenLabel, type GapTargets } from './DiffHunkHeader';
import { OutlineView } from './DiffOutlineView';
import { SectionSymbolList } from './SectionSymbols';
import { SearchableSelectBase } from './SearchableSelectBase';
import { Button } from './ui/button';
import { SchemaDiffCards } from './SchemaDiffCards';
import { SchemaDiagramFrame } from './SchemaDiagramCard';
import { SymbolNoteView } from './SymbolNoteView';
import { InlineCodeExplanation } from './InlineCodeExplanation';
import { SymbolLinkContext, type SymbolLinkScope } from './SymbolLink';
import type { SymbolNote } from '../lib/symbol-notes';
import { SYMBOL_USES_CSS, clearSymbolUses, highlightsSupported, paintSymbolUses, symbolUses } from '../lib/symbol-uses';
import type { ChangedSymbol } from '../lib/symbol-outline';
import type { SectionSymbol } from '../lib/section-symbols';
import type { HiddenTarget } from '../lib/diff-gaps';
import type { HunkScope } from '../lib/hunk-scopes';
import type { DefinitionKind, SyntaxDefinition } from '../lib/syntax-scope';
import { ExplanationSplit } from './ExplanationSplit';
import { ExplanationBriefTop } from './ExplanationBrief';
import { LookCloselyLine } from './LookCloselyLine';
import { snapshotLookClosely } from '../lib/hunk-tags-snapshot';
import { DiffStats } from './DiffStats';
import { ExcerptContext } from './excerpt-context';
import { TermContext, TermSectionContext, type TermSource } from './ExplanationTerm';
import { DiagramSourceContext, type DiagramSources } from '../lib/diagram-sources';
import { FileIconContext, type FileIcon } from '../lib/file-icon-source';
import { termMarkdown } from '../lib/explanation-terms';
import { markHere } from '../lib/diff-here';
import { codePaletteCSS } from '../lib/code-palette';
import { DIFF_HOST_STYLE } from '../lib/diff-host-style';
import { topToBottomSource } from '../lib/diagram-direction';
import { dependencyMermaid, exportFoldable, type DependencyDiagramData } from '../lib/dependency-graph-display';
import { createColumnLayout, type ColumnLayout } from '../lib/explanation-column-layout';
import { landOnSection, legacySectionId, MOVED_SECTION_NOTICE } from '../lib/section-ids';
import { atScrollEnd, isReaderKey, navCurrent, navHandBack, navJump, navScrolled, navStart, navStep, readingPosition, type ReaderNav } from '../lib/reader-navigation';
import { hunkRange, type DiffRow } from '../lib/diff-gaps';
import { snapshotSanitizer } from '../lib/snapshot-sanitize';
import {
  openViewedStore,
  snapshotSectionViewed,
  toggleSnapshotSection,
  viewedIds,
  type SnapshotSectionViewed,
  type ViewedIds,
  type ViewedStore,
} from '../lib/explanation-snapshot-viewed';
import {
  GITHUB_BLOB,
  NOTE_SLOT,
  formatReaderFragment,
  holdsPlace,
  isSnapshotTarget,
  noteSlot,
  parseReaderFragment,
  sectionCloser,
  snapshotLineHref,
  symbolChanges,
  type ExplanationSnapshot,
  type SnapshotCrumb,
  type SnapshotDiagram,
  type SnapshotDependency,
  type SnapshotExcerpt,
  type SnapshotFile,
  type SnapshotGap,
  type SnapshotHunk,
  type SnapshotNote,
  type SnapshotNoteLink,
  type SnapshotOutlineSymbol,
  type SnapshotScope,
  type SnapshotSection,
  type SnapshotSymbol,
} from '../lib/explanation-snapshot';
import type { DiagramLink, ExplanationDiagram } from '../lib/explanation-diagrams';
import type { D2Render } from '../lib/d2';

/**
 * An explanation snapshot, read-only (lib/explanation-snapshot.ts): the exported file's page (src/explanation-reader.tsx).
 * It is laid out as the Explanation tab lays out its document (components/ExplanationReader.tsx): the same scrolling
 * document in the same split (ExplanationSplit, its separator included), each section a prose column beside a code
 * column, and the shorter column sticking while the other scrolls (lib/explanation-column-layout.ts). File headers and
 * hunk headers pin as they do in the tab.
 * It is made of the Explanation tab's own parts — Markdown prose with its terms, the diagram stack, D2 walkthroughs,
 * mechanisms and the shared diff file header — fed from the snapshot through DiagramSourceContext instead of the
 * renderer and IPC. Diffs are Pierre's own pre-rendered hunks, sanitized, in a shadow root with Pierre's stylesheets.
 * There is no Ask, review, chat or editing, and the page loads nothing.
 */

const SITE = 'https://gnosis.to';

/** A line of a section's code: what a symbol link's fragment names (`#s=2&line=R12&path=…`). */
interface CodeLine {
  filePath: string;
  startLine: number;
  side?: 'after' | 'before';
}
/** Shows a line of a section's code, when the section has it, and gives back where the line is. */
type CodeLineShow = (line: CodeLine, instant?: boolean) => (() => HTMLElement | undefined) | undefined;
/** Follows a symbol's target: an in-page fragment, or its lines on GitHub in a new tab. */
const SymbolJumpContext = createContext<(target: string) => void>(() => {});
/** Whether the diffs show their inline explanations: the tab's "Inline explanations" checkbox, on by default. */
const NotesContext = createContext(true);
/** A linked name in the code under the pointer, for the uses it marks and its peek (`SymbolPeekLayer`). */
interface SymbolHover {
  enter: (name: HTMLElement) => void;
  leave: () => void;
}
const SymbolHoverContext = createContext<SymbolHover | undefined>(undefined);

/** The page's fragment with a link's section and line: its other keys (a shared link's `key=`) stay. */
function mergedFragment(current: string, target: string): string {
  const to = parseReaderFragment(target);
  const pairs = parseReaderFragment(current);
  // A link's passphrase (src/explanation-reader.tsx takes it out first) is never written back.
  pairs.delete('pass');
  for (const key of ['s', 'sid', 'line', 'path']) {
    const value = to.get(key);
    if (value === undefined) pairs.delete(key);
    else pairs.set(key, value);
  }
  return `#${formatReaderFragment(pairs)}`;
}

/**
 * Each in-page symbol link's href, as the page's fragment with the link's place: a modified click (a new tab) opens a
 * page that works, with the page's keys. The link's own place is kept in `data-target`.
 */
function refreshLinks() {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="#s="], a[data-target]')) {
    const target = (link.dataset.target ??= link.getAttribute('href') ?? '');
    link.setAttribute('href', mergedFragment(window.location.hash, target));
  }
}

/** `R12` / `L9` and a path, from a fragment's pairs. */
function fragmentLine(pairs: ReadonlyMap<string, string>): CodeLine | undefined {
  const match = /^([RL])(\d{1,7})$/.exec(pairs.get('line') ?? '');
  const path = pairs.get('path');
  if (!match || !path) return undefined;
  return { filePath: path, startLine: Number(match[2]), side: match[1] === 'R' ? 'after' : 'before' };
}
/** Two columns down to the width the tab keeps them (globals.css `@container explanation-reader`); a phone folds the code. */
const DESKTOP = '(min-width: 851px)';

type Theme = 'light' | 'dark';

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const change = () => setMatches(list.matches);
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, [query]);
  return matches;
}

/** Light or dark: the system's until the reader picks one. */
function useTheme(): [Theme, () => void, boolean] {
  const system = useMedia('(prefers-color-scheme: dark)') ? 'dark' : 'light';
  const [chosen, setChosen] = useState<Theme>();
  const theme = chosen ?? system;
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  return [theme, () => setChosen(theme === 'dark' ? 'light' : 'dark'), !chosen];
}

/**
 * The navigation state, for the browser checks' timeout dumps: the current section and where it came from, and each J
 * or K with the section it stepped from and the document's scroll then.
 */
const navDebug = {
  index: 0,
  source: 'scroll' as ReaderNav['source'],
  keys: [] as { key: string; from: number; source: string; at: number; scrollTop: number }[],
};
function noteNav(nav: ReaderNav) {
  navDebug.index = nav.index;
  navDebug.source = nav.source;
  (window as unknown as { __readerNav?: typeof navDebug }).__readerNav = navDebug;
}
/** `at`: the section the key stepped from (`navCurrent`); `from`: the last reading kept. */
function noteKey(key: string, nav: ReaderNav, at: number, scrollTop: number) {
  navDebug.keys = [...navDebug.keys.slice(-9), { key, from: nav.index, source: nav.source, at, scrollTop: Math.round(scrollTop) }];
  noteNav(nav);
}

/**
 * The section in the URL fragment (`#s=3`); 0 is the overview. With the section's stable id (`&sid=…`, lib/section-ids.ts)
 * the link finds its section in a later export too, where it may have another number; a section that was rewritten
 * or removed lands on the number it named, marked `moved`.
 */
const fragmentSection = (sections: readonly { stableId?: string }[]): { index: number; moved?: boolean } | undefined => {
  const pairs = parseReaderFragment(window.location.hash);
  const value = Number(pairs.get('s'));
  const number = Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const sid = pairs.get('sid');
  if (!sid || number === 0) return number === undefined ? undefined : { index: number };
  const landing = landOnSection(
    sections.map((section, at) => ({ stableId: section.stableId ?? legacySectionId(at + 1), slideNumber: at + 1 })),
    { id: sid, number }
  );
  return landing && { index: landing.section, ...(landing.moved ? { moved: true } : {}) };
};

/** A fragment with the section's stable id beside its number, so the link survives a later export's renumbering. */
function withSectionId(fragment: string, sections: readonly { stableId?: string }[]): string {
  const pairs = parseReaderFragment(fragment);
  const id = sections[Number(pairs.get('s')) - 1]?.stableId;
  if (id) pairs.set('sid', id);
  else pairs.delete('sid');
  return `#${formatReaderFragment(pairs)}`;
}

/** The snapshot's drawings for the diagram components, by source and theme. */
function snapshotSources(snapshot: ExplanationSnapshot): DiagramSources {
  const mermaid = new Map<string, string>();
  const d2 = new Map<string, D2Render>();
  const sanitize = snapshotSanitizer();
  const diagrams = [...(snapshot.overview?.diagrams ?? []), ...snapshot.sections.flatMap((section) => section.diagrams)];
  for (const diagram of diagrams) {
    if (!diagram.mermaid) continue;
    const { source, svg } = diagram.mermaid;
    mermaid.set(`light\u0000${source}`, svg.light);
    mermaid.set(`dark\u0000${source}`, svg.dark);
    // The same drawing turned top to bottom for a narrow column, under the source the stack asks for.
    const turned = svg.topToBottom && topToBottomSource(source);
    if (svg.topToBottom && turned) {
      mermaid.set(`light\u0000${turned}`, svg.topToBottom.light);
      mermaid.set(`dark\u0000${turned}`, svg.topToBottom.dark);
    }
    // A dependency graph draws its picture again from its view (components/DependencyChange.tsx): the same drawing
    // under that source, and each combination of folds the export drew under its own.
    if (diagram.dependency) {
      const drawings = [{ open: [] as string[], svg }, ...(diagram.dependency.variants ?? [])];
      for (const drawing of drawings) {
        const drawn = dependencyMermaid(diagram.dependency, new Set(drawing.open)).source;
        mermaid.set(`light\u0000${drawn}`, drawing.svg.light);
        mermaid.set(`dark\u0000${drawn}`, drawing.svg.dark);
        const across = drawing.svg.topToBottom && topToBottomSource(drawn);
        if (drawing.svg.topToBottom && across) {
          mermaid.set(`light\u0000${across}`, drawing.svg.topToBottom.light);
          mermaid.set(`dark\u0000${across}`, drawing.svg.topToBottom.dark);
        }
      }
    }
  }
  for (const section of snapshot.sections)
    if (section.d2) {
      d2.set(`light\u0000${section.d2.spec.source}`, { frames: section.d2.frames.light, milliseconds: 0 });
      d2.set(`dark\u0000${section.d2.spec.source}`, { frames: section.d2.frames.dark, milliseconds: 0 });
    }
  const missing = () => Promise.reject(new Error('This diagram is not in the file.'));
  return {
    mermaid: (source, dark) => {
      const svg = mermaid.get(`${dark ? 'dark' : 'light'}\u0000${source}`);
      return svg ? Promise.resolve(sanitize.svg(svg)) : missing();
    },
    d2: (source, dark) => {
      const render = d2.get(`${dark ? 'dark' : 'light'}\u0000${source}`);
      return render
        ? Promise.resolve({ ...render, frames: render.frames.map((frame) => ({ ...frame, svg: sanitize.svg(frame.svg) })) })
        : missing();
    },
  };
}

const asDiagrams = (diagrams: readonly SnapshotDiagram[]): ExplanationDiagram[] =>
  diagrams.map((diagram) => ({
    id: diagram.id,
    kind: diagram.kind,
    title: diagram.title,
    question: diagram.question,
    takeaway: diagram.takeaway,
    status: 'ready',
    ...(diagram.mermaid ? { mermaid: diagram.mermaid.source } : {}),
    ...(diagram.illustration ? { svgIllustration: diagram.illustration } : {}),
    ...(diagram.links ? { links: diagram.links } : {}),
    ...(diagram.computed ? { computed: true as const } : {}),
    ...(diagram.dependency ? { dependency: exportedDependency(diagram.dependency) } : {}),
  }));

/** A dependency graph view as the card reads it: its folds open only when the export drew every combination. */
function exportedDependency({ variants, ...view }: SnapshotDependency): DependencyDiagramData {
  return exportFoldable(view, variants) ? view : { ...view, foldable: false };
}

const shortSha = (sha?: string) => sha?.slice(0, 7);
/**
 * An outline row's note, as the tab's says it (components/ExplanationReader.tsx): Viewed, how many of its files are,
 * its files, where its code is, or no code.
 */
function outlineMeta(section: SnapshotSection, state: SnapshotSectionViewed, viewedFiles: number): ReactNode {
  if (state === 'all')
    return (
      <>
        <Check size={14} aria-hidden="true" /> Viewed
      </>
    );
  const files = new Set(section.files.map((file) => file.path)).size;
  if (files && viewedFiles > 0) return `${viewedFiles} of ${files} viewed`;
  return files
    ? `${files} ${files === 1 ? 'file' : 'files'}`
    : section.shownIn?.length
      ? `Code in ${section.shownIn.length === 1 ? 'section' : 'sections'} ${section.shownIn.join(', ')}`
      : 'No code';
}
/** A plain page outline, for a file the snapshot has no icon for. */
const PLAIN_FILE: FileIcon = {
  name: 'file',
  light: '',
  dark: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#9aa4b2" stroke-width="1.2"><path d="M4 1.5h5.5L13 5v9.5H4z"/><path d="M9.5 1.5V5H13"/></svg>')}`,
};

/**
 * The reader's Viewed marks (lib/explanation-snapshot-viewed.ts): files by path, as the tab marks them, and sections
 * without files by their own. Kept in the page's storage under opaque ids, or in memory where there is none.
 */
function useSnapshotViewed(snapshot: ExplanationSnapshot): { ids: ViewedIds; marks: ReadonlySet<string>; set: (next: Set<string>) => void; ready: boolean } {
  // The ids take WebCrypto, which answers later: until then nothing reads as viewed, and nothing is stored or read.
  const [state, setState] = useState<{ snapshot: ExplanationSnapshot; ids: ViewedIds; store: ViewedStore; marks: ReadonlySet<string> }>();
  useEffect(() => {
    let live = true;
    void viewedIds(snapshot).then((ids) => {
      if (!live) return;
      const store = openViewedStore(ids, () => window.localStorage);
      setState({ snapshot, ids, store, marks: store.load() });
    });
    return () => {
      live = false;
    };
  }, [snapshot]);
  const current = state?.snapshot === snapshot ? state : undefined;
  const store = current?.store;
  // The marks shown, for the handlers below: storage is written in them, never while rendering.
  const shown = useRef<ReadonlySet<string>>(NO_MARKS);
  shown.current = current?.marks ?? NO_MARKS;
  useLayoutEffect(() => {
    if (store) document.documentElement.dataset.viewedStorage = store.kind;
  }, [store, current?.marks]);
  // Another tab of the same snapshot changed its marks: this one follows (ViewedStore.external).
  useEffect(() => {
    if (!store) return;
    const changed = (event: StorageEvent) => {
      if (store.kind !== 'local' || (event.key !== store.key && event.key !== null)) return;
      const marks = store.external(event.newValue, shown.current);
      setState((previous) => (previous?.store === store ? { ...previous, marks } : previous));
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [store]);
  const set = useCallback(
    (next: Set<string>) => {
      if (!store) return;
      const marks = store.save(next);
      setState((previous) => (previous?.store === store ? { ...previous, marks } : previous));
    },
    [store]
  );
  return { ids: current?.ids ?? NO_IDS, marks: current?.marks ?? NO_MARKS, set, ready: !!current };
}

/** Before the ids are ready: no section or file has an id, so nothing reads as viewed. */
const NO_IDS: ViewedIds = { key: '', sections: [], files: new Map(), persistent: false };
const NO_MARKS: ReadonlySet<string> = new Set();

/** After a section or file folds: when its top has gone above the view, it comes back to the view's top. */
function bringBack(element: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (!element?.isConnected) return;
    const scroller = element.closest<HTMLElement>('.snapshot-document');
    const top = scroller && scroller.scrollHeight > scroller.clientHeight ? scroller.getBoundingClientRect().top : 0;
    if (element.getBoundingClientRect().top < top) element.scrollIntoView({ block: 'start' });
  });
}

/** A file block's place, for its fold: `section:block`. */
const blockKey = (section: number, block: number) => `${section}:${block}`;

export function ExplanationSnapshotView({ snapshot, shared = false }: { snapshot: ExplanationSnapshot; shared?: boolean }) {
  const [theme, toggleTheme, followsSystem] = useTheme();
  const desktop = useMedia(DESKTOP);
  // Pin only when the two-column document still has its full minimum width.
  const wide = useMedia('(min-width: 1120px)');
  const [pinned, setPinned] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const topicsButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (wide) setDrawer(false);
  }, [wide]);
  const sources = useMemo(() => snapshotSources(snapshot), [snapshot]);
  // The snapshot's own file icons; a file without one shows the plain file icon.
  const icons = useMemo(() => {
    const byPath = new Map<string, FileIcon>();
    for (const file of snapshot.sections.flatMap((section) => section.files))
      if (file.icon) byPath.set(file.path, { name: file.icon.name, light: file.icon.dark, dark: file.icon.dark });
    return (path: string) => byPath.get(path) ?? PLAIN_FILE;
  }, [snapshot]);
  const { meta, sections } = snapshot;
  const first = snapshot.overview ? 0 : 1;
  const last = sections.length;
  const main = useRef<HTMLElement>(null);
  // Viewed (lib/explanation-snapshot-viewed.ts): a viewed section shows its heading only, and a viewed file its header,
  // until the reader opens it, goes to it, or Show all opens every one.
  const viewed = useSnapshotViewed(snapshot);
  const sectionPaths = useMemo(() => sections.map((section) => section.files.map((file) => file.path)), [sections]);
  const sectionStates = useMemo(
    () => sectionPaths.map((paths, i) => snapshotSectionViewed(viewed.ids, viewed.marks, i + 1, paths)),
    [sectionPaths, viewed.ids, viewed.marks]
  );
  const pathViewed = useCallback((path: string) => viewed.marks.has(viewed.ids.files.get(path) ?? ''), [viewed.ids, viewed.marks]);
  // Sections opened while viewed; a link's section opens from the start.
  const [openSections, setOpenSections] = useState<ReadonlySet<number>>(() => {
    const landing = fragmentSection(sections);
    return new Set(landing ? [landing.index] : []);
  });
  // File blocks opened or closed by hand (`section:block`), over their Viewed fold; a link's line opens its file.
  const [fileFolds, setFileFolds] = useState<ReadonlyMap<string, boolean>>(() => {
    const landing = fragmentSection(sections);
    const line = landing && !landing.moved ? fragmentLine(parseReaderFragment(window.location.hash)) : undefined;
    const folds = new Map<string, boolean>();
    if (landing && line)
      sections[landing.index - 1]?.files.forEach((file, block) => file.path === line.filePath && folds.set(blockKey(landing.index, block), true));
    return folds;
  });
  const sectionCollapsed = (index: number) => sectionStates[index - 1] === 'all' && !openSections.has(index);
  const fileOpen = (index: number, block: number) => fileFolds.get(blockKey(index, block)) ?? !pathViewed(sections[index - 1]?.files[block]?.path ?? '');
  /** Opens a section, and with a path, its blocks of that file: what a navigation to it shows. */
  const reveal = useCallback(
    (index: number, path?: string) => {
      setOpenSections((open) => (open.has(index) ? open : new Set([...open, index])));
      if (path === undefined) return;
      const blocks = sections[index - 1]?.files.flatMap((file, block) => (file.path === path ? [blockKey(index, block)] : [])) ?? [];
      setFileFolds((folds) => (blocks.every((key) => folds.get(key) === true) ? folds : new Map([...folds, ...blocks.map((key) => [key, true] as const)])));
    },
    [sections]
  );
  /** Marks changed: a section they leave fully viewed folds, and each changed file's blocks take their Viewed fold. */
  const changeMarks = (next: Set<string>, paths: readonly string[]) => {
    const after = sectionPaths.map((list, i) => snapshotSectionViewed(viewed.ids, next, i + 1, list));
    const folded = after.flatMap((state, i) => (state === 'all' && sectionStates[i] !== 'all' ? [i + 1] : []));
    if (folded.length) setOpenSections((open) => new Set([...open].filter((index) => !folded.includes(index))));
    if (paths.length) {
      const changed = new Set(paths);
      setFileFolds((folds) => new Map([...folds].filter(([key]) => {
        const [index, block] = key.split(':').map(Number);
        return !changed.has(sections[index - 1]?.files[block]?.path ?? '');
      })));
    }
    viewed.set(next);
  };
  const changeSection = (index: number, next: boolean) =>
    viewed.ready &&
    changeMarks(toggleSnapshotSection(viewed.ids, viewed.marks, index, sectionPaths[index - 1] ?? [], next), sectionPaths[index - 1] ?? []);
  const changeFile = (path: string, next: boolean) => {
    const id = viewed.ids.files.get(path);
    if (!id || !viewed.ready) return;
    const marks = new Set(viewed.marks);
    if (next) marks.add(id);
    else marks.delete(id);
    changeMarks(marks, [path]);
  };
  const foldFile = (index: number, block: number, open: boolean) => setFileFolds((folds) => new Map([...folds, [blockKey(index, block), open]]));
  const foldSection = (index: number, open: boolean) =>
    setOpenSections((sections) => (open ? new Set([...sections, index]) : new Set([...sections].filter((other) => other !== index))));
  // The progress line and Collapse viewed / Show all, as the tab's toolbar counts files.
  const allPaths = useMemo(() => [...new Set(sectionPaths.flat())], [sectionPaths]);
  const viewedFiles = allPaths.filter(pathViewed).length;
  const viewedSections = sectionStates.filter((state) => state === 'all').length;
  const anyFolded =
    sectionStates.some((state, i) => state === 'all' && !openSections.has(i + 1)) ||
    sections.some((section, i) => !sectionCollapsed(i + 1) && section.files.some((file, block) => pathViewed(file.path) && !fileOpen(i + 1, block)));
  const anyViewed = viewedSections > 0 || viewedFiles > 0;
  const showAll = () => {
    setOpenSections(new Set(sectionStates.flatMap((state, i) => (state === 'all' ? [i + 1] : []))));
    setFileFolds(new Map(sections.flatMap((section, i) => section.files.flatMap((file, block) => (pathViewed(file.path) ? [[blockKey(i + 1, block), true] as const] : [])))));
  };
  const collapseViewed = () => {
    setOpenSections(new Set());
    // Only viewed files fold again: an unviewed one the reader closed by hand stays as they left it.
    setFileFolds((folds) => new Map([...folds].filter(([key]) => {
      const [index, block] = key.split(':').map(Number);
      return !pathViewed(sections[index - 1]?.files[block]?.path ?? '');
    })));
  };
  // The section the reader is at, as the tab keeps it (lib/reader-navigation.ts): navigations set it and step from it;
  // only the reader's own scrolling hands it back to the page's position.
  const [current, setCurrent] = useState(first);
  // A link to a section this export no longer has (rewritten or removed): it shows the nearest, and says so.
  const [movedNotice, setMovedNotice] = useState(false);
  const nav = useRef<ReaderNav>(navStart(first));
  const setNav = useCallback((next: ReaderNav) => {
    nav.current = next;
    setCurrent(next.index);
    document.documentElement.dataset.readerSection = String(next.index);
    noteNav(next);
  }, []);
  const sectionElement = (index: number) => main.current?.querySelector<HTMLElement>(`[data-snapshot-section="${index}"]`);
  const go = useCallback(
    (
      requested: number,
      { focus = true, updateUrl = true, instant = false }: { focus?: boolean; updateUrl?: boolean; instant?: boolean } = {}
    ) => {
      const index = Math.max(first, Math.min(last, requested));
      const target = sectionElement(index);
      if (!target) return;
      // A viewed section opens when the reader goes to it.
      if (index > 0) reveal(index);
      setNav(navJump(index));
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'start', behavior: reduced || instant ? 'auto' : 'smooth' });
      if (focus) target.querySelector<HTMLElement>('h1, h2')?.focus({ preventScroll: true });
      if (updateUrl) {
        const pairs = parseReaderFragment(window.location.hash);
        pairs.set('s', String(index));
        pairs.delete('pass');
        pairs.delete('line');
        pairs.delete('path');
        history.replaceState(null, '', withSectionId(`#${formatReaderFragment(pairs)}`, sections));
        refreshLinks();
      }
    },
    [first, last, setNav, sections, reveal]
  );
  // The section the page is at: the last whose top has passed the header; at the page's end, the last whose top shows
  // (lib/reader-navigation.ts `readingPosition`).
  const reading = useCallback(() => {
    const page = main.current;
    if (!page) return first;
    const items = [...page.querySelectorAll<HTMLElement>('[data-snapshot-section]')];
    // 80px into the document, as the tab reads its section (components/ExplanationReader.tsx `trackReading`).
    // A phone scrolls the page, and the document's top passes above the window's.
    const box = page.getBoundingClientRect();
    const line = Math.max(0, box.top) + 80;
    const scroller = page.scrollHeight > page.clientHeight ? page : (document.scrollingElement ?? page);
    const end = atScrollEnd(scroller) ? (scroller === page ? box.top + page.clientHeight : document.documentElement.clientHeight) : undefined;
    const position = readingPosition(items.length, (index) => items[index].getBoundingClientRect().top, line, end);
    return position < 0 ? first : Number(items[position].dataset.snapshotSection);
  }, [first]);
  // Each section's way to show a line of its code (its fold opened on a phone), for symbol links.
  const codeLines = useRef(new Map<number, CodeLineShow>());
  /** Shows a line of a section's code; with it, where the line is, for a hold to keep it in view. */
  const showLine = useCallback((index: number, line: CodeLine, instant = false) => {
    const locate = codeLines.current.get(index)?.(line, instant);
    if (!locate) return undefined;
    // The line's section and file open, viewed or not.
    reveal(index, line.filePath);
    // A link to a line is a navigation to its section, as J and K are.
    setNav(navJump(index));
    return locate;
  }, [setNav, reveal]);
  // A symbol link: its line in this page when the page shows it (else its section), or its lines on GitHub.
  const jump = useCallback(
    (target: string) => {
      if (!target.startsWith('#')) {
        window.open(target, '_blank', 'noopener,noreferrer');
        return;
      }
      const index = Number(parseReaderFragment(target).get('s'));
      if (!Number.isSafeInteger(index)) return;
      // The page's other keys stay (a shared link's `key=`); the jump is a step Back returns from, to the section the
      // reader was at.
      const next = withSectionId(mergedFragment(window.location.hash, target), sections);
      if (next === window.location.hash) history.replaceState(null, '', next);
      else {
        // The section the reader is at (lib/reader-navigation.ts), for Back to return to.
        history.replaceState(null, '', withSectionId(mergedFragment(window.location.hash, `#s=${nav.current.index}`), sections));
        history.pushState(null, '', next);
      }
      refreshLinks();
      const line = fragmentLine(parseReaderFragment(next));
      if (!line || !showLine(index, line)) go(index, { updateUrl: false });
    },
    [go, showLine, sections]
  );
  // Links in the prose to a line of this page go through the same jump: a second click on the same link still goes.
  useEffect(() => {
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-target], a[href^="#s="]') : null;
      // A modified click is the browser's: a new tab or window of the page.
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      jump(link.dataset.target ?? link.getAttribute('href') ?? '');
    };
    document.addEventListener('click', click);
    return () => document.removeEventListener('click', click);
  }, [jump]);
  // ⌘ or Ctrl held underlines every name in the code that goes somewhere, as in the tab (lib/symbol-reveal.ts).
  useEffect(() => {
    const reveal = (on: boolean) => {
      for (const host of document.querySelectorAll('[data-snapshot-hunk]')) host.toggleAttribute('data-symbol-reveal', on);
    };
    const key = (event: KeyboardEvent) => reveal(event.metaKey || event.ctrlKey);
    const off = () => reveal(false);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('blur', off);
    };
  }, []);
  // Open at the fragment's section, and follow it when the fragment changes.
  useEffect(() => {
    let follow: (() => void) | undefined;
    const open = () => {
      refreshLinks();
      const landing = fragmentSection(sections);
      setMovedNotice(!!landing?.moved);
      if (landing === undefined) return;
      const index = landing.index;
      // A symbol's line: its section's code shows it, marked, instead of the section's top. Not when the link's section
      // is gone: its line belonged to that section, so the nearest one opens at its top.
      const line = landing.moved ? undefined : fragmentLine(parseReaderFragment(window.location.hash));
      const locate = line && showLine(index, line, true);
      if (!locate) go(index, { focus: false, updateUrl: false, instant: true });
      // Diagrams and code above the section, or the line, take their height as they mount: keep the place in view
      // until the page stops growing, the reader scrolls, or anything else moves the page from where this put it.
      follow?.();
      const page = main.current;
      if (!page) return;
      const scroller = page.scrollHeight > page.clientHeight ? page : (document.scrollingElement ?? page);
      let held: number | undefined;
      const place = () => {
        if (locate) locate()?.scrollIntoView({ block: 'center' });
        else sectionElement(index)?.scrollIntoView({ block: 'start' });
        held = scroller.scrollTop;
      };
      const observer = new ResizeObserver(() => (held === undefined || holdsPlace(held, scroller.scrollTop) ? place() : stop()));
      // Scrolled elsewhere (a link, a script, the reader): the hold is over.
      const moved = (event: Event) => {
        if ((event.target === page || event.target === document) && held !== undefined && !holdsPlace(held, scroller.scrollTop)) stop();
      };
      document.addEventListener('scroll', moved, { capture: true, passive: true });
      const stop = () => {
        document.removeEventListener('scroll', moved, { capture: true });
        observer.disconnect();
        window.removeEventListener('wheel', stop);
        window.removeEventListener('keydown', stop);
        window.removeEventListener('pointerdown', stop);
        window.removeEventListener('touchstart', stop);
        clearTimeout(timer);
      };
      const timer = setTimeout(stop, 3000);
      // The document scrolls in a box of its own size: what grows is its content.
      for (const child of page.children) observer.observe(child);
      for (const event of ['wheel', 'keydown', 'pointerdown', 'touchstart']) window.addEventListener(event, stop, { passive: true });
      follow = stop;
    };
    open();
    refreshLinks();
    // Keys scroll the document from the start, as they would scroll a page: it takes focus when nothing else has it.
    if (document.activeElement === document.body || !document.activeElement) main.current?.focus({ preventScroll: true });
    document.documentElement.dataset.snapshotReady = '';
    // A new fragment, typed or from Back and Forward between symbol jumps (pushState), comes as popstate.
    window.addEventListener('popstate', open);
    return () => {
      follow?.();
      window.removeEventListener('popstate', open);
    };
  }, [go]);
  // J and K: next and previous section.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      // A checkbox (Section viewed, a file's Viewed) keeps focus after a tick: J and K still step from it.
      if (target?.closest('input:not([type=checkbox]), textarea, select, [contenteditable=""], [contenteditable=true], [role=dialog]')) return;
      const key = event.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      event.preventDefault();
      document.documentElement.dataset.readerKey = key;
      const at = navCurrent(nav.current, reading);
      noteKey(key, nav.current, at, main.current?.scrollTop ?? 0);
      go(navStep(nav.current, key === 'j' ? 1 : -1, first, last, () => at).index);
    };
    // The section picker keeps focus after a choice, and its typeahead would take J and K for a search: on the picker,
    // they step between sections first, as they do anywhere else in the page.
    const picker = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!(event.target instanceof Element) || !event.target.closest('.snapshot-section-picker')) return;
      if (event.key.toLowerCase() !== 'j' && event.key.toLowerCase() !== 'k') return;
      event.stopPropagation();
      key(event);
    };
    window.addEventListener('keydown', key);
    window.addEventListener('keydown', picker, true);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keydown', picker, true);
    };
  }, [go, first, last, reading]);
  useEffect(() => {
    let frame = 0;
    const page = () => main.current;
    // The page's position, once the reader has scrolled on their own: every scroll of the document (or of the page, on
    // a phone), read once a frame. A diagram or a wide line scrolling inside it is not the reader moving on.
    const scroll = (event: Event) => {
      if (event.target !== page() && event.target !== document) return;
      if (nav.current.source === 'jump') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setNav(navScrolled(nav.current, reading())));
    };
    // The reader's own scrolling hands the section back to the page's position (lib/reader-navigation.ts).
    const own = () => setNav(navHandBack(reading()));
    const key = (event: KeyboardEvent) => {
      if (isReaderKey(event)) own();
    };
    // Dragging: the scrollbar (a press on the scroller itself), or the page with a pointer held down.
    let pressed: { x: number; y: number } | undefined;
    const down = (event: PointerEvent) => {
      if (event.target === page() || event.target === document.documentElement) own();
      else pressed = { x: event.clientX, y: event.clientY };
    };
    const move = (event: PointerEvent) => {
      if (pressed && event.buttons && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 8) {
        pressed = undefined;
        own();
      }
    };
    const up = () => {
      pressed = undefined;
    };
    // The document scrolls, not the window: scroll events do not bubble, so they are caught on their way down.
    document.addEventListener('scroll', scroll, { capture: true, passive: true });
    window.addEventListener('wheel', own, { passive: true });
    window.addEventListener('touchstart', own, { passive: true });
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', down, { passive: true });
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerup', up, { passive: true });
    return () => {
      document.removeEventListener('scroll', scroll, { capture: true });
      window.removeEventListener('wheel', own);
      window.removeEventListener('touchstart', own);
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      cancelAnimationFrame(frame);
    };
  }, [reading, setNav]);
  // One copy of the overview's diagrams: a dependency graph's view (exportedDependency) keeps its identity across renders.
  const overviewPlaces = useMemo(() => [{ placeId: 'overview', diagrams: asDiagrams(snapshot.overview?.diagrams ?? []) }], [snapshot.overview]);
  const termSource = useMemo<TermSource>(() => {
    const byId = new Map(sections.map((section, index) => [section.id, { index: index + 1, title: section.title }]));
    return { terms: snapshot.terms ?? {}, section: (id) => byId.get(id), openSection: (index) => go(index) };
  }, [snapshot.terms, sections, go]);
  // The tab's choices: the overview, when there is one, then each section by its title.
  const sectionOptions = useMemo(
    () => [
      ...(snapshot.overview ? [{ value: '0', label: snapshot.brief ? 'Brief' : 'Change overview' }] : []),
      ...sections.map((section, i) => ({ value: String(i + 1), label: section.title })),
    ],
    [snapshot.overview, snapshot.brief, sections]
  );
  // The tab's "Inline explanations" checkbox, when any diff has one: on, as the tab's is by default.
  const hasNotes = useMemo(() => sections.some((section) => section.files.some((file) => file.hunks.some((hunk) => hunk.notes?.length))), [sections]);
  const [showNotes, setShowNotes] = useState(true);
  const palette = snapshot.codeTheme?.palette ? codePaletteCSS(snapshot.codeTheme.name, snapshot.codeTheme.palette) : '';
  const discuss = meta.prs[0]?.url;
  const generated = meta.generatedAt ?? meta.exportedAt;
  const outlineId = useId();
  // One observer and one frame of writes for every sticky column, as the tab's (lib/explanation-column-layout.ts).
  const [layout] = useState(() => createColumnLayout());
  const documentRef = useCallback(
    (element: HTMLElement | null) => {
      main.current = element;
      layout.viewport(element);
    },
    [layout]
  );
  // Only a link to one of its symbol targets, as the validator keeps them, may say a kind.
  const symbolTarget = useCallback(
    (href: string) => isSnapshotTarget(href, { sections: snapshot.sections.length, repos: [...new Set([meta.repo, ...meta.prs.map((pr) => pr.repo)])] }),
    [snapshot.sections.length, meta.repo, meta.prs]
  );
  const sectionTitles = useMemo(() => sections.map((section) => section.title), [sections]);
  // Section 0's diagrams and route, the same under the overview's summary and beside the Brief.
  const overviewDiagrams = snapshot.overview && snapshot.overview.diagrams.length > 0 && (
    <div className="explanation-overview-diagrams">
      {desktop ? (
        <DiagramStack places={overviewPlaces} variant="overview" />
      ) : (
        <details className="snapshot-fold">
          <summary>
            Show {snapshot.overview.diagrams.length} {snapshot.overview.diagrams.length === 1 ? 'diagram' : 'diagrams'}
          </summary>
          <div className="snapshot-aside">
            <DiagramStack places={overviewPlaces} variant="overview" foldable={false} />
          </div>
        </details>
      )}
    </div>
  );
  // The count line under the section list, as the tab's (components/LookCloselyLine.tsx): from the hunks' tags.
  const lookClosely = useMemo(() => snapshotLookClosely(sections), [sections]);
  const jumpToTag = (target: { section: number; at: string; run: number }) => {
    go(target.section, { focus: false });
    const path = sections[target.section - 1]?.files[target.run]?.path;
    reveal(target.section, path);
    // A viewed section or file opens first: its hunk shows once it has.
    const scroll = () => {
      const file = sectionElement(target.section)?.querySelectorAll<HTMLElement>('[data-snapshot-file]')[target.run];
      const chip = (file ?? sectionElement(target.section))?.querySelector<HTMLElement>(`[data-hunk-tag-at="${CSS.escape(target.at)}"]`);
      chip?.closest<HTMLElement>('.diff-gap')?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
    if (sectionCollapsed(target.section) || (path !== undefined && !fileOpen(target.section, target.run))) requestAnimationFrame(scroll);
    else scroll();
  };
  const outlineNav = (
    <nav className="explanation-outline snapshot-outline" aria-labelledby={`${outlineId}-outline`}>
      <h3 id={`${outlineId}-outline`}>In this explanation</h3>
      <ol>
        {sections.map((section, index) => (
          <li key={section.id}>
            <a
              href={`#s=${index + 1}`}
              onClick={(event) => {
                event.preventDefault();
                go(index + 1);
              }}
              data-viewed={sectionStates[index] === 'all' || undefined}
            >
              <span className="explanation-outline-index">{index + 1}</span>
              <span className="explanation-outline-title">{section.title}</span>
              <span className="explanation-outline-meta">{outlineMeta(section, sectionStates[index], [...new Set(sectionPaths[index])].filter(pathViewed).length)}</span>
            </a>
          </li>
        ))}
      </ol>
      <LookCloselyLine counts={lookClosely} onJump={jumpToTag} />
    </nav>
  );
  const progress = sections.length > 0 && (
    <div className="snapshot-progress">
      <span
        className="explanation-file-progress snapshot-viewed-progress"
        data-viewed-progress=""
        data-sections-viewed={viewedSections}
        data-sections={sections.length}
        data-files-viewed={viewedFiles}
        data-files={allPaths.length}
      >
        {viewedSections} of {sections.length} sections viewed
        {allPaths.length > 0 && (
          <>
            {wide && pinned
              ? <progress value={viewedSections} max={sections.length} aria-label="Sections viewed" />
              : <span aria-hidden="true"> · </span>}
            {viewedFiles}/{allPaths.length} files viewed
          </>
        )}
      </span>
      {anyViewed && (
        <Button
          variant="link"
          size="xs"
          className="explanation-only-changes-all snapshot-viewed-fold"
          data-viewed-fold-all={anyFolded ? 'show' : 'collapse'}
          onClick={anyFolded ? showAll : collapseViewed}
        >
          {anyFolded ? 'Show all' : 'Collapse viewed'}
        </Button>
      )}
    </div>
  );
  const topicsToggle = sections.length > 0 && (
    <button
      type="button"
      className="snapshot-topics-toggle"
      ref={topicsButton}
      aria-expanded={wide ? pinned : drawer}
      aria-label="Topics"
      onClick={() => wide ? setPinned(!pinned) : setDrawer(true)}
    >
      <PanelLeft size={15} /> <span>Topics</span>
    </button>
  );
  // Keep the active topic visible on long explanations, including jumps via J/K or a deep link.
  const topicList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = topicList.current;
    const active = list?.querySelector<HTMLElement>('[aria-current]');
    if (!list || !active) return;
    const bounds = list.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [current, wide, pinned, drawer]);
  const topics = sections.length > 0 && (
    <nav className="snapshot-topics" aria-label="Topics">
      <div className="snapshot-topics-title">
        Topics
        <button type="button" className="snapshot-icon-button" aria-label="Close topics" onClick={() => {
          if (wide) {
            setPinned(false);
            topicsButton.current?.focus();
          } else setDrawer(false);
        }}><X size={15} /></button>
      </div>
      <div className="snapshot-topic-list" ref={topicList}>
        {sectionOptions.map(({ value, label }) => {
          const index = Number(value);
          const paths = sectionPaths[index - 1];
          const complete = sectionStates[index - 1] === 'all';
          return (
            <button type="button" key={value} aria-current={current === index ? 'location' : undefined}
              onClick={() => {
                setDrawer(false);
                go(index);
              }}>
              <span>{index === 0 ? <BookOpen size={15} /> : complete ? <Check size={15} aria-label="Viewed" /> : value.padStart(2, '0')}</span>
              <span>{label}
                {paths?.length > 0 && <code title={paths[0]}>{paths[0].split('/').pop()}</code>}
              </span>
            </button>
          );
        })}
      </div>
      {wide && progress}
    </nav>
  );
  return (
    // Its symbol links carry their kind in their titles (lib/explanation-snapshot-symbols.ts): their code shows its glyph.
    <SymbolKindTitles.Provider value={symbolTarget}>
    <DiagramSourceContext.Provider value={sources}>
      <SymbolJumpContext.Provider value={jump}>
      <NotesContext.Provider value={showNotes}>
      <SymbolPeekLayer snapshot={snapshot} styles={snapshot.codeTheme?.styles}>
      <FileIconContext.Provider value={icons}>
      <TermContext.Provider value={termSource}>
        {palette && <style>{palette}</style>}
        <div className="snapshot-reader explanation-reader" data-theme={theme} data-code={meta.code}>
          <header className="snapshot-header">
            <span className="snapshot-brand">Gnosis</span>
            {desktop && topicsToggle}
            <div className="snapshot-repo">
              {meta.scope === 'stack' ? <Layers size={15} /> : <GitPullRequest size={15} />}
              <span title={meta.repo}>{meta.repo}</span>
              {meta.scope === 'stack' ? `Stack of ${meta.prs.length} PRs` : meta.prs[0] && `#${meta.prs[0].number}`}
              {desktop && current > 0 && snapshot.overview && !snapshot.brief && <span title={meta.title}> · {meta.title}</span>}
            </div>
            <div className="snapshot-header-actions">
              <span className="snapshot-origin">{shared ? 'Shared explanation' : 'HTML export'}</span>
              {hasNotes && (
                // The tab's checkbox (src/pages/ReviewPage.tsx): every diff's symbol and line notes, shown or not.
                <label className="inline-explanations-toggle snapshot-notes-toggle">
                  <input type="checkbox" checked={showNotes} onChange={(event) => setShowNotes(event.target.checked)} data-notes-toggle="" />
                  Inline explanations
                </label>
              )}
              {discuss && (
                <a className="snapshot-discuss" aria-label="Discuss on the PR" href={discuss} target="_blank" rel="noopener noreferrer">
                  <span>Discuss on the PR</span> <ExternalLink size={14} />
                </a>
              )}
              <button
                type="button"
                className="snapshot-icon-button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
                title={`${theme === 'dark' ? 'Light' : 'Dark'} theme${followsSystem ? ' (now following the system)' : ''}`}
                data-theme-toggle=""
              >
                {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
              </button>
            </div>
          </header>
          <div className="snapshot-workspace">
            {wide && pinned && topics}
            <Dialog open={!wide && drawer} onOpenChange={setDrawer}>
              <DialogContent className="snapshot-drawer translate-x-0" aria-describedby={undefined} showCloseButton={false}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  topicsButton.current?.focus({ preventScroll: true });
                }}>
                <DialogTitle className="sr-only">Explanation topics</DialogTitle>
                {topics}
              </DialogContent>
            </Dialog>
            <div className="snapshot-page">
              <div className="snapshot-toolbar">
                <div className="snapshot-header-text">
                  {(!snapshot.overview || snapshot.brief) && <h1 className="snapshot-title">{meta.title}</h1>}
                  <div className="snapshot-eyebrow">
                    {meta.author && <span>@{meta.author}</span>}
                    {meta.headSha && <code title={meta.headSha}>{shortSha(meta.headSha)}</code>}
                    <time dateTime={generated}>{new Date(generated).toLocaleDateString(undefined, { dateStyle: 'medium' })}</time>
                    {meta.code === 'none' ? 'Code omitted' : `${allPaths.length} ${allPaths.length === 1 ? 'file' : 'files'}`}
                  </div>
                </div>
                {(!wide || !pinned) && progress}
                <nav className="snapshot-keys" aria-label="Sections">
                  {!desktop && topicsToggle}
                  <button type="button" className="snapshot-icon-button" onClick={() => go(current - 1)} disabled={current <= first} aria-label="Previous section" title="Previous section (K)">
                    <ArrowUp size={16} aria-hidden="true" />
                  </button>
                  {/* The tab's section dropdown (components/ExplanationReader.tsx): a choice is a navigation, as J and K are. */}
                  <SearchableSelectBase
                    label="Explanation section"
                    className="snapshot-section-picker"
                    value={String(current)}
                    onValueChange={(value) => go(Number(value))}
                    options={sectionOptions}
                  />
                  <button type="button" className="snapshot-icon-button" onClick={() => go(current + 1)} disabled={current >= last} aria-label="Next section" title="Next section (J)">
                    <ArrowDown size={16} aria-hidden="true" />
                  </button>
                </nav>
              </div>
              <ExplanationSplit>
                <main ref={documentRef} className="explanation-document snapshot-document" data-diff-scroller="" aria-label="Explanation" tabIndex={0}>
                  {movedNotice && (
                    <p className="snapshot-moved-notice" role="status">
                      {MOVED_SECTION_NOTICE}
                    </p>
                  )}
                  {snapshot.overview && snapshot.brief && (
                    // The tab's Brief (components/ExplanationBrief.tsx): section 0 in place of the overview's summary.
                    <section
                      className="explanation-introduction snapshot-overview"
                      data-snapshot-section="0"
                      data-has-outline=""
                      data-brief=""
                      aria-labelledby={`${outlineId}-overview`}
                    >
                      <ExplanationBriefTop
                        brief={snapshot.brief}
                        headingId={`${outlineId}-overview`}
                        sectionTitles={sectionTitles}
                        text={(value) => termMarkdown(value, snapshot.terms)}
                        onReadSection={(section) => go(section)}
                        sectionHref={(section) => `#s=${section}`}
                        cantTell={snapshot.cantTell}
                        outline={outlineNav}
                        diagrams={overviewDiagrams}
                        end={
                          (snapshot.openPoints?.length || snapshot.verification) && (
                            <>
                              <ExplanationOpenPoints points={snapshot.openPoints} capped />
                              {snapshot.verification && <p className="explanation-verification">{snapshot.verification}</p>}
                            </>
                          )
                        }
                      />
                    </section>
                  )}
                  {snapshot.overview && !snapshot.brief && (
                    // The tab's overview (components/ExplanationReader.tsx): the summary in the prose column, the route
                    // through the explanation in the code column, and the overview's diagrams under both.
                    <section
                      className="explanation-introduction snapshot-overview"
                      data-snapshot-section="0"
                      data-has-outline={sections.length > 1 || undefined}
                      aria-labelledby={`${outlineId}-overview`}
                    >
                      <div className="explanation-introduction-text snapshot-prose">
                        <h1 className="snapshot-headline" id={`${outlineId}-overview`} tabIndex={-1}>{meta.title}</h1>
                        <Markdown className="reading-prose">{termMarkdown(snapshot.overview.summary, snapshot.terms)}</Markdown>
                        <ExplanationCantTell items={snapshot.cantTell?.map((item) => termMarkdown(item, snapshot.terms))} variant="overview" />
                        <ExplanationOpenPoints points={snapshot.openPoints} capped />
                        {snapshot.verification && <p className="explanation-verification">{snapshot.verification}</p>}
                      </div>
                      {overviewDiagrams}
                      {sections.length > 1 && <div className="explanation-overview-aside">{outlineNav}</div>}
                    </section>
                  )}
                  {sections.map((section, index) => (
                    <SnapshotSectionView
                      key={section.id}
                      section={section}
                      index={index + 1}
                      viewedState={sectionStates[index]}
                      collapsed={sectionCollapsed(index + 1)}
                      onViewedChange={(next) => changeSection(index + 1, next)}
                      onFold={(open) => foldSection(index + 1, open)}
                      fileViewed={pathViewed}
                      fileOpen={(block) => fileOpen(index + 1, block)}
                      onFileViewed={changeFile}
                      onFileFold={(block, open) => foldFile(index + 1, block, open)}
                      reveal={reveal}
                      desktop={desktop}
                      layout={layout}
                      codeLines={codeLines.current}
                      code={meta.code}
                      styles={snapshot.codeTheme?.styles}
                      codeTheme={snapshot.codeTheme?.name}
                      terms={snapshot.terms}
                      // One section has no overview: the note and open points close its prose, as in the tab.
                      {...sectionCloser(snapshot, index)}
                      // One section has no section list: its count line closes its prose, as in the tab.
                      lookClosely={sections.length === 1 ? <LookCloselyLine counts={lookClosely} onJump={jumpToTag} /> : undefined}
                    />
                  ))}
                  <footer className="snapshot-footer">
                    <p>
                      Read-only copy of a Gnosis explanation of {meta.scope === 'stack' ? 'a stack of PRs' : `PR #${meta.prs[0]?.number}`}
                      {meta.headSha ? ` at ${shortSha(meta.headSha)}` : ''}. Exported {new Date(meta.exportedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}.
                    </p>
                    <a href={SITE} target="_blank" rel="noopener noreferrer">
                      Made with Gnosis <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  </footer>
                </main>
              </ExplanationSplit>
            </div>
          </div>
        </div>
      </TermContext.Provider>
      </FileIconContext.Provider>
      </SymbolPeekLayer>
      </NotesContext.Provider>
      </SymbolJumpContext.Provider>
    </DiagramSourceContext.Provider>
    </SymbolKindTitles.Provider>
  );
}

function SnapshotSectionView({
  section,
  index,
  desktop,
  layout,
  codeLines,
  code,
  styles,
  codeTheme,
  terms,
  note,
  openPoints,
  cantTell,
  lookClosely,
  viewedState,
  collapsed,
  onViewedChange,
  onFold,
  fileViewed,
  fileOpen,
  onFileViewed,
  onFileFold,
  reveal,
}: {
  /** The section's Viewed state: its files' marks, or its own when it has none (lib/explanation-snapshot-viewed.ts). */
  viewedState: SnapshotSectionViewed;
  /** Viewed and not opened: the section shows its heading, which opens it, and its Section viewed checkbox. */
  collapsed: boolean;
  onViewedChange: (next: boolean) => void;
  onFold: (open: boolean) => void;
  fileViewed: (path: string) => boolean;
  /** Whether a file block shows its code: unviewed, or opened by hand. */
  fileOpen: (block: number) => boolean;
  onFileViewed: (path: string, next: boolean) => void;
  onFileFold: (block: number, open: boolean) => void;
  /** Opens this section, and with a path, its blocks of that file (a link to a line in it). */
  reveal: (index: number, path?: string) => void;
  lookClosely?: ReactNode;
  note?: string;
  openPoints?: string[];
  /** One section has no overview: the explanation's "Can't tell" items close its prose. */
  cantTell?: string[];
  section: SnapshotSection;
  index: number;
  desktop: boolean;
  layout: ColumnLayout;
  codeLines: Map<number, CodeLineShow>;
  code: ExplanationSnapshot['meta']['code'];
  styles?: string[];
  codeTheme?: string;
  terms: ExplanationSnapshot['terms'];
}) {
  const codeRef = useRef<HTMLDivElement>(null);
  // Each column joins the tab's sticky layout (lib/explanation-column-layout.ts); a phone's one column never sticks.
  const column = useCallback((element: HTMLDivElement | null) => (element ? layout.column(index, element) : undefined), [layout, index]);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  // A linked diagram node or walkthrough step lands on its line in this section's code.
  const findLine = useCallback(
    (link: CodeLine) => {
      const files = [...(codeRef.current?.querySelectorAll<HTMLElement>('[data-snapshot-file]') ?? [])].filter(
        (file) => file.dataset.snapshotFile === link.filePath
      );
      // A new-side line is any row but a removed one; an old-side line, a removed row or an unchanged row's old number.
      const selector =
        link.side === 'before'
          ? `[data-line="${link.startLine}"][data-line-type=change-deletion], [data-alt-line="${link.startLine}"][data-line-type=context]`
          : `[data-line="${link.startLine}"]:not([data-line-type=change-deletion])`;
      for (const file of files)
        for (const host of file.querySelectorAll<HTMLElement>('[data-snapshot-hunk]')) {
          const row = host.shadowRoot?.querySelector<HTMLElement>(selector);
          if (row) return row;
        }
      return undefined;
    },
    []
  );
  const covers = useCallback(
    (link: { filePath: string; startLine: number }) =>
      section.files.some(
        (file) => file.path === link.filePath && file.hunks.some((hunk) => link.startLine >= hunk.newStart && link.startLine < hunk.newStart + hunk.newLines)
      ),
    [section.files]
  );
  const showCode = useCallback(
    (link: CodeLine) => {
      reveal(index, link.filePath);
      setOpen(true);
      requestAnimationFrame(() => {
        const row = findLine(link);
        if (!row) return;
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        markHere([row]);
      });
    },
    [findLine, reveal, index]
  );
  // A symbol link's line: shown and marked when this section's code has it.
  const hasLine = useCallback(
    (line: CodeLine) => line.startLine > 0 && section.files.some((file) => file.path === line.filePath),
    [section.files]
  );
  useEffect(() => {
    codeLines.set(index, (line, instant) => {
      if (!hasLine(line)) return undefined;
      setOpen(true);
      const locate = () => findLine(line) ?? codeRef.current?.querySelector<HTMLElement>(`[data-snapshot-file="${CSS.escape(line.filePath)}"]`) ?? undefined;
      requestAnimationFrame(() => {
        const row = findLine(line);
        const target = locate();
        if (!target) return;
        target.scrollIntoView({ block: 'center', behavior: instant ? 'auto' : 'smooth' });
        if (row) markHere([row]);
      });
      return locate;
    });
    return () => {
      codeLines.delete(index);
    };
  }, [codeLines, index, hasLine, findLine]);
  const canShow = code === 'diffs' ? covers : undefined;
  // An ```excerpt fence in the prose names one of the section's pre-highlighted excerpts; any other draws nothing, as
  // the tab draws nothing for an excerpt it cannot find.
  const renderExcerpt = useMemo(() => {
    const byId = new Map((section.excerpts ?? []).map((excerpt) => [excerpt.id, excerpt]));
    return (body: string) => {
      const excerpt = byId.get(body.trim());
      return excerpt ? <SnapshotExcerptView excerpt={excerpt} styles={styles} codeTheme={codeTheme} /> : null;
    };
  }, [section.excerpts, styles, codeTheme]);
  const diagrams = useMemo(() => asDiagrams(section.diagrams), [section.diagrams]);
  // A line of this section's code, as a symbol link goes there (its fragment, so Back returns from it).
  const jump = useContext(SymbolJumpContext);
  const goToLine = useCallback((path: string, side: 'after' | 'before', line: number) => jump(snapshotLineHref(index, path, side, line)), [jump, index]);
  const symbols = useMemo(() => (section.symbols ?? []).map(sectionSymbol), [section.symbols]);
  // The schema view of the section's migrations, first in its diagram stack, as the tab's schema card shows it
  // (components/SchemaDiagramCard.tsx): a statement's line opens in the section's code.
  const schema = section.schema?.length ? (
    <SchemaDiagramFrame>
      {section.schema.map((report) => (
        <SchemaDiffCards key={report.path} report={report} onJump={(line, side) => goToLine(report.path, side, line)} />
      ))}
    </SchemaDiagramFrame>
  ) : undefined;
  const hasAside = diagrams.length > 0 || !!schema || section.files.length > 0;
  const aside = hasAside && (
    <>
      {(diagrams.length > 0 || schema) && (
        <DiagramStack
          places={[{ placeId: section.id, diagrams }]}
          variant="section"
          foldable={desktop}
          canShowCode={canShow && ((link: DiagramLink) => covers(link))}
          onShowCode={canShow && showCode}
          schema={schema}
        />
      )}
      {section.files.map((file, i) => (
        <SnapshotFileView
          key={`${file.path}:${i}`}
          file={file}
          styles={styles}
          codeTheme={codeTheme}
          goToLine={goToLine}
          viewed={fileViewed(file.path)}
          open={fileOpen(i)}
          onViewed={(next, header) => {
            onFileViewed(file.path, next);
            if (!next) return;
            // The section's last unviewed file: the section folds, so it comes back into view with focus on its
            // heading, as the Section viewed checkbox leaves it.
            if (section.files.every((other) => other.path === file.path || fileViewed(other.path))) {
              bringBack(sectionRef.current);
              requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>('[data-section-fold]')?.focus({ preventScroll: true }));
            } else bringBack(header);
          }}
          onFold={(next) => onFileFold(i, next)}
        />
      ))}
      {!section.files.length && !!section.shownIn?.length && (
        <p className="slide-meta">
          The code for this section is shown in {section.shownIn.length === 1 ? 'section' : 'sections'} {section.shownIn.join(', ')}.
        </p>
      )}
    </>
  );
  const drawn = diagrams.length + (schema ? 1 : 0);
  // Files by path, as the outline counts them: two blocks of one file are one file.
  const uniqueFiles = new Set(section.files.map((file) => file.path)).size;
  const parts = [drawn && `${drawn} ${drawn === 1 ? 'diagram' : 'diagrams'}`, uniqueFiles && `${uniqueFiles} ${uniqueFiles === 1 ? 'file' : 'files'}`].filter(Boolean);
  const bodyId = `${titleId}-body`;
  const codeId = `${titleId}-code`;
  return (
    <section
      ref={sectionRef}
      className={`explanation-section snapshot-section${collapsed ? ' explanation-section-collapsed' : ''}`}
      data-snapshot-section={index}
      data-has-code={(hasAside && !collapsed) || undefined}
      data-viewed={viewedState}
      data-collapsed={collapsed || undefined}
      aria-labelledby={titleId}
    >
      <div ref={column} className="explanation-column explanation-section-text snapshot-prose">
        <div className="snapshot-section-index">
          <span>Section {index}</span>
          {/* The tab's Section viewed checkbox (components/SlideView.tsx): every file of the section, or the section itself. */}
          <div className="explanation-section-viewed snapshot-section-viewed" data-state={viewedState}>
            <label title={section.files.length ? 'Marks every file in this section as viewed' : 'Marks this section as viewed'}>
              <input
                type="checkbox"
                ref={(input) => {
                  if (input) input.indeterminate = viewedState === 'some';
                }}
                checked={viewedState === 'all'}
                aria-checked={viewedState === 'some' ? 'mixed' : undefined}
                data-section-viewed=""
                onChange={(event) => {
                  onViewedChange(event.target.checked);
                  if (event.target.checked) bringBack(sectionRef.current);
                }}
              />
              Section viewed
            </label>
          </div>
        </div>
        <h2 id={titleId} tabIndex={-1}>
          {viewedState === 'all' ? (
            // A viewed section's heading is its disclosure, as the tab's folded section's is (since-read-unfold).
            <button
              type="button"
              className="since-read-unfold"
              aria-expanded={!collapsed}
              aria-controls={hasAside ? `${bodyId} ${codeId}` : bodyId}
              title={collapsed ? 'Show this section' : 'Hide this section'}
              data-section-fold=""
              onClick={() => {
                onFold(collapsed);
                if (!collapsed) bringBack(sectionRef.current);
              }}
            >
              {collapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
              {section.title}
            </button>
          ) : (
            section.title
          )}
        </h2>
        <div id={bodyId} className="snapshot-section-body" hidden={collapsed}>
        <TermSectionContext.Provider value={section.id}>
          <ExcerptContext.Provider value={renderExcerpt}>
            <Markdown className="slide-prose reading-prose">{termMarkdown(section.narrative, terms)}</Markdown>
            {section.details && (
              <details className="explanation-details">
                <summary>More detail</summary>
                <Markdown className="slide-prose">{termMarkdown(section.details, terms)}</Markdown>
              </details>
            )}
          </ExcerptContext.Provider>
        </TermSectionContext.Provider>
        <ExplanationCantTell items={section.cantTell} />
        {section.mechanism && (
          <MechanismDiagram scene={section.mechanism} canShowCode={canShow && ((source) => covers(source))} onShowCode={canShow && showCode} />
        )}
        {section.d2 && (
          <D2Diagram diagram={section.d2.spec} title={section.title} canShowCode={canShow && ((source) => covers(source))} onShowCode={canShow && showCode} />
        )}
        <ExplanationCantTell items={cantTell?.map((item) => termMarkdown(item, terms))} variant="overview" />
        <ExplanationOpenPoints points={openPoints} capped />
        {lookClosely}
        {note && <p className="explanation-verification">{note}</p>}
        {section.checks.length > 0 && (
          <div className="editorial-callout snapshot-checks">
            <p className="slide-prose">
              <span className="editorial-label">What to check.</span>
            </p>
            <ul className="slide-prose review-checks-list">
              {section.checks.map((check, i) => (
                <li key={i} className="review-checks-item">
                  <Markdown className="review-focus-markdown">{check}</Markdown>
                </li>
              ))}
            </ul>
          </div>
        )}
        {/* Last in the column, as in the tab: the symbols the section's code changes, each opening the code at it. */}
        {symbols.length > 0 && <SectionSymbolList symbols={symbols} onGo={(symbol) => goToLine(symbol.filePath, symbol.goTo.side, symbol.goTo.line)} />}
        </div>
      </div>
      {hasAside && (
        <div
          ref={column}
          id={codeId}
          className="explanation-column explanation-section-code"
          role="region"
          aria-label={`Diagrams and code for ${section.title}`}
          hidden={collapsed}
        >
          {desktop ? (
            <div ref={codeRef} className="snapshot-aside">
              {aside}
            </div>
          ) : (
            // On a phone, prose first: the diagrams and code fold under it.
            <details className="snapshot-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
              <summary>Show {parts.join(' and ')}</summary>
              <div ref={codeRef} className="snapshot-aside">
                {aside}
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One file block, as the tab's code column draws it: the shared file header, then each shown hunk under its header
 * bar (the unchanged lines above it, its lines and what it changes), drawn with the tab's own header parts
 * (components/DiffHunkHeader.tsx). The file header pins to the top of the document, and each hunk's bar pins under it.
 */
function SnapshotFileView({
  file,
  styles,
  codeTheme,
  goToLine,
  viewed,
  open,
  onViewed,
  onFold,
}: {
  file: SnapshotFile;
  styles?: string[];
  codeTheme?: string;
  goToLine: (path: string, side: 'after' | 'before', line: number) => void;
  /** Marked Viewed, as the tab's file header's checkbox marks it. */
  viewed: boolean;
  /** Shows its code: a viewed file folds to its header until it is opened. */
  open: boolean;
  onViewed: (next: boolean, header: HTMLElement | null) => void;
  onFold: (open: boolean) => void;
}) {
  const headerRef = useRef<HTMLElement>(null);
  const contentId = useId();
  const sheets = useStyleSheets(styles);
  const width = `${Math.max(3, String(Math.max(...file.hunks.map((h) => h.newStart + h.newLines), 1)).length)}ch`;
  const pins = usePinnedHeaders();
  const outline = useMemo(() => file.outline?.map(changedSymbol), [file.outline]);
  // Where a gap's hidden changes went: another section's line (its file, or a moved definition's), or this block's
  // file again for a change another block of it shows.
  const jump = useContext(SymbolJumpContext);
  const gapActions = useMemo(
    () => ({
      onOpenHidden: (target: HiddenTarget) =>
        target.kind === 'section'
          ? () => jump(target.line ? snapshotLineHref(target.section, target.filePath ?? file.path, 'after', target.line) : `#s=${target.section}`)
          : undefined,
      onShowElsewhere: (_run: number, line?: number) => line !== undefined && goToLine(file.path, 'after', line),
    }),
    [jump, goToLine, file.path]
  );
  const name = file.path.split('/').pop() ?? file.path;
  return (
    <div
      ref={pins}
      className="review-file-group snapshot-file"
      data-snapshot-file={file.path}
      data-code-theme={codeTheme}
      data-viewed={viewed || undefined}
      data-collapsed={!open || undefined}
    >
      {/* The tab's file header (components/ReviewFileHeader.tsx): the expand button before the path, Viewed after. */}
      <DiffFileHeader
        headerRef={headerRef}
        path={file.path}
        previousPath={file.previousPath}
        status={file.status}
        additions={file.additions}
        deletions={file.deletions}
        countsLabel="in this section"
        lead={
          <button
            type="button"
            className="review-file-expand"
            aria-label={`${open ? 'Collapse' : 'Expand'} ${file.path}`}
            aria-expanded={open}
            aria-controls={contentId}
            data-file-fold=""
            onClick={() => onFold(!open)}
          >
            <span className={`icon-mask ${open ? 'icon-chevron-down' : 'icon-chevron-right'}`} aria-hidden="true" />
          </button>
        }
        actions={
          <label className="review-file-viewed" title="Track this file as viewed">
            <input
              type="checkbox"
              checked={viewed}
              aria-label={`Viewed ${file.path}`}
              data-file-viewed=""
              onChange={(event) => onViewed(event.target.checked, headerRef.current?.parentElement ?? null)}
            />
            Viewed
          </label>
        }
      />
      <div id={contentId} className="changes-diff snapshot-diff" style={{ '--diff-number-width': width } as CSSProperties} hidden={!open}>
        {/* The file's outline, between its header and its first hunk, as the tab's diff shows it: read-only here. */}
        {outline && <OutlineView symbols={outline} fileName={name} onGo={(symbol) => goToLine(file.path, symbol.first.side, symbol.first.line)} />}
        {file.hunks.map((hunk, i) => {
          const previous = file.hunks[Math.max(0, i - 1)];
          const skipped = i > 0 ? hunk.newStart - (previous.newStart + previous.newLines) : file.status === 'added' ? 0 : hunk.newStart - 1;
          return (
            <div key={i} className="diff-hunk snapshot-hunk">
              <HunkHeader hunk={hunk} hidden={skipped} file={file.path} actions={gapActions} />
              <LeadNotes notes={hunk.notes} path={file.path} />
              <SnapshotHunkView html={hunk.html} sheets={sheets} width={width} symbols={hunk.symbols} notes={hunk.notes} path={file.path} />
            </div>
          );
        })}
        {file.trailingGap && <TrailingGap gap={file.trailingGap} file={file.path} actions={gapActions} />}
      </div>
    </div>
  );
}

/** What a gap's targets do in the reader: a section's line is a jump; code no section shows is text, as it opens nothing. */
interface GapActions {
  onOpenHidden: (target: HiddenTarget) => (() => void) | undefined;
  onShowElsewhere: (run: number, line?: number) => void;
}

/** A snapshot gap as the tab's gap bar reads it (lib/diff-gaps.ts `DiffGap`): its hidden changes' targets. */
function gapTargets(gap: SnapshotGap, file: string): GapTargets {
  return {
    hiddenIn: gap.hiddenIn?.map((target): HiddenTarget =>
      target.kind === 'section'
        ? { kind: 'section', section: target.section, names: target.names, ...(target.line ? { line: target.line } : {}), ...(target.path && target.path !== file ? { filePath: target.path } : {}) }
        : target
    ),
    ...(gap.elsewhere ? { elsewhere: 0, ...(gap.elsewhere.line ? { elsewhereLine: gap.elsewhere.line } : {}) } : {}),
  };
}

/**
 * The bar after a file's last hunk when the changes after it are shown elsewhere or left out (#563), as the tab's
 * trailing bar says it (components/ChangesDiff.tsx `TrailingBar`). The file has no more lines here, so nothing reveals.
 */
function TrailingGap({ gap, file, actions }: { gap: SnapshotGap; file: string; actions: GapActions }) {
  const targets = gapTargets(gap, file);
  const hiddenIn = !!targets.hiddenIn?.length;
  const elsewhere = targets.elsewhere !== undefined;
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={withUnnamed(hiddenIn ? hiddenLabel({ gap: targets }) : elsewhere ? ELSEWHERE : '', gap.unnamed)}
      data-trailing=""
      data-hidden-in={hiddenIn || gap.unnamed || undefined}
      data-elsewhere={targets.elsewhere}
    >
      <span className="diff-gap-trailing">
        {hiddenIn ? hiddenBody(targets, actions.onOpenHidden, actions.onShowElsewhere) : elsewhere && elsewhereBody(targets, actions.onShowElsewhere)}
        {gap.unnamed && <UnnamedChanges after={hiddenIn || elsewhere} />}
      </span>
    </div>
  );
}

/** A gap's label with "Changes hidden" for the changes it cannot name, when it holds any. */
const withUnnamed = (label: string, unnamed: boolean | undefined) => (unnamed ? (label ? `${label}; changes hidden` : 'Changes hidden') : label);

/** Changes hidden in a gap that the export cannot name (a draft section shows them), in the outside target's style. */
function UnnamedChanges({ after }: { after: boolean }) {
  return (
    <>
      {after && (
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
      )}
      <span className="diff-gap-count" data-hidden-target="unnamed">
        Changes hidden
      </span>
    </>
  );
}

/** A snapshot's outline entry as the tab's outline takes it (lib/symbol-outline.ts `ChangedSymbol`). */
function changedSymbol(symbol: SnapshotOutlineSymbol): ChangedSymbol {
  const first = { side: symbol.side, line: symbol.line };
  return {
    id: symbol.id,
    change: symbol.change,
    definition: definitionOf(symbol, symbol.line),
    side: symbol.side,
    parents: symbol.parents.map((parent) => definitionOf(parent, symbol.line)),
    first,
    added: symbol.added,
    deleted: symbol.deleted,
  };
}

/** A crumb as a definition, for the parts that name it: it has no lines of its own in the reader. */
function definitionOf(crumb: SnapshotCrumb, line: number): SyntaxDefinition {
  return {
    kind: crumb.kind as DefinitionKind,
    name: crumb.name,
    label: crumb.name,
    crumb: crumb.crumb,
    ...(crumb.keyword ? { crumbKeyword: crumb.keyword } : {}),
    start: line,
    end: line,
    signatureEnd: line,
  };
}

/** A snapshot's section symbol as the tab's Symbols line takes it (lib/section-symbols.ts `SectionSymbol`). */
const sectionSymbol = (symbol: NonNullable<SnapshotSection['symbols']>[number], i: number): SectionSymbol => ({
  key: `${i}\u0000${symbol.path}`,
  filePath: symbol.path,
  change: symbol.change,
  name: symbol.name,
  goTo: { line: symbol.line, side: symbol.side },
});

/** A hunk's rows, by type only: what the tab's range and counts read (lib/diff-gaps.ts `hunkRange`, `hunkCounts`). */
function hunkRows(hunk: SnapshotHunk): DiffRow[] | undefined {
  if (hunk.added === undefined || hunk.deleted === undefined) return undefined;
  const context = Math.max(0, hunk.newLines - hunk.added);
  return [
    ...Array.from({ length: hunk.deleted }, () => ({ type: '-' as const, text: '' })),
    ...Array.from({ length: hunk.added }, () => ({ type: '+' as const, text: '' })),
    ...Array.from({ length: context }, () => ({ type: ' ' as const, text: '' })),
  ];
}

/**
 * The bar above a hunk, as the tab's gap bar heads one (components/ChangesDiff.tsx `GapBar`): the unchanged lines it
 * leaves out, then the hunk's counts and lines. The file has no more lines here, so nothing reveals.
 */
function HunkHeader({ hunk, hidden, file, actions }: { hunk: SnapshotHunk; hidden: number; file: string; actions: GapActions }) {
  const rows = hunkRows(hunk);
  const scope = hunk.scope && hunkScope(hunk.scope);
  const name = file.split('/').pop() ?? file;
  // A gap over changes this section does not show says where they went, as the tab's does (#563).
  const targets = hunk.gap && gapTargets(hunk.gap, file);
  const hiddenIn = !!targets?.hiddenIn?.length;
  const elsewhere = targets?.elsewhere !== undefined;
  const lines = hidden > 0 ? `${hidden.toLocaleString()} ${hidden === 1 ? 'line' : 'lines'} hidden` : '';
  const label =
    targets && hiddenIn
      ? withUnnamed(hiddenLabel({ gap: targets, hidden: hidden > 0 ? hidden : undefined }), hunk.gap?.unnamed)
      : elsewhere
        ? withUnnamed(ELSEWHERE, hunk.gap?.unnamed)
        : hunk.gap?.unnamed
          ? withUnnamed(lines, true)
          : lines || 'Hunk';
  // What the gap leaves out leads the bar, apart from the hunk's tag, location and lines, as the tab's does.
  const left =
    targets && hiddenIn
      ? hiddenBody(targets, actions.onOpenHidden, actions.onShowElsewhere)
      : targets && elsewhere
        ? elsewhereBody(targets, actions.onShowElsewhere)
        : undefined;
  // Changes a section shows that is not in this export (a draft): hidden, with nowhere to name.
  const unnamed = hunk.gap?.unnamed && <UnnamedChanges after={hiddenIn || elsewhere} />;
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={label}
      data-hunk-header=""
      data-snapshot-gap={hidden || undefined}
      data-hidden-in={hiddenIn || hunk.gap?.unnamed || undefined}
      data-elsewhere={targets?.elsewhere}
    >
      <HeaderRow
        location={
          scope ? <HunkScopeLabel scope={scope} file={name} /> : hunk.scope && 'topLevel' in hunk.scope ? <TopLevelLabel file={name} /> : undefined
        }
        lead={left || unnamed ? (
          <>
            {left}
            {unnamed}
          </>
        ) : undefined}
        controls={!left && lines ? <span className="diff-gap-count">{lines}</span> : undefined}
        range={rows ? hunkRange({ oldStart: hunk.oldStart, newStart: hunk.newStart, rows }) : undefined}
        counts={hunk.added !== undefined && hunk.deleted !== undefined ? { added: hunk.added, deleted: hunk.deleted } : undefined}
        tag={hunk.tag && { entry: { tag: hunk.tag.tag, ...(hunk.tag.secondary ? { secondary: hunk.tag.secondary } : {}), source: hunk.tag.source }, at: hunk.tag.at }}
      />
    </div>
  );
}

/**
 * The tab's pinned headers (components/ChangesDiff.tsx): `--diff-file-header-height` follows the file header, so each
 * hunk's bar pins right under it, and a bar that is pinned is marked `data-stuck`, which gives it its shadow.
 */
/** As the tab's: every 5% of a bar in view, so a jump straight to a pinned bar still reports it. */
const STUCK_THRESHOLDS = Array.from({ length: 21 }, (_, i) => i / 20);
function usePinnedHeaders() {
  const observers = useRef<{ resize?: ResizeObserver; stuck?: IntersectionObserver }>({});
  return useCallback((element: HTMLDivElement | null) => {
    observers.current.resize?.disconnect();
    observers.current.stuck?.disconnect();
    if (!element) return;
    const header = element.querySelector<HTMLElement>(':scope > .changes-file-header');
    if (!header) return;
    let height = -1;
    const watchStuck = () => {
      observers.current.stuck?.disconnect();
      // Read once laid out: the document the headers pin in.
      const scroller = element.closest<HTMLElement>('[data-diff-scroller]');
      const air = parseFloat(getComputedStyle(element).getPropertyValue('--diff-hunk-air')) || 0;
      // A bar is pinned once its top reaches the line under the file header, less its air.
      const stuck = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const top = entry.rootBounds?.top ?? 0;
            (entry.target as HTMLElement).toggleAttribute('data-stuck', entry.isIntersecting && entry.intersectionRatio < 1 && entry.boundingClientRect.top <= top + 1);
          }
        },
        { root: scroller, rootMargin: `${-(height - 1 - air) - 1}px 0px 0px 0px`, threshold: STUCK_THRESHOLDS }
      );
      for (const bar of element.querySelectorAll('.diff-hunk > .diff-gap[data-hunk-header]')) stuck.observe(bar);
      observers.current.stuck = stuck;
    };
    const resize = new ResizeObserver((entries) => {
      const next = Math.round(entries[entries.length - 1].borderBoxSize[0].blockSize);
      if (next === height) return;
      height = next;
      element.style.setProperty('--diff-file-header-height', `${next}px`);
      watchStuck();
    });
    resize.observe(header);
    observers.current.resize = resize;
  }, []);
}

/**
 * A code excerpt in the prose, as the tab's ExplanationExcerpt draws it: the code-tier file header with the lines it
 * names and its counts, then its one pre-highlighted hunk, in a shadow root as the section's hunks are.
 */
function SnapshotExcerptView({ excerpt, styles, codeTheme }: { excerpt: SnapshotExcerpt; styles?: string[]; codeTheme?: string }) {
  const sheets = useStyleSheets(styles);
  const width = `${Math.max(3, String(Math.max(excerpt.end, ...excerpt.hunks.map((h) => h.newStart + h.newLines))).length)}ch`;
  const lines = excerpt.end > excerpt.start ? `lines ${excerpt.start}–${excerpt.end}` : `line ${excerpt.start}`;
  const where = excerpt.side === 'before' ? `Old ${lines}` : lines[0].toUpperCase() + lines.slice(1);
  return (
    <section
      className="explanation-excerpt"
      data-code-theme={codeTheme}
      data-excerpt-path={excerpt.path}
      data-snapshot-excerpt={excerpt.id}
      aria-label={`Code excerpt, ${excerpt.path}, ${where.toLowerCase()}`}
    >
      <DiffFileHeader
        path={excerpt.path}
        stats={
          <>
            {where}
            <span className="changes-file-sep"> · </span>
            <DiffStats additions={excerpt.additions} deletions={excerpt.deletions} />
          </>
        }
      />
      <div className="changes-diff snapshot-diff" style={{ '--diff-number-width': width } as CSSProperties}>
        {excerpt.hunks.map((hunk, i) => {
          // The unchanged lines between two of its hunks, as the section's file block shows them.
          const skipped = i > 0 ? hunk.newStart - (excerpt.hunks[i - 1].newStart + excerpt.hunks[i - 1].newLines) : 0;
          return (
            <div key={i} className="snapshot-hunk">
              {skipped > 0 && <GapBar lines={skipped} />}
              <SnapshotHunkView html={hunk.html} sheets={sheets} width={width} symbols={hunk.symbols} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Unchanged lines between an excerpt's hunks. The file has no more of them, so the bar says so and does not expand. */
function GapBar({ lines }: { lines: number }) {
  const label = `${lines.toLocaleString()} unchanged ${lines === 1 ? 'line' : 'lines'}`;
  return (
    <div className="diff-gap snapshot-gap" role="note" aria-label={label} data-snapshot-gap={lines}>
      <span className="diff-gap-gutter" />
      <span className="diff-gap-where">
        <span className="diff-gap-message">{label}</span>
      </span>
    </div>
  );
}


const sheetCache = new Map<string, CSSStyleSheet>();
/** Pierre's stylesheets, constructed once and adopted by every hunk's shadow root. */
function useStyleSheets(styles: string[] | undefined): CSSStyleSheet[] {
  return useMemo(
    () =>
      (styles ?? []).map((css) => {
        let sheet = sheetCache.get(css);
        if (!sheet) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          sheetCache.set(css, sheet);
        }
        return sheet;
      }),
    [styles]
  );
}

/**
 * A hunk's sanitized HTML in its own shadow root: Pierre's markup with Pierre's styles, as the tab draws it. Its inline
 * explanations under a row fill the row's annotation slot, as the tab's diff fills them (Pierre's slots, drawn in the
 * page's light DOM with the tab's own note components and styles).
 */
function SnapshotHunkView({
  html,
  sheets,
  width,
  symbols,
  notes,
  path,
}: {
  html: string;
  sheets: CSSStyleSheet[];
  width: string;
  symbols?: SnapshotSymbol[];
  notes?: SnapshotNote[];
  path?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const jump = useContext(SymbolJumpContext);
  const hover = useContext(SymbolHoverContext);
  const showNotes = useContext(NotesContext);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [...sheets, hunkSheet()];
    root.innerHTML = snapshotSanitizer().diff(html);
    placeSlots(root);
    if (!symbols?.length) return;
    markSymbols(root, symbols);
    // ⌘ or Ctrl and a click follows a name, as in the tab (components/DiffSymbolLinks.tsx); a tap on a touch screen too.
    let touch = false;
    const pointer = (event: PointerEvent) => {
      touch = event.pointerType === 'touch';
    };
    const named = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>('[data-symbol-target]') : null);
    const click = (event: MouseEvent) => {
      const name = named(event);
      if (!name || !(event.metaKey || event.ctrlKey || touch)) return;
      event.preventDefault();
      jump(name.dataset.symbolTarget ?? '');
    };
    // A name under a mouse marks its other uses and peeks at where it goes (`SymbolPeekLayer`).
    const over = (event: PointerEvent) => {
      const name = named(event);
      // From one of its own token spans to another: still the same name.
      if (event.relatedTarget instanceof Node && name?.contains(event.relatedTarget)) return;
      if (name && event.pointerType !== 'touch') hover?.enter(name);
    };
    const out = (event: PointerEvent) => {
      const name = named(event);
      if (name && !(event.relatedTarget instanceof Node && name.contains(event.relatedTarget))) hover?.leave();
    };
    root.addEventListener('pointerdown', pointer as EventListener);
    root.addEventListener('click', click as EventListener);
    root.addEventListener('pointerover', over as EventListener);
    root.addEventListener('pointerout', out as EventListener);
    return () => {
      root.removeEventListener('pointerdown', pointer as EventListener);
      root.removeEventListener('click', click as EventListener);
      root.removeEventListener('pointerover', over as EventListener);
      root.removeEventListener('pointerout', out as EventListener);
    };
  }, [html, sheets, symbols, jump, hover]);
  // Each row's notes, as the tab's annotations stack them: its line notes in one block, then each symbol note.
  const rows = useMemo(() => {
    const out: { slot: string; key: string; body: ReactNode }[] = [];
    if (!notes?.length || path === undefined) return out;
    const lines = new Map<string, SnapshotNote[]>();
    for (const note of notes) if (note.at !== 'lead' && note.kind === 'line') lines.set(noteSlot(note.at), [...(lines.get(noteSlot(note.at)) ?? []), note]);
    for (const [slot, list] of lines)
      out.push({
        slot,
        key: `lines:${slot}`,
        body: (
          // ReviewDiff's annotation block (components/ReviewDiff.tsx `renderAnnotation`).
          <div className="font-sans text-foreground text-sm">
            {list.map((note, i) => (
              <SnapshotNoteView key={i} note={note} path={path} />
            ))}
          </div>
        ),
      });
    notes.forEach((note, i) => {
      if (note.at === 'lead' || note.kind !== 'symbol') return;
      out.push({ slot: noteSlot(note.at), key: `symbol:${i}`, body: <SnapshotNoteView note={note} path={path} /> });
    });
    return out;
  }, [notes, path]);
  return (
    <div
      ref={host}
      data-snapshot-hunk=""
      data-notes-off={!showNotes || undefined}
      style={{ ...DIFF_HOST_STYLE, '--diffs-min-number-column-width': width } as CSSProperties}
    >
      {showNotes &&
        rows.map((row) => (
          // Pierre's annotation wrapper (createAnnotationWrapperNode): a note a row has no slot for shows nothing.
          <div key={row.key} slot={row.slot} data-annotation-slot="" style={{ whiteSpace: 'normal' }}>
            {row.body}
          </div>
        ))}
    </div>
  );
}

/** Each annotation slot the builder marked (lib/explanation-snapshot-build.ts `splitDiffHtml`), a slot again. */
function placeSlots(root: ShadowRoot) {
  for (const mark of root.querySelectorAll<HTMLElement>('span[data-annotation-slot]')) {
    const name = mark.dataset.annotationSlot ?? '';
    if (!NOTE_SLOT.test(name)) {
      mark.remove();
      continue;
    }
    const slot = document.createElement('slot');
    slot.name = name;
    mark.replaceWith(slot);
  }
}

/** The notes above a hunk's first row, the full width of the diff, as the tab heads a hunk with them (ChangesDiff). */
function LeadNotes({ notes, path }: { notes?: SnapshotNote[]; path: string }) {
  const show = useContext(NotesContext);
  const leads = notes?.filter((note) => note.at === 'lead' && note.kind === 'symbol');
  if (!show || !leads?.length) return null;
  return (
    <div className="diff-move-lead diff-symbol-note-lead">
      {leads.map((note, i) => (
        <SnapshotNoteView key={i} note={note} path={path} />
      ))}
    </div>
  );
}

/**
 * A note drawn by the tab's own component: a symbol's (SymbolNoteView, with its Bot icon and collapse) or a line's
 * (InlineCodeExplanation). Its code spans that name a changed symbol link as the tab's do, to where the export has them.
 */
function SnapshotNoteView({ note, path }: { note: SnapshotNote; path: string }) {
  const jump = useContext(SymbolJumpContext);
  const scope = useMemo(() => noteLinkScope(note.links, jump), [note.links, jump]);
  const body =
    note.kind === 'symbol' ? (
      <SymbolNoteView note={symbolNoteOf(note, path)} />
    ) : (
      <InlineCodeExplanation
        explanation={{
          filePath: path,
          line: note.at === 'lead' ? 0 : note.at.line,
          side: note.at !== 'lead' && note.at.side === 'before' ? 'LEFT' : 'RIGHT',
          code: '',
          text: note.text,
        }}
      />
    );
  return scope ? <SymbolLinkContext.Provider value={scope}>{body}</SymbolLinkContext.Provider> : body;
}

/** A snapshot's symbol note as the tab's note view takes it (lib/symbol-notes.ts `SymbolNote`). */
function symbolNoteOf(note: Extract<SnapshotNote, { kind: 'symbol' }>, path: string): SymbolNote {
  return {
    key: note.key,
    filePath: path,
    kind: 'function',
    name: note.name,
    change: note.change,
    side: note.side,
    start: note.start,
    end: note.start,
    does: note.does,
    ...(note.changed ? { changed: note.changed } : {}),
  };
}

/** The tab's symbol link scope for a note's code spans: only the spans the export resolved, each to its target. */
function noteLinkScope(links: readonly SnapshotNoteLink[] | undefined, jump: (target: string) => void): SymbolLinkScope | undefined {
  if (!links?.length) return undefined;
  const byCode = new Map(links.map((link) => [link.code, link]));
  return {
    resolver: {
      signature: '',
      resolve: (text) => {
        const link = byCode.get(text);
        return link && { key: link.target, url: '', path: link.path, headSha: '', id: link.target, name: link.name, ...(link.kind ? { kind: link.kind } : {}), side: 'after', start: 1, end: 1 };
      },
    },
    open: (target) => jump(target.id),
  };
}

/** A scope as the tab's breadcrumb takes it (lib/hunk-scopes.ts `HunkScope`): the crumbs, nothing to reveal. */
function hunkScope(scope: SnapshotScope): HunkScope | undefined {
  if ('topLevel' in scope || !scope.crumbs.length) return undefined;
  const definition = (crumb: (typeof scope.crumbs)[number]): SyntaxDefinition => ({
    kind: crumb.kind as DefinitionKind,
    name: crumb.name,
    label: crumb.name,
    crumb: crumb.crumb,
    ...(crumb.keyword ? { crumbKeyword: crumb.keyword } : {}),
    start: 0,
    end: 0,
    signatureEnd: 0,
  });
  const chain = scope.crumbs.map((crumb) => ({ definition: definition(crumb), ...(scope.provisional ? { provisional: true } : {}) }));
  return { definition: chain[chain.length - 1].definition, side: 'after', chain, ...(scope.provisional ? { provisional: true } : {}) };
}

/**
 * The tab's symbol link marks in a diff (components/ChangesDiff.tsx `SYMBOL_LINK_CSS`): a name under the pointer that
 * goes somewhere has a dotted underline; ⌘ or Ctrl held underlines every such name, dotted, and the one under the
 * pointer solid. The other uses of the name under the pointer are tinted (`SymbolPeekLayer`). With "Inline
 * explanations" off, the rows the notes fill close.
 */
const HUNK_CSS = `[data-symbol-target] { border-radius: 2px; }
[data-symbol-target]:hover { text-decoration: underline dotted 1px color-mix(in srgb, var(--ring, currentColor) 70%, transparent); text-underline-offset: 3px; }
:host([data-symbol-reveal]) [data-symbol-target] { text-decoration: underline dotted 1px color-mix(in srgb, var(--ring, currentColor) 70%, transparent); text-underline-offset: 3px; cursor: pointer; }
:host([data-symbol-reveal]) [data-symbol-target]:hover { text-decoration: underline solid 1px var(--ring, currentColor); }
:host([data-notes-off]) [data-line-annotation], :host([data-notes-off]) [data-gutter-buffer="annotation"] { display: none; }
${SYMBOL_USES_CSS}
@media (pointer: coarse) { [data-symbol-target] { text-decoration: underline dotted 1px color-mix(in srgb, currentColor 50%, transparent); text-underline-offset: 3px; } }`;
let hunkSheetCache: CSSStyleSheet | undefined;
function hunkSheet(): CSSStyleSheet {
  if (!hunkSheetCache) {
    hunkSheetCache = new CSSStyleSheet();
    hunkSheetCache.replaceSync(HUNK_CSS);
  }
  return hunkSheetCache;
}

/** Wraps each linked name in its row's text in a span that carries its target; a name whose row is not there is left. */
function markSymbols(root: ShadowRoot, symbols: readonly SnapshotSymbol[]) {
  for (const symbol of symbols) {
    const row = root.querySelector<HTMLElement>(
      symbol.side === 'before'
        ? `[data-line="${symbol.line}"][data-line-type=change-deletion]`
        : `[data-line="${symbol.line}"]:not([data-line-type=change-deletion])`
    );
    if (!row) continue;
    const range = textRange(row, symbol.start, symbol.end);
    if (!range) continue;
    const span = document.createElement('span');
    span.dataset.symbolTarget = symbol.target;
    if (symbol.id) span.dataset.symbolId = symbol.id;
    span.appendChild(range.extractContents());
    range.insertNode(span);
  }
}

/** The DOM range of columns `start` to `end` of an element's text. */
function textRange(element: HTMLElement, start: number, end: number): Range | undefined {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (!started && start < offset + length) {
      range.setStart(node, start - offset);
      started = true;
    }
    if (started && end <= offset + length) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset += length;
  }
  return undefined;
}

// ── Symbol peek: a linked name's uses, where it is defined, and the sections that change it ─────────────────────────

/** How long a name is under the pointer before its peek opens, and how long the peek stays once the pointer leaves. */
const PEEK_DELAY_MS = 350;
const PEEK_LINGER_MS = 250;
/** The definition's rows a peek shows. */
const PEEK_ROWS = 8;

interface Peek {
  /** The name as the code writes it. */
  name: string;
  target: string;
  /** The symbol's review item id, when the export has it: the file outlines that list it. */
  id?: string;
  /** The name's element and where it was when the peek opened. */
  anchor: HTMLElement;
  rect: DOMRect;
}

/** Where an in-page symbol target goes: its section and line; undefined for its lines on GitHub. */
function inPageTarget(target: string): (CodeLine & { section: number }) | undefined {
  if (!target.startsWith('#')) return undefined;
  const pairs = parseReaderFragment(target);
  const section = Number(pairs.get('s'));
  const line = fragmentLine(pairs);
  return Number.isSafeInteger(section) && section >= 1 && line ? { ...line, section } : undefined;
}

/** A GitHub blob target's file and lines, as its link names them. */
function githubPlace(target: string): { repo: string; path: string; lines: string } | undefined {
  const blob = GITHUB_BLOB.exec(target);
  if (!blob) return undefined;
  try {
    const url = new URL(target);
    const path = url.pathname.split('/').slice(5).map(decodeURIComponent).join('/');
    return { repo: blob[1], path, lines: url.hash.slice(1).replace(/L/g, '').replace('-', '–') };
  } catch {
    return undefined;
  }
}

/**
 * A linked name in the code under the pointer (components/DiffSymbolLinks.tsx underlines it in the tab): its other uses
 * in the section's code are tinted, and after a moment a peek opens beside it with its definition's first rows (when
 * this page shows them), the way to go there, and the sections that change it. ⌘-click and a tap still go straight
 * there. The peek stays while the pointer is on it; Escape or a scroll closes it.
 */
function SymbolPeekLayer({ snapshot, styles, children }: { snapshot: ExplanationSnapshot; styles?: string[]; children: ReactNode }) {
  const [peek, setPeek] = useState<Peek>();
  const timers = useRef<{ show?: number; hide?: number }>({});
  // This layer's tint of a name's uses (lib/symbol-uses.ts).
  const [owner] = useState(() => ({}));
  const unmark = useCallback(() => clearSymbolUses(owner), [owner]);
  const close = useCallback(() => {
    clearTimeout(timers.current.show);
    clearTimeout(timers.current.hide);
    setPeek(undefined);
  }, []);
  const linger = useCallback(() => {
    clearTimeout(timers.current.hide);
    timers.current.hide = window.setTimeout(() => setPeek(undefined), PEEK_LINGER_MS);
  }, []);
  const hover = useMemo<SymbolHover>(
    () => ({
      enter: (name) => {
        clearTimeout(timers.current.show);
        clearTimeout(timers.current.hide);
        const target = name.dataset.symbolTarget ?? '';
        // The peek first: the tint is an extra, and a browser without highlights has none.
        timers.current.show = window.setTimeout(
          () => setPeek({ name: name.textContent, target, ...(name.dataset.symbolId ? { id: name.dataset.symbolId } : {}), anchor: name, rect: name.getBoundingClientRect() }),
          PEEK_DELAY_MS
        );
        if (highlightsSupported()) paintSymbolUses(owner, sectionUses(name, target));
      },
      leave: () => {
        clearTimeout(timers.current.show);
        unmark();
        linger();
      },
    }),
    [owner, unmark, linger]
  );
  useEffect(() => {
    if (!peek) return;
    const key = (event: KeyboardEvent) => event.key === 'Escape' && close();
    // The peek is placed by the name: once anything moves the name (the document, or a hunk scrolled sideways in its
    // shadow root, whose scrolls never reach the document), it closes.
    let frame = 0;
    const watch = () => {
      const rect = peek.anchor.getBoundingClientRect();
      if (!peek.anchor.isConnected || Math.abs(rect.top - peek.rect.top) > 2 || Math.abs(rect.left - peek.rect.left) > 2) close();
      else frame = requestAnimationFrame(watch);
    };
    frame = requestAnimationFrame(watch);
    window.addEventListener('keydown', key);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', key);
    };
  }, [peek, close]);
  useEffect(
    () => () => {
      clearTimeout(timers.current.show);
      clearTimeout(timers.current.hide);
    },
    []
  );
  return (
    <SymbolHoverContext.Provider value={hover}>
      {children}
      {peek && (
        <SymbolPeekCard
          peek={peek}
          sections={snapshot.sections}
          repos={[...new Set(snapshot.meta.prs.map((pr) => pr.repo))]}
          styles={styles}
          onStay={() => clearTimeout(timers.current.hide)}
          onLeave={linger}
          onClose={close}
        />
      )}
    </SymbolHoverContext.Provider>
  );
}

/**
 * The uses of a linked name in its section's code, as the tab's diffs find them (lib/symbol-uses.ts): each name with the
 * same target, at most MAX_SYMBOL_USES. Found once per hover, from the names the export already marked.
 */
function sectionUses(name: HTMLElement, target: string): Range[] {
  const root = name.getRootNode();
  const host = root instanceof ShadowRoot ? root.host : undefined;
  const scope = host?.closest('[data-snapshot-section]') ?? document;
  // Hunk by hunk: the search stops at the limit, however many names the section has.
  return symbolUses(
    scope.querySelectorAll('[data-snapshot-hunk]'),
    (hunk) =>
      [...(hunk.shadowRoot?.querySelectorAll<HTMLElement>('[data-symbol-target]') ?? [])].map((use) => ({
        key: use.dataset.symbolTarget ?? '',
        range: () => {
          const range = document.createRange();
          range.selectNodeContents(use);
          return range;
        },
      })),
    target
  );
}

function SymbolPeekCard({
  peek,
  sections,
  repos,
  styles,
  onStay,
  onLeave,
  onClose,
}: {
  peek: Peek;
  sections: readonly SnapshotSection[];
  /** The export's repositories. */
  repos: readonly string[];
  styles?: string[];
  onStay: () => void;
  onLeave: () => void;
  onClose: () => void;
}) {
  const jump = useContext(SymbolJumpContext);
  const place = inPageTarget(peek.target);
  const github = place ? undefined : githubPlace(peek.target);
  const section = place && sections[place.section - 1];
  const changes = useMemo(
    () => {
      // Section files are named by their path in their repository, as in-page targets are. A GitHub target's path is
      // its repository's: it names a section file only when that is the export's one repository.
      const path = place ? place.filePath : github && repos.length === 1 && repos[0] === github.repo ? github.path : undefined;
      return symbolChanges(sections, path, peek.id);
    },
    [repos, sections, place, github, peek.id]
  );
  // Below the name, or above it when the window has no room below; never past the window's sides.
  const width = Math.min(560, window.innerWidth - 24);
  const left = Math.max(12, Math.min(peek.rect.left, window.innerWidth - width - 12));
  const below = window.innerHeight - peek.rect.bottom > 300 || peek.rect.top < 300;
  const position: CSSProperties = below ? { top: peek.rect.bottom + 6, left, width } : { bottom: window.innerHeight - peek.rect.top + 6, left, width };
  const go = (target: string) => {
    onClose();
    jump(target);
  };
  return (
    <aside
      className="snapshot-peek"
      style={position}
      aria-label={`Definition of ${peek.name}`}
      data-snapshot-peek=""
      onPointerEnter={onStay}
      onPointerLeave={onLeave}
    >
      <div className="snapshot-peek-heading">
        <code className="snapshot-peek-name">{peek.name}</code>
        <span className="snapshot-peek-where">
          {place ? `${place.filePath}:${place.startLine}` : github ? `${github.path}:${github.lines}` : ''}
        </span>
      </div>
      {place && <PeekPreview place={place} styles={styles} />}
      <div className="snapshot-peek-actions">
        {place ? (
          <button type="button" className="snapshot-peek-go" onClick={() => go(peek.target)} data-peek-go="">
            Go to definition
            <span className="snapshot-peek-meta">
              Section {place.section}
              {section ? ` · ${section.title}` : ''}
            </span>
          </button>
        ) : (
          <a className="snapshot-peek-go" href={peek.target} target="_blank" rel="noopener noreferrer" data-peek-go="">
            Open on GitHub <ExternalLink size={12} aria-hidden="true" />
            <span className="snapshot-peek-meta">Not in this explanation</span>
          </a>
        )}
        {changes.length > 0 && (
          <span className="snapshot-peek-changes" data-peek-changes="">
            Changed in
            {changes.map((change) => (
              <button key={change.section} type="button" onClick={() => go(snapshotLineHref(change.section, change.path, change.side, change.line))}>
                Section {change.section}
              </button>
            ))}
          </span>
        )}
      </div>
    </aside>
  );
}

/**
 * The definition's first rows as the page draws them: copied from the hunk that shows them, with its gutter, into a
 * shadow root with the same stylesheets. Nothing when the page does not show the line.
 */
function PeekPreview({ place, styles }: { place: CodeLine & { section: number }; styles?: string[] }) {
  const sheets = useStyleSheets(styles);
  const host = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const found = previewRows(place);
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [...sheets, hunkSheet()];
    root.replaceChildren(...(found ? [found.copy] : []));
    if (found) element.setAttribute('style', found.style);
    setShown(!!found);
  }, [place.section, place.filePath, place.side, place.startLine, sheets]);
  return <div ref={host} className="snapshot-peek-code" hidden={!shown} data-peek-preview={shown || undefined} />;
}

function previewRows(place: CodeLine & { section: number }): { copy: HTMLElement; style: string } | undefined {
  const selector =
    place.side === 'before'
      ? `[data-line="${place.startLine}"][data-line-type=change-deletion], [data-alt-line="${place.startLine}"][data-line-type=context]`
      : `[data-line="${place.startLine}"]:not([data-line-type=change-deletion])`;
  const files = [...document.querySelectorAll<HTMLElement>(`[data-snapshot-section="${place.section}"] [data-snapshot-file]`)].filter(
    (file) => file.dataset.snapshotFile === place.filePath
  );
  for (const file of files)
    for (const host of file.querySelectorAll<HTMLElement>('[data-snapshot-hunk]')) {
      const root = host.shadowRoot;
      const first = root?.querySelector<HTMLElement>(selector);
      const pre = root?.querySelector('pre');
      const code = pre?.querySelector('code');
      const gutter = code?.querySelector<HTMLElement>(':scope > [data-gutter]');
      const content = code?.querySelector<HTMLElement>(':scope > [data-content]');
      if (!first || !pre || !code || !gutter || !content) continue;
      // The definition's own side: an old line's rows skip what was added, a new line's what was removed.
      const skip = place.side === 'before' ? 'change-addition' : 'change-deletion';
      const rows: HTMLElement[] = [];
      for (let row: Element | null = first; row && rows.length < PEEK_ROWS; row = row.nextElementSibling)
        if (row instanceof HTMLElement && row.dataset.lineIndex !== undefined && row.dataset.lineType !== skip) rows.push(row);
      const numbers = rows.map((row) => gutter.querySelector(`:scope > [data-line-index="${CSS.escape(row.dataset.lineIndex ?? '')}"]`));
      if (numbers.some((number) => !number)) continue;
      const column = (from: HTMLElement, cells: Element[]) => {
        const copy = from.cloneNode(false) as HTMLElement;
        copy.style.gridRow = `span ${cells.length}`;
        copy.append(...cells.map((cell) => cell.cloneNode(true)));
        return copy;
      };
      const codeCopy = code.cloneNode(false) as HTMLElement;
      codeCopy.append(column(gutter, numbers as Element[]), column(content, rows));
      const copy = pre.cloneNode(false) as HTMLElement;
      copy.append(codeCopy);
      for (const mark of copy.querySelectorAll('[data-here]')) {
        mark.removeAttribute('data-here');
        mark.removeAttribute('data-here-part');
      }
      return { copy, style: host.getAttribute('style') ?? '' };
    }
  return undefined;
}
