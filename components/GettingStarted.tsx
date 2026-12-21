import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Bot, Check, ChevronRight, FolderGit2, GitPullRequest, Link2, SlidersHorizontal, X } from 'lucide-react';
import { GitHubIcon } from '../lib/constants';
import { examplePatch, exampleReviews, practiceReview, type Example } from '../lib/example-reviews';
import { savedGuideStep, saveGuideStep, type GuideStage } from '../lib/sample-guide';
import { useProviderStatus } from './useProviderStatus';
import { SampleReview } from './SampleReview';
import { DiffStats } from './DiffStats';
import { Button } from './ui/button';
import type { Provider } from '../lib/types';

export function GettingStarted({
  provider,
  localMode = false,
  focusOnMount = false,
  settingsOpen,
  prForm,
  onSignIn,
  onSetup,
  onSampleSetup,
  setupPaused,
  githubLogin,
  hasQueueItems,
  onRepositories,
  onSettings,
  onOpenPr,
  onLocal,
  onDismiss,
}: {
  provider: Provider;
  localMode?: boolean;
  focusOnMount?: boolean;
  settingsOpen: boolean;
  prForm?: ReactNode;
  onSignIn?: () => void;
  onSetup?: () => void;
  /** The sample guide's last step: setup, only for someone who hasn't completed it. */
  onSampleSetup?: () => void;
  setupPaused?: boolean;
  githubLogin?: string | null;
  hasQueueItems: boolean;
  onRepositories: () => void;
  onSettings: () => void;
  onOpenPr: () => void;
  onLocal: () => void;
  onDismiss: () => void;
}) {
  const [sample, setSample] = useState<Example>();
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sampleIntro = useId();
  const [checkpoint, setCheckpoint] = useState(savedGuideStep);
  const recordGuide = (stage: GuideStage) => {
    saveGuideStep(stage);
    setCheckpoint(stage && stage !== 'complete' ? stage : 1);
  };
  const practice = useRef<HTMLButtonElement>(null);
  const fromPractice = useRef(false);
  const showSample = (next: Example, direct = false) => {
    fromPractice.current = direct;
    setSample(next);
  };
  const actions = useRef<HTMLDivElement>(null);
  const backToQueue = (finished = false) => {
    if (!sample) return;
    setSample(undefined);
    requestAnimationFrame(() => {
      const target = finished ? actions.current?.querySelector<HTMLElement>('input,button') :
        fromPractice.current ? practice.current :
        list.current?.querySelector<HTMLButtonElement>(`[data-sample="${sample.number}"]`);
      (target ?? heading.current)?.focus();
    });
  };
  useEffect(() => {
    if (sample) back.current?.focus();
  }, [sample]);
  useEffect(() => {
    if (focusOnMount) heading.current?.focus();
  }, [focusOnMount]);
  const toolName = provider === 'claude' ? 'Claude Code' : 'Codex';
  const { status: check, retry } = useProviderStatus(provider, !settingsOpen && !hasQueueItems);
  const dismiss = (
    <button className="workbench-icon" aria-label="Dismiss getting started" onClick={onDismiss}>
      <X size={16} />
    </button>
  );
  if (hasQueueItems && !sample) {
    return (
      <section className="getting-started" aria-labelledby="getting-started-title">
        <div className="getting-started-heading">
          <h2 ref={heading} tabIndex={-1} id="getting-started-title">
            Choose a pull request below
          </h2>
          {dismiss}
        </div>
        <p>Read the description in Conversation, then open Changes to review the code. Mark files Viewed to keep your place.</p>
        {onSetup && !setupPaused && <button className="workbench-help-link" data-setup-action="start" onClick={onSetup}>Set up workspace</button>}
      </section>
    );
  }
  const local = (
    <Button size="sm" variant={localMode ? 'default' : 'outline'} onClick={onLocal}>
      <FolderGit2 size={16} /> Review local changes
    </Button>
  );
  const signIn = onSignIn && (
    <Button size="sm" variant="ghost" onClick={onSignIn}>
      <GitHubIcon width={16} height={16} /> Sign in to GitHub
    </Button>
  );
  if (sample) {
    return (
      <section className="getting-started getting-started-empty sample-workspace" aria-label="Sample review">
        <div className="start-toolbar">
          <button ref={back} className="start-back" onClick={() => backToQueue()}>
            <ArrowLeft size={15} /> Back to queue
          </button>
          <span><span className="sample-context">Sample review · </span>Read-only</span>
          <div className="start-tools">
            <Button size="sm" variant="outline" onClick={() => {
              setSample(undefined);
              requestAnimationFrame(() => {
                const input = actions.current?.querySelector<HTMLInputElement>('input[aria-label="Pull request URL"]');
                if (input) input.focus();
                else onOpenPr();
              });
            }}><Link2 size={14} /> Open a PR</Button>
            {local}
            {signIn}
          </div>
        </div>
        <SampleReview sample={sample} onNext={showSample} onDone={() => backToQueue(true)}
          guideStart={fromPractice.current ? checkpoint : undefined} onProgress={recordGuide}
          onSetup={onSampleSetup && (() => { setSample(undefined); onSampleSetup(); })} />
      </section>
    );
  }
  return (
    <section className="getting-started getting-started-empty" aria-labelledby="getting-started-title">
      <div className="start-toolbar">
        {onSignIn && <h1>Review queue</h1>}
        <div className="start-tools">
          <Button size="sm" variant="ghost" aria-label="Dismiss getting started" onClick={onDismiss}>Dismiss setup</Button>
        </div>
      </div>
      <div className="start-body">
        <div className="getting-started-layout">
          <div className="start-welcome">
            <h2 ref={heading} tabIndex={-1} id="getting-started-title">Welcome to Gnosis</h2>
            <p id={sampleIntro}>Explore a real PR through a diagram and its diff. No sign-in or AI required.</p>
            <div className="start-alternatives">
              <Button ref={practice} size="sm" onClick={() => showSample(practiceReview, true)}
                aria-describedby={sampleIntro}>
                {checkpoint > 1 ? 'Resume guided review' : 'Take a guided review'} <ArrowRight size={14} aria-hidden="true" />
              </Button>
              <span>{checkpoint > 1 ? `Step ${checkpoint} of 5` : '5 steps · about 2 min'}</span>
            </div>
          </div>
          <div ref={actions} className="getting-started-actions">
            <h3>{localMode ? 'Compare local changes' : 'Open a pull request'}</h3>
            {localMode ? local : prForm}
            <p>{localMode
              ? 'Choose a Git repository and compare two revisions. Generating an explanation uses your AI tool.'
              : onSignIn ? 'Preview public PRs without signing in. Sign in to see the diff. Opening a PR won’t run AI.'
                : 'You can open any PR you have access to without running AI.'}</p>
            {localMode && prForm}
            <div className="start-alternatives">
              {!localMode && local}
              {!prForm && <Button size="sm" variant="outline" onClick={onOpenPr}>Open a pull request <ArrowRight size={14} /></Button>}
            </div>
            <details className="getting-started-setup">
              <summary>
                <ChevronRight className="setup-chevron" size={14} aria-hidden="true" />
                <Bot size={15} aria-hidden="true" /> AI setup
                <span>
                  {toolName}
                  {check === 'ready'
                    ? ' found'
                    : check === 'missing'
                      ? ' needs setup for explanations'
                      : check === 'checking'
                        ? ' · checking…'
                        : ' · check unavailable'}
                </span>
              </summary>
              <p role="status">
                {check === 'checking'
                  ? `Checking for ${toolName}…`
                  : check === 'ready'
                    ? `${toolName} found. Make sure you are signed in to it in your terminal.`
                    : check === 'missing'
                      ? `${toolName} was not found. Install and sign in to it before generating an explanation.`
                      : `Could not check ${toolName}. Try again or open AI setup.`}
              </p>
              <button onClick={onSettings}>AI setup</button>
              {(check === 'missing' || check === 'failed') && <button onClick={retry}>Check again</button>}
            </details>
          </div>
          <div className={githubLogin ? 'getting-started-connected' : 'workbench-connect'}>
            <h3>Set up your workspace</h3>
            {githubLogin && <p><Check size={14} /> GitHub connected as {githubLogin}</p>}
            <p>{githubLogin
              ? 'Your PRs and review requests appear automatically. Choose repositories, AI tools and notifications.'
              : 'Connect GitHub for private PRs and review requests, or review locally. AI is optional.'}</p>
            <div className="start-alternatives">
              {onSetup && !setupPaused && <Button size="sm" variant="outline" className="getting-started-guide" data-setup-action="start" onClick={onSetup}>
                <SlidersHorizontal size={15} /> Set up workspace
              </Button>}
              {githubLogin
                ? <Button size="sm" variant="ghost" onClick={onRepositories}>Choose repositories</Button>
                : signIn}
            </div>
          </div>
        </div>
        <div ref={list} className="sample-list">
          <div className="getting-started-heading">
            <h3>Sample reviews</h3>
            <span>Read-only · No GitHub activity</span>
          </div>
          {exampleReviews.map(review => {
            const quick = 'files' in review;
            const patches = quick ? review.files.map(examplePatch) : [];
            const additions = quick ? patches.reduce((n, file) => n + file.added, 0) : review.additions;
            const deletions = quick ? patches.reduce((n, file) => n + file.removed, 0) : review.deletions;
            return (
              <button key={review.number} data-sample={review.number} className="sample-row" onClick={() => showSample(review)}>
                <GitPullRequest size={16} />
                <span><strong>{review.title}</strong><small>{review.repo} #{review.number} · @{review.author}
                  {quick ? ' · Short example' : ` · ${review.fileCount} files · ${review.diagramCount} diagrams`}
                </small></span>
                <DiffStats additions={additions} deletions={deletions} />
                <ChevronRight size={15} />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
