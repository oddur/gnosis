import { Activity, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, FileCode2, GitPullRequest } from 'lucide-react';
import type { GuideStage, GuideStep } from '../lib/sample-guide';
import { parentLookup, sampleFiles, stackGuide as guide } from '../lib/stack-sample';
import { practiceReview } from '../lib/example-reviews';
import { DEFAULT_DIFF_APPEARANCE } from '../lib/review-diff';
import { sectionViewedState } from '../lib/section-viewed';
import { ReviewDraftBoundary } from '../lib/session-drafts';
import type { MarkdownLocation } from '../lib/markdown-review';
import type { Preferences, Slide } from '../lib/types';
import type { ChangesFileTarget } from '../src/pages/ReviewPage';
import { DiffStats } from './DiffStats';
import { ExplanationReader } from './ExplanationReader';
import { ReviewDiff } from './ReviewDiff';
import { SlideView } from './SlideView';
import { Button } from './ui/button';

const metadata = new Map(sampleFiles.map(file => [file.metadata.filename, file.metadata]));
const views = ['Overview', 'Explanation', 'Changes'] as const;

const notes = guide.slides.flatMap(slide => slide.inlineExplanations ?? []);
const lookup = { path: parentLookup.filePath, line: parentLookup.startLine };
const atLookup: MarkdownLocation = { start: lookup.line, end: lookup.line, side: 'after' };
const prompts = {
  1: ['Start with the problem', 'Why did the warning disappear? Open Explanation to find out.'],
  2: ['Compare the histories', 'P and S contain the same changes under different commit IDs.'],
  3: ['Follow the evidence', 'Select Parent commit P to inspect the lookup in Changes.'],
  4: ['Inspect the lookup', 'Show inline notes to see why the old commit ID matters.'],
  5: ['Keep your place', 'Read the note under line 89, then mark stack-ancestry.ts Viewed.'],
};

