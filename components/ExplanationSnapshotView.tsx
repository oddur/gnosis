import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Moon, Sun } from 'lucide-react';
import { Markdown } from './Markdown';
import { ExplanationOpenPoints } from './ExplanationOpenPoints';
import { DiagramStack } from './ExplanationDiagrams';
import { D2Diagram } from './D2Diagram';
import { MechanismDiagram } from './MechanismDiagram';
import { DiffFileHeader } from './DiffFileHeader';
import { HeaderRow } from './DiffHunkHeader';
import { ExplanationSplit } from './ExplanationSplit';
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
import { createColumnLayout, type ColumnLayout } from '../lib/explanation-column-layout';
import { isReaderKey, navHandBack, navJump, navScrolled, navStart, navStep, type ReaderNav } from '../lib/reader-navigation';
import { hunkRange, type DiffRow } from '../lib/diff-gaps';
import { snapshotSanitizer } from '../lib/snapshot-sanitize';
import { formatReaderFragment, holdsPlace, parseReaderFragment, sectionCloser, type ExplanationSnapshot, type SnapshotDiagram, type SnapshotExcerpt, type SnapshotFile, type SnapshotHunk, type SnapshotSection } from '../lib/explanation-snapshot';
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
const navDebug = { index: 0, source: 'scroll' as ReaderNav['source'], keys: [] as { key: string; from: number; source: string; scrollTop: number }[] };
function noteNav(nav: ReaderNav) {
  navDebug.index = nav.index;
  navDebug.source = nav.source;
  (window as unknown as { __readerNav?: typeof navDebug }).__readerNav = navDebug;
}
function noteKey(key: string, nav: ReaderNav, scrollTop: number) {
  navDebug.keys = [...navDebug.keys.slice(-9), { key, from: nav.index, source: nav.source, scrollTop: Math.round(scrollTop) }];
  noteNav(nav);
}

/** The section in the URL fragment (`#s=3`); 0 is the overview. */
const fragmentSection = () => {
  const value = Number(parseReaderFragment(window.location.hash).get('s'));
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};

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
  }));

const shortSha = (sha?: string) => sha?.slice(0, 7);
/** An outline row's note, as the tab's says it without viewed files: its files, where its code is, or no code. */
const outlineMeta = (section: SnapshotSection) =>
  section.files.length
    ? `${section.files.length} ${section.files.length === 1 ? 'file' : 'files'}`
    : section.shownIn?.length
      ? `Code in ${section.shownIn.length === 1 ? 'section' : 'sections'} ${section.shownIn.join(', ')}`
      : 'No code';
/** A plain page outline, for a file the snapshot has no icon for. */
const PLAIN_FILE: FileIcon = {
  name: 'file',
  light: '',
  dark: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#9aa4b2" stroke-width="1.2"><path d="M4 1.5h5.5L13 5v9.5H4z"/><path d="M9.5 1.5V5H13"/></svg>')}`,
};

