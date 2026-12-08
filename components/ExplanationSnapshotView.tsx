import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Moon, Sun } from 'lucide-react';
import { Markdown } from './Markdown';
import { ExplanationOpenPoints } from './ExplanationOpenPoints';
import { DiagramStack } from './ExplanationDiagrams';
import { D2Diagram } from './D2Diagram';
import { MechanismDiagram } from './MechanismDiagram';
import { DiffFileHeader } from './DiffFileHeader';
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
import { snapshotSanitizer } from '../lib/snapshot-sanitize';
import { formatReaderFragment, parseReaderFragment, sectionCloser, type ExplanationSnapshot, type SnapshotDiagram, type SnapshotExcerpt, type SnapshotFile, type SnapshotSection } from '../lib/explanation-snapshot';
import type { DiagramLink, ExplanationDiagram } from '../lib/explanation-diagrams';
import type { D2Render } from '../lib/d2';

/**
 * An explanation snapshot, read-only (lib/explanation-snapshot.ts): the exported file's page (src/explanation-reader.tsx).
 * It is made of the Explanation tab's own parts — Markdown prose with its terms, the diagram stack, D2 walkthroughs,
 * mechanisms and the shared diff file header — fed from the snapshot through DiagramSourceContext instead of the
 * renderer and IPC. Diffs are Pierre's own pre-rendered hunks, sanitized, in a shadow root with Pierre's stylesheets.
 * There is no Ask, review, chat or editing, and the page loads nothing.
 */