export default function StackSampleReview({ onDone, onNext, guideStart, onProgress, onSetup }: {
  onDone: () => void;
  onNext: () => void;
  guideStart?: GuideStep;
  onProgress?: (stage: GuideStage) => void;
  onSetup?: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const [stage, setStage] = useState<GuideStage>(guideStart ?? null);
  const advance = useCallback((next: GuideStage) => {
    setStage(next);
    onProgress?.(next);
  }, [onProgress]);
  const resumeCode = guideStart === 4 || guideStart === 5;
  const [view, setView] = useState<(typeof views)[number]>(resumeCode ? 'Changes' : guideStart === 1 ? 'Overview' : 'Explanation');
  const [path, setPath] = useState(resumeCode ? lookup.path : guide.slides[0].affectedFiles[0]);
  const [target, setTarget] = useState<MarkdownLocation | undefined>(resumeCode ? atLookup : undefined);
  const [showNotes, setShowNotes] = useState(guideStart === 5);
  const [section, setSection] = useState(0);
  const [layout, setLayout] = useState<Preferences['diffLayout']>('unified');
  const [appearance, setAppearance] = useState({ ...DEFAULT_DIFF_APPEARANCE, wrap: true });
  const [inline, setInline] = useState(true);
  const [checks, setChecks] = useState(new Set<string>());
  const [viewed, setViewed] = useState(new Set<string>());
  const activeTab = useRef<HTMLButtonElement>(null);
  const guideActions = useRef<HTMLDivElement>(null);
  const file = sampleFiles.find(entry => entry.metadata.filename === path) ?? sampleFiles[0];
  const complete = viewed.size === sampleFiles.length;
  const showFile = useCallback(({ path, line, side = 'after' }: Pick<ChangesFileTarget, 'path' | 'line' | 'side'>) => {
    setPath(path);
    setTarget(line ? { start: line, end: line, side } : undefined);
    setView('Changes');
    if (typeof stage === 'number' && path === lookup.path && line === lookup.line) {
      advance(showNotes ? 5 : 4);
    }
  }, [advance, stage, showNotes]);
  const openTab = (name: (typeof views)[number]) => {
    setView(name);
    if (name === 'Explanation' && stage === 1) advance(2);
  };
  // The graph loads asynchronously. Scroll the figure, then focus its linked node once wired.
  useEffect(() => {
    const host = root.current;
    if (!host || stage !== 3 || view !== 'Explanation') return;
    const figure = host.querySelector('[data-diagram-id="squash-history"]');
    figure?.scrollIntoView({ block: 'center' });
    if (!figure) return;
    const focusNode = () => {
      const node = figure.querySelector<SVGElement>('.dg-linked[data-node="P"]');
      if (node) node.focus({ preventScroll: true });
      return !!node;
    };
    if (focusNode()) return;
    const origin = document.activeElement;
    const observer = new MutationObserver(() => {
      if (document.activeElement !== origin || focusNode()) observer.disconnect();
    });
    observer.observe(figure, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-node'] });
    return () => observer.disconnect();
  }, [stage, view]);
  useEffect(() => {
    if (stage === 4 && showNotes && view === 'Changes' && path === lookup.path) advance(5);
    if (stage === 5 && viewed.has(lookup.path)) advance('complete');
  }, [advance, stage, viewed, showNotes, view, path]);
  const displayNotes = (enabled: boolean) => {
    setShowNotes(enabled);
    if (stage === 4 || stage === 5) {
      if (path === lookup.path) setTarget({ ...atLookup });
      if (!enabled) advance(4);
    }
  };
  const mark = (paths: string[], next: boolean) => setViewed(previous => {
    const updated = new Set(previous);
    for (const item of paths) {
      if (next) updated.add(item);
      else updated.delete(item);
    }
    return updated;
  });
  const toggleCheck = (key: string) => setChecks(previous => {
    const updated = new Set(previous);
    if (updated.has(key)) updated.delete(key);
    else updated.add(key);
    return updated;
  });
  const render = (slide: Slide, index: number, presentation: 'narrative' | 'code') => (
    <SlideView
      presentation={presentation} review={guide} slide={slide} slideNumber={index} totalSlides={guide.slides.length}
      prUrl={guide.prUrl} fileMetadataMap={metadata} checkedChecks={checks} onToggleCheck={toggleCheck}
      diffLayout={layout} onDiffLayoutChange={setLayout} diffAppearance={appearance} onDiffAppearanceChange={setAppearance}
      showInlineExplanations={inline} onShowInlineExplanationsChange={setInline}
      viewedFiles={viewed} onFileViewedChange={(filePath, value) => mark([filePath], value)}
      sectionViewed={sectionViewedState(slide.affectedFiles, undefined, index, viewed, p => viewed.has(p))}
      onSectionViewedChange={(_, value) => mark(slide.affectedFiles, value)}
      onInspectCode={presentation === 'narrative'
        ? (filePath, line, side) => showFile({ path: filePath ?? slide.affectedFiles[0], line, side: side === 'LEFT' ? 'before' : 'after' })
        : undefined}
      onOpenChangesFile={showFile}
    />
  );
  const files = (
    <nav className="sample-paths" aria-label="Changed files">
      {sampleFiles.map(({ metadata: { filename, additions, deletions } }) => (
        <button key={filename} aria-current={view === 'Changes' && path === filename ? 'true' : undefined}
          onClick={() => showFile({ path: filename })}>
          {viewed.has(filename) ? <Check size={15} aria-label="Viewed" /> : <FileCode2 size={15} aria-hidden="true" />}
          <span>{filename}</span>
          <DiffStats additions={additions} deletions={deletions} />
        </button>
      ))}
    </nav>
  );

  const atFile = view === 'Changes' && path === lookup.path;
  const guideAction = () => {
    if (stage === 'complete') return onSetup
      ? <Button size="sm" data-guide-action="setup" onClick={onSetup}>Set up workspace</Button>
      : <Button size="sm" data-guide-action="finish" onClick={onDone}>Finish guide</Button>;
    if (stage === 1 && view !== 'Overview')
      return <Button size="sm" variant="outline" onClick={() => openTab('Overview')}>Open overview</Button>;
    if (stage === 1 || ((stage === 2 || stage === 3) && view !== 'Explanation'))
      return <Button size="sm" variant="outline" onClick={() => openTab('Explanation')}>Open explanation</Button>;
    if (stage === 2)
      return <Button size="sm" variant="outline" onClick={() => advance(3)}>Find commit P</Button>;
    if (stage === 3 || !atFile)
      return <Button size="sm" variant="outline" onClick={() => showFile(lookup)}>Open line 89</Button>;
    if (stage === 4)
      return <Button size="sm" variant="outline" onClick={() => displayNotes(true)}>Show inline notes</Button>;
    return <Button size="sm" variant="outline" onClick={() => mark([lookup.path], true)}>Mark viewed</Button>;
  };

  return (
    <ReviewDraftBoundary value={guide.prUrl}>
      <section ref={root} className="example-review stack-sample" aria-label="Sample pull request">
        <header className="stack-sample-heading">
          <GitPullRequest size={16} aria-hidden="true" />
          <span>{practiceReview.repo} #{practiceReview.number}</span>
          <h2>{guide.prTitle}</h2>
          <DiffStats additions={practiceReview.additions} deletions={practiceReview.deletions} />
        </header>
        <div className="example-views" role="group" aria-label="Sample view">
          {views.map(name => <button key={name} ref={view === name ? activeTab : undefined}
            aria-pressed={view === name} onClick={() => openTab(name)}>{name}</button>)}
          {!stage && <Button size="sm" variant="ghost" data-guide-action="start" onClick={() => {
            setView('Overview');
            setShowNotes(false);
            advance(1);
            requestAnimationFrame(() => guideActions.current?.querySelector('button')?.focus());
          }}>Start guide</Button>}
          {complete && <Button size="sm" onClick={onDone}>Finish sample</Button>}
          <Button size="sm" variant="ghost" onClick={onNext}>Next sample <ArrowRight size={14} /></Button>
        </div>
        {stage && (
          <aside className="sample-guide" aria-label="Guided review" data-step={stage}>
            <div role="status" aria-atomic="true">
              {stage === 'complete' ? <>
                <strong><Check size={15} /> Guide complete</strong>
                <span>Your Viewed marks carry over between Explanation and Changes.</span>
              </> : <>
                <strong><span>{stage} of 5</span> {prompts[stage][0]}</strong>
                <span>{prompts[stage][1]}</span>
              </>}
            </div>
            <div ref={guideActions} className="sample-guide-actions">
              {guideAction()}
              <Button size="sm" variant="ghost" onClick={() => { advance(null); activeTab.current?.focus(); }}>
                {stage === 'complete' ? 'Keep exploring' : 'Skip guide'}
              </Button>
            </div>
          </aside>
        )}
        {view === 'Overview' && (
          <div className="sample-overview">
            <div>
              <h3>Gnosis #{practiceReview.number} · @{guide.author} · Merged</h3>
              <p>{guide.prDescription}</p>
              <h3>What to check</h3>
              <p>{guide.riskRationale}</p>
              {!stage && <Button size="sm" variant="outline" onClick={() => {
                openTab('Explanation');
                requestAnimationFrame(() => activeTab.current?.focus());
              }}>Read explanation <ArrowRight size={14} /></Button>}
            </div>
            <div>
              <h3>{guide.totalFilesChanged} changed files</h3>
              {files}
            </div>
          </div>
        )}
        <Activity mode={view === 'Explanation' ? 'visible' : 'hidden'}>
          <ExplanationReader
            readOnlySample review={guide} active={view === 'Explanation'} chatOpen={false} inspected={section}
            viewedFiles={viewed} onReadingSection={setSection} diffAppearance={appearance}
            onCancelCodeJump={() => setTarget(undefined)}
            onOpenChanges={() => showFile({ path: guide.slides[section - 1]?.affectedFiles[0] ?? path })}
            onOpenChangesFile={showFile}
            renderSection={(slide, index) => render(slide, index, 'narrative')}
            renderCode={(slide, index) => render(slide, index, 'code')}
          />
        </Activity>
        {view === 'Changes' && (
          <div className="sample-changes">
            <aside>
              <p role="status">{viewed.size} of {sampleFiles.length} files viewed</p>
              {files}
            </aside>
            <div className="sample-change" key={path}>
              <div className="example-file-bar">
                <span className="example-file" aria-live="polite">{path}</span>
                <label><input type="checkbox" aria-label={`Viewed ${path}`} checked={viewed.has(path)} onChange={event => mark([path], event.target.checked)} /> Viewed</label>
                <label><input type="checkbox" checked={showNotes} onChange={event => displayNotes(event.target.checked)} /> Inline notes</label>
              </div>
              <ReviewDiff keyScope={guide.prUrl} filePath={path} hunks={file.changes} fileStatus={file.metadata.status}
                diffLayout={layout} appearance={appearance} slideIndex={0} expandable={false}
                inlineExplanations={showNotes ? notes : undefined}
                sourceLocation={target} onSourceLocationShown={() => setTarget(undefined)} />
            </div>
          </div>
        )}
      </section>
    </ReviewDraftBoundary>
  );
}
