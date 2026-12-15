import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Bot, Check, ChevronRight, FolderGit2, GitPullRequest, Link2, SlidersHorizontal, X } from 'lucide-react';
import { GitHubIcon } from '../lib/constants';
import { examplePatch, exampleReviews, type Example } from '../lib/example-reviews';
import { useProviderStatus } from './useProviderStatus';
import { LoadingIndicator } from './LoadingState';
import { DiffStats } from './DiffStats';
import { Button } from './ui/button';
import type { Provider } from '../lib/types';

// The diff highlighter belongs to the example, outside the startup bundle.
const ExampleReview = lazy(() => import('./ExampleReview'));

export function GettingStarted({
  provider,
  localMode = false,
  focusOnMount = false,
  settingsOpen,
  prForm,
  onSignIn,
  onSetup,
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
  githubLogin?: string | null;
  hasQueueItems: boolean;
  onRepositories: () => void;
  onSettings: () => void;
  onOpenPr: () => void;
  onLocal: () => void;
  onDismiss: () => void;
}) {
  const [sample, setSample] = useState<Example>();
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sample) back.current?.focus();
  }, [sample]);
  const heading = useRef<HTMLHeadingElement>(null);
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
  if (hasQueueItems) {
    return (
      <section className="getting-started" aria-labelledby="getting-started-title">
        <div className="getting-started-heading">
          <h2 ref={heading} tabIndex={-1} id="getting-started-title">
            Choose a pull request below
          </h2>
          {dismiss}
        </div>
        <p>Open a PR to see the conversation, inspect changes or generate an explanation.</p>
        {onSetup && <button className="workbench-help-link" onClick={onSetup}>Set up review queue</button>}
      </section>
    );
  }
  const local = (
    <Button size="sm" variant={localMode ? 'default' : 'outline'} onClick={onLocal}>
      <FolderGit2 size={16} /> Review local changes
    </Button>
  );
  const signIn = onSignIn && (
    <Button size="sm" variant="outline" onClick={onSignIn}>
      <GitHubIcon width={16} height={16} /> Sign in to GitHub
    </Button>
  );
  if (sample) {
    return (
      <section className="getting-started getting-started-empty" aria-label="Sample review">
        <div className="start-toolbar">
          <button ref={back} className="start-back" onClick={() => {
            setSample(undefined);
            requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`[data-sample="${sample.number}"]`)?.focus());
          }}>
            <ArrowLeft size={15} /> Back to queue
          </button>
          <span>Sample review · Read-only</span>
          <div className="start-tools">
            <Button size="sm" onClick={() => {
              setSample(undefined);
              requestAnimationFrame(onOpenPr);
            }}><Link2 size={14} /> Open a PR</Button>
            {local}
            {signIn}
          </div>
        </div>
        <Suspense fallback={<LoadingIndicator>Loading example…</LoadingIndicator>}>
          <ExampleReview
            key={sample.number}
            sample={sample}
            onNext={() => setSample(exampleReviews[(exampleReviews.indexOf(sample) + 1) % exampleReviews.length])}
          />
        </Suspense>
      </section>
    );
  }
  return (
    <section className="getting-started getting-started-empty" aria-labelledby="getting-started-title">
      <div className="start-toolbar">
        {onSignIn && <h1>Review queue</h1>}
        <div className="start-tools">
          <Button size="sm" variant="ghost" aria-label="Dismiss getting started" onClick={onDismiss}>Dismiss setup</Button>
          {onSetup && (
            <Button size="sm" variant="ghost" className="getting-started-guide" onClick={onSetup}>
              <SlidersHorizontal size={15} /> Set up review queue
            </Button>
          )}
        </div>
      </div>
      <div className="start-body">
        <div className="getting-started-layout">
          <div className="getting-started-actions">
            <h2 ref={heading} tabIndex={-1} id="getting-started-title">
              {localMode ? 'Compare local changes' : 'Open a pull request'}
            </h2>
            {localMode ? local : prForm}
            <p>{localMode
              ? 'Compare two branches, tags or commits in a Git repository on this computer.'
              : onSignIn ? 'Public PRs open without signing in. Opening a PR won’t run AI.'
                : 'Open a pull request you have access to. Opening a PR won’t run AI.'}</p>
            {localMode && prForm}
            <div className="start-alternatives">
              {!localMode && local}
              {!prForm && <Button size="sm" variant="outline" onClick={onOpenPr}>Open a pull request <ArrowRight size={14} /></Button>}
              <details className="getting-started-setup">
                <summary>
                  <Bot size={15} /> AI setup
                  <span>
                    {toolName}
                    {check === 'ready'
                      ? ' found'
                      : check === 'missing'
                        ? ' needs setup'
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
                        : `Could not check ${toolName}. Check its setup or try again.`}
                </p>
                <button onClick={onSettings}>AI setup</button>
                {(check === 'missing' || check === 'failed') && <button onClick={retry}>Check again</button>}
              </details>
            </div>
          </div>
          {signIn ? (
            <div className="workbench-connect">
              <h3>Bring in your reviews</h3>
              <p>Connect GitHub to see private PRs, review requests and work from repositories you follow.</p>
              {signIn}
            </div>
          ) : githubLogin && (
            <div className="getting-started-connected">
              <h3><Check size={15} /> GitHub connected as {githubLogin}</h3>
              <p>Choose repositories to see their open pull requests here.</p>
              <Button size="sm" variant="outline" onClick={onRepositories}>Choose repositories</Button>
            </div>
          )}
        </div>
        <div ref={list} className="sample-list">
          <div className="getting-started-heading">
            <h3>Sample reviews</h3>
            <span>Open a read-only example</span>
          </div>
          {exampleReviews.map(review => {
            const patches = review.files.map(examplePatch);
            return (
              <button key={review.number} data-sample={review.number} className="sample-row" onClick={() => setSample(review)}>
                <GitPullRequest size={16} />
                <span><strong>{review.title}</strong><small>{review.repo} #{review.number} · @{review.author}</small></span>
                <DiffStats additions={patches.reduce((n, file) => n + file.added, 0)} deletions={patches.reduce((n, file) => n + file.removed, 0)} />
                <ChevronRight size={15} />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