const SITE = 'https://gnosis.to';
const DESKTOP = '(min-width: 960px)';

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
  const [current, setCurrent] = useState(first);
  /**
   * The section a jump is taking the page to, until its scroll ends or the reader scrolls: J and K step from it, so a
   * key pressed while a smooth scroll is still on its way goes on from where that jump goes, not from the page's
   * position mid-scroll.
   */
  const heading = useRef<number | undefined>(undefined);
  const sectionElement = (index: number) => main.current?.querySelector<HTMLElement>(`[data-snapshot-section="${index}"]`);
  const go = useCallback(
    (requested: number, { focus = true, updateUrl = true }: { focus?: boolean; updateUrl?: boolean } = {}) => {
      const index = Math.max(first, Math.min(last, requested));
      const target = sectionElement(index);
      if (!target) return;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      heading.current = index;
      target.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
      if (focus) target.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
      setCurrent(index);
      if (updateUrl) {
        const pairs = parseReaderFragment(window.location.hash);
        pairs.set('s', String(index));
        history.replaceState(null, '', `#${formatReaderFragment(pairs)}`);
      }
      document.documentElement.dataset.readerSection = String(index);
    },
    [first, last]
  );
  // The section the page is at: the last whose top has passed the header.
  const reading = useCallback(() => {
    const items = [...(main.current?.querySelectorAll<HTMLElement>('[data-snapshot-section]') ?? [])];
    const line = 96;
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
      go(index, { focus: false, updateUrl: false });
      // Diagrams and code above the section take their height as they mount: keep the section in place until the
      // page stops growing or the reader scrolls.
      follow?.();
      const page = main.current;
      if (!page) return;
      const observer = new ResizeObserver(() => sectionElement(index)?.scrollIntoView({ block: 'start' }));
      const stop = () => {
        observer.disconnect();
        window.removeEventListener('wheel', stop);
        window.removeEventListener('keydown', stop);
        window.removeEventListener('pointerdown', stop);
        window.removeEventListener('touchstart', stop);
        clearTimeout(timer);
      };
      const timer = setTimeout(stop, 3000);
      observer.observe(page);
      for (const event of ['wheel', 'keydown', 'pointerdown', 'touchstart']) window.addEventListener(event, stop, { passive: true });
      follow = stop;
    };
    open();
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
      go((heading.current ?? reading()) + (key === 'j' ? 1 : -1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [go, reading]);
  useEffect(() => {
    let frame = 0;
    // While a jump scrolls, the section shown is where it goes; the page's position takes over when it ends.
    const scroll = () => {
      if (heading.current !== undefined) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setCurrent(reading()));
    };
    const arrived = () => {
      heading.current = undefined;
      scroll();
    };
    // The reader scrolling on their own ends a jump's hold.
    const own = () => {
      heading.current = undefined;
    };
    window.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('scrollend', arrived, { passive: true });
    for (const event of ['wheel', 'touchstart', 'pointerdown'] as const) window.addEventListener(event, own, { passive: true });
    return () => {
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('scrollend', arrived);
      for (const event of ['wheel', 'touchstart', 'pointerdown'] as const) window.removeEventListener(event, own);
      cancelAnimationFrame(frame);
    };
  }, [reading]);
  const termSource = useMemo<TermSource>(() => {
    const byId = new Map(sections.map((section, index) => [section.id, { index: index + 1, title: section.title }]));
    return { terms: snapshot.terms ?? {}, section: (id) => byId.get(id), openSection: (index) => go(index) };
  }, [snapshot.terms, sections, go]);
  const palette = snapshot.codeTheme?.palette ? codePaletteCSS(snapshot.codeTheme.name, snapshot.codeTheme.palette) : '';
  const discuss = meta.prs[0]?.url;
  const generated = meta.generatedAt ?? meta.exportedAt;
  const outlineId = useId();
  return (
    <DiagramSourceContext.Provider value={sources}>
      <FileIconContext.Provider value={icons}>
      <TermContext.Provider value={termSource}>
        {palette && <style>{palette}</style>}
        <div className="snapshot-reader" data-theme={theme} data-code={meta.code}>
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
          <main ref={main} className="snapshot-document" aria-label="Explanation">
            {snapshot.overview && (
              <section className="snapshot-section snapshot-overview" data-snapshot-section="0" aria-labelledby={`${outlineId}-overview`}>
                <div className="snapshot-prose">
                  <h2 id={`${outlineId}-overview`} tabIndex={-1}>
                    Change overview
                  </h2>
                  <Markdown className="reading-prose">{termMarkdown(snapshot.overview.summary, snapshot.terms)}</Markdown>
                  <ExplanationOpenPoints points={snapshot.openPoints} />
                  {snapshot.verification && <p className="explanation-verification">{snapshot.verification}</p>}
                  {sections.length > 1 && (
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
                            </a>
                          </li>
                        ))}
                      </ol>
                    </nav>
                  )}
                </div>
                {snapshot.overview.diagrams.length > 0 &&
                  (desktop ? (
                    <div className="snapshot-aside">
                      <DiagramStack places={[{ placeId: 'overview', diagrams: asDiagrams(snapshot.overview.diagrams) }]} variant="overview" />
                    </div>
                  ) : (
                    <details className="snapshot-fold">
                      <summary>
                        Show {snapshot.overview.diagrams.length} {snapshot.overview.diagrams.length === 1 ? 'diagram' : 'diagrams'}
                      </summary>
                      <div className="snapshot-aside">
                        <DiagramStack places={[{ placeId: 'overview', diagrams: asDiagrams(snapshot.overview.diagrams) }]} variant="overview" />
                      </div>
                    </details>
                  ))}
              </section>
            )}
            {sections.map((section, index) => (
              <SnapshotSectionView
                key={section.id}
                section={section}
                index={index + 1}
                desktop={desktop}
                code={meta.code}
                styles={snapshot.codeTheme?.styles}
                codeTheme={snapshot.codeTheme?.name}
                terms={snapshot.terms}
                // One section has no overview: the note and open points close its prose, as in the tab.
                {...sectionCloser(snapshot, index)}
              />
            ))}
          </main>
          <footer className="snapshot-footer">
            <p>
              Read-only copy of a Gnosis explanation of {meta.scope === 'stack' ? 'a stack of PRs' : `PR #${meta.prs[0]?.number}`}
              {meta.headSha ? ` at ${shortSha(meta.headSha)}` : ''}. Exported {new Date(meta.exportedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}.
            </p>
            <a href={SITE} target="_blank" rel="noopener noreferrer">
              Made with Gnosis <ExternalLink size={12} aria-hidden="true" />
            </a>
          </footer>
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
  code: ExplanationSnapshot['meta']['code'];
  styles?: string[];
  codeTheme?: string;
  terms: ExplanationSnapshot['terms'];
}) {
  const codeRef = useRef<HTMLDivElement>(null);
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
    <section className="snapshot-section" data-snapshot-section={index} data-has-aside={hasAside || undefined} aria-labelledby={titleId}>
      <div className="snapshot-prose">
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
      {hasAside &&
        (desktop ? (
          <div ref={codeRef} className="snapshot-aside" role="region" aria-label={`Diagrams and code for ${section.title}`}>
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
        ))}
    </section>
  );
}

/** One file block: the shared file header, then each shown hunk, with the unchanged lines between them as a bar. */
function SnapshotFileView({ file, styles, codeTheme }: { file: SnapshotFile; styles?: string[]; codeTheme?: string }) {
  const sheets = useStyleSheets(styles);
  const width = `${Math.max(3, String(Math.max(...file.hunks.map((h) => h.newStart + h.newLines), 1)).length)}ch`;
  return (
    <div className="review-file-group snapshot-file" data-snapshot-file={file.path} data-code-theme={codeTheme}>
      <DiffFileHeader path={file.path} previousPath={file.previousPath} status={file.status} additions={file.additions} deletions={file.deletions} countsLabel="in this section" />
      <div className="changes-diff snapshot-diff" style={{ '--diff-number-width': width } as CSSProperties}>
        {file.hunks.map((hunk, i) => {
          const previous = file.hunks[Math.max(0, i - 1)];
          const skipped = i > 0 ? hunk.newStart - (previous.newStart + previous.newLines) : file.status === 'added' ? 0 : hunk.newStart - 1;
          return (
            <div key={i} className="snapshot-hunk">
              {skipped > 0 && <GapBar lines={skipped} />}
              <SnapshotHunkView html={hunk.html} sheets={sheets} width={width} />
            </div>
          );
        })}
      </div>
    </div>
  );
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

/** Unchanged lines the section leaves out. The file has no more of them, so the bar says so and does not expand. */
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