export function ExplanationSnapshotView({ snapshot }: { snapshot: ExplanationSnapshot }) {
  const [theme, toggleTheme, followsSystem] = useTheme();
  const desktop = useMedia(DESKTOP);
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
  // The section the reader is at, as the tab keeps it (lib/reader-navigation.ts): navigations set it and step from it;
  // only the reader's own scrolling hands it back to the page's position.
  const [current, setCurrent] = useState(first);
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
      setNav(navJump(index));
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'start', behavior: reduced || instant ? 'auto' : 'smooth' });
      if (focus) target.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
      if (updateUrl) {
        const pairs = parseReaderFragment(window.location.hash);
        pairs.set('s', String(index));
        history.replaceState(null, '', `#${formatReaderFragment(pairs)}`);
      }
    },
    [first, last, setNav]
  );
  // The section the page is at: the last whose top has passed the header.
  const reading = useCallback(() => {
    const items = [...(main.current?.querySelectorAll<HTMLElement>('[data-snapshot-section]') ?? [])];
    // 80px into the document, as the tab reads its section (components/ExplanationReader.tsx `trackReading`).
    // A phone scrolls the page, and the document's top passes above the window's.
    const line = Math.max(0, main.current?.getBoundingClientRect().top ?? 0) + 80;
    let at = first;
    for (const item of items) if (item.getBoundingClientRect().top <= line) at = Number(item.dataset.snapshotSection);
    return at;
  }, [first]);
  // Open at the fragment's section, and follow it when the fragment changes.
  useEffect(() => {
    let follow: (() => void) | undefined;
    const open = () => {
      const index = fragmentSection();
      if (index === undefined) return;
      go(index, { focus: false, updateUrl: false, instant: true });
      // Diagrams and code above the section take their height as they mount: keep the section in place until the
      // page stops growing, the reader scrolls, or anything else moves the page from where this put it.
      follow?.();
      const page = main.current;
      if (!page) return;
      const scroller = page.scrollHeight > page.clientHeight ? page : (document.scrollingElement ?? page);
      let held: number | undefined;
      const place = () => {
        sectionElement(index)?.scrollIntoView({ block: 'start' });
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
    // Keys scroll the document from the start, as they would scroll a page: it takes focus when nothing else has it.
    if (document.activeElement === document.body || !document.activeElement) main.current?.focus({ preventScroll: true });
    document.documentElement.dataset.snapshotReady = '';
    window.addEventListener('hashchange', open);
    return () => {
      follow?.();
      window.removeEventListener('hashchange', open);
    };
  }, [go]);
  // J and K: next and previous section.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable=""], [contenteditable=true], [role=dialog]')) return;
      const key = event.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      event.preventDefault();
      document.documentElement.dataset.readerKey = key;
      noteKey(key, nav.current, main.current?.scrollTop ?? 0);
      go(navStep(nav.current, key === 'j' ? 1 : -1, first, last).index);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [go, first, last]);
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
  const termSource = useMemo<TermSource>(() => {
    const byId = new Map(sections.map((section, index) => [section.id, { index: index + 1, title: section.title }]));
    return { terms: snapshot.terms ?? {}, section: (id) => byId.get(id), openSection: (index) => go(index) };
  }, [snapshot.terms, sections, go]);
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
  return (
    <DiagramSourceContext.Provider value={sources}>
      <FileIconContext.Provider value={icons}>
      <TermContext.Provider value={termSource}>
        {palette && <style>{palette}</style>}
        <div className="snapshot-reader explanation-reader" data-theme={theme} data-code={meta.code}>
          <header className="snapshot-header">
            <div className="snapshot-header-text">
              <p className="snapshot-eyebrow">
                <span>{meta.repo}</span>
                {meta.scope === 'stack' ? (
                  <span>Stack of {meta.prs.length} PRs</span>
                ) : (
                  <span>PR #{meta.prs[0]?.number}</span>
                )}
                {meta.headSha && (
                  <span>
                    Commit <code title={meta.headSha}>{shortSha(meta.headSha)}</code>
                  </span>
                )}
                <time dateTime={generated}>{new Date(generated).toLocaleDateString(undefined, { dateStyle: 'medium' })}</time>
              </p>
              <h1 className="snapshot-title">{meta.title}</h1>
            </div>
            <div className="snapshot-header-actions">
              {discuss && (
                <a className="snapshot-discuss" href={discuss} target="_blank" rel="noopener noreferrer">
                  Discuss on the PR <span aria-hidden="true">→</span>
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
          <nav className="snapshot-keys" aria-label="Sections">
            <button type="button" className="snapshot-icon-button" onClick={() => go(current - 1)} disabled={current <= first} aria-label="Previous section" title="Previous section (K)">
              <ArrowUp size={16} aria-hidden="true" />
            </button>
            <span className="snapshot-position" aria-live="off">
              {current === 0 ? 'Overview' : `Section ${current} of ${last}`}
            </span>
            <button type="button" className="snapshot-icon-button" onClick={() => go(current + 1)} disabled={current >= last} aria-label="Next section" title="Next section (J)">
              <ArrowDown size={16} aria-hidden="true" />
            </button>
          </nav>
          <ExplanationSplit>
            <main ref={documentRef} className="explanation-document snapshot-document" data-diff-scroller="" aria-label="Explanation" tabIndex={0}>
              {snapshot.overview && (
                // The tab's overview (components/ExplanationReader.tsx): the summary in the prose column, the route
                // through the explanation in the code column, and the overview's diagrams under both.
                <section
                  className="explanation-introduction snapshot-overview"
                  data-snapshot-section="0"
                  data-has-outline={sections.length > 1 || undefined}
                  aria-labelledby={`${outlineId}-overview`}
                >
                  <div className="explanation-introduction-text snapshot-prose">
                    <h2 id={`${outlineId}-overview`} tabIndex={-1}>
                      Change overview
                    </h2>
                    <Markdown className="reading-prose">{termMarkdown(snapshot.overview.summary, snapshot.terms)}</Markdown>
                    <ExplanationOpenPoints points={snapshot.openPoints} />
                    {snapshot.verification && <p className="explanation-verification">{snapshot.verification}</p>}
                  </div>
                  {snapshot.overview.diagrams.length > 0 && (
                    <div className="explanation-overview-diagrams">
                      {desktop ? (
                        <DiagramStack places={[{ placeId: 'overview', diagrams: asDiagrams(snapshot.overview.diagrams) }]} variant="overview" />
                      ) : (
                        <details className="snapshot-fold">
                          <summary>
                            Show {snapshot.overview.diagrams.length} {snapshot.overview.diagrams.length === 1 ? 'diagram' : 'diagrams'}
                          </summary>
                          <div className="snapshot-aside">
                            <DiagramStack places={[{ placeId: 'overview', diagrams: asDiagrams(snapshot.overview.diagrams) }]} variant="overview" />
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                  {sections.length > 1 && (
                    <div className="explanation-overview-aside">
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
                              >
                                <span className="explanation-outline-index">{index + 1}</span>
                                <span className="explanation-outline-title">{section.title}</span>
                                <span className="explanation-outline-meta">{outlineMeta(section)}</span>
                              </a>
                            </li>
                          ))}
                        </ol>
                      </nav>
                    </div>
                  )}
                </section>
              )}
              {sections.map((section, index) => (
                <SnapshotSectionView
                  key={section.id}
                  section={section}
                  index={index + 1}
                  desktop={desktop}
                  layout={layout}
                  code={meta.code}
                  styles={snapshot.codeTheme?.styles}
                  codeTheme={snapshot.codeTheme?.name}
                  terms={snapshot.terms}
                  // One section has no overview: the note and open points close its prose, as in the tab.
                  {...sectionCloser(snapshot, index)}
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
      </TermContext.Provider>
      </FileIconContext.Provider>
    </DiagramSourceContext.Provider>
  );
}

function SnapshotSectionView({
  section,
  index,
  desktop,
  layout,
  code,
  styles,
  codeTheme,
  terms,
  note,
  openPoints,
}: {
  note?: string;
  openPoints?: string[];
  section: SnapshotSection;
  index: number;
  desktop: boolean;
  layout: ColumnLayout;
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
  // A linked diagram node or walkthrough step lands on its line in this section's code.
  const findLine = useCallback(
    (link: { filePath: string; startLine: number }) => {
      const files = [...(codeRef.current?.querySelectorAll<HTMLElement>('[data-snapshot-file]') ?? [])].filter(
        (file) => file.dataset.snapshotFile === link.filePath
      );
      for (const file of files)
        for (const host of file.querySelectorAll<HTMLElement>('[data-snapshot-hunk]')) {
          const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-line="${link.startLine}"]:not([data-line-type=change-deletion])`);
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
    (link: { filePath: string; startLine: number }) => {
      setOpen(true);
      requestAnimationFrame(() => {
        const row = findLine(link);
        if (!row) return;
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        markHere([row]);
      });
    },
    [findLine]
  );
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
  const hasAside = diagrams.length > 0 || section.files.length > 0;
  const aside = hasAside && (
    <>
      {diagrams.length > 0 && (
        <DiagramStack
          places={[{ placeId: section.id, diagrams }]}
          variant="section"
          canShowCode={canShow && ((link: DiagramLink) => covers(link))}
          onShowCode={canShow && showCode}
        />
      )}
      {section.files.map((file, i) => (
        <SnapshotFileView key={`${file.path}:${i}`} file={file} styles={styles} codeTheme={codeTheme} />
      ))}
      {!section.files.length && !!section.shownIn?.length && (
        <p className="slide-meta">
          The code for this section is shown in {section.shownIn.length === 1 ? 'section' : 'sections'} {section.shownIn.join(', ')}.
        </p>
      )}
    </>
  );
  const parts = [diagrams.length && `${diagrams.length} ${diagrams.length === 1 ? 'diagram' : 'diagrams'}`, section.files.length && `${section.files.length} ${section.files.length === 1 ? 'file' : 'files'}`].filter(Boolean);
  return (
    <section
      className="explanation-section snapshot-section"
      data-snapshot-section={index}
      data-has-code={hasAside || undefined}
      aria-labelledby={titleId}
    >
      <div ref={column} className="explanation-column explanation-section-text snapshot-prose">
        <p className="snapshot-section-index">Section {index}</p>
        <h2 id={titleId} tabIndex={-1}>
          {section.title}
        </h2>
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
        {section.mechanism && (
          <MechanismDiagram scene={section.mechanism} canShowCode={canShow && ((source) => covers(source))} onShowCode={canShow && showCode} />
        )}
        {section.d2 && (
          <D2Diagram diagram={section.d2.spec} title={section.title} canShowCode={canShow && ((source) => covers(source))} onShowCode={canShow && showCode} />
        )}
        <ExplanationOpenPoints points={openPoints} />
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
      </div>
      {hasAside && (
        <div ref={column} className="explanation-column explanation-section-code" role="region" aria-label={`Diagrams and code for ${section.title}`}>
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
function SnapshotFileView({ file, styles, codeTheme }: { file: SnapshotFile; styles?: string[]; codeTheme?: string }) {
  const sheets = useStyleSheets(styles);
  const width = `${Math.max(3, String(Math.max(...file.hunks.map((h) => h.newStart + h.newLines), 1)).length)}ch`;
  const pins = usePinnedHeaders();
  return (
    <div ref={pins} className="review-file-group snapshot-file" data-snapshot-file={file.path} data-code-theme={codeTheme}>
      <DiffFileHeader path={file.path} previousPath={file.previousPath} status={file.status} additions={file.additions} deletions={file.deletions} countsLabel="in this section" />
      <div className="changes-diff snapshot-diff" style={{ '--diff-number-width': width } as CSSProperties}>
        {file.hunks.map((hunk, i) => {
          const previous = file.hunks[Math.max(0, i - 1)];
          const skipped = i > 0 ? hunk.newStart - (previous.newStart + previous.newLines) : file.status === 'added' ? 0 : hunk.newStart - 1;
          return (
            <div key={i} className="diff-hunk snapshot-hunk">
              <HunkHeader hunk={hunk} hidden={skipped} />
              <SnapshotHunkView html={hunk.html} sheets={sheets} width={width} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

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
function HunkHeader({ hunk, hidden }: { hunk: SnapshotHunk; hidden: number }) {
  const rows = hunkRows(hunk);
  const label = hidden > 0 ? `${hidden.toLocaleString()} ${hidden === 1 ? 'line' : 'lines'} hidden` : 'Hunk';
  return (
    <div className="diff-gap" role="group" aria-label={label} data-hunk-header="" data-snapshot-gap={hidden || undefined}>
      <HeaderRow
        controls={hidden > 0 ? <span className="diff-gap-count">{label}</span> : undefined}
        range={rows ? hunkRange({ oldStart: hunk.oldStart, newStart: hunk.newStart, rows }) : undefined}
        counts={hunk.added !== undefined && hunk.deleted !== undefined ? { added: hunk.added, deleted: hunk.deleted } : undefined}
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
              <SnapshotHunkView html={hunk.html} sheets={sheets} width={width} />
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

/** A hunk's sanitized HTML in its own shadow root: Pierre's markup with Pierre's styles, as the tab draws it. */
function SnapshotHunkView({ html, sheets, width }: { html: string; sheets: CSSStyleSheet[]; width: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = sheets;
    root.innerHTML = snapshotSanitizer().diff(html);
  }, [html, sheets]);
  return <div ref={host} data-snapshot-hunk="" style={{ ...DIFF_HOST_STYLE, '--diffs-min-number-column-width': width } as CSSProperties} />;
}
