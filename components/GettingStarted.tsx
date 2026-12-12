import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { ArrowRight, Check, FolderGit2, X } from 'lucide-react';
import { useProviderStatus } from './useProviderStatus';
import { LoadingIndicator } from './LoadingState';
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
  return (
    <section className="getting-started getting-started-empty" aria-labelledby="getting-started-title">
      <div className="getting-started-layout">
        <div>
          <div className="getting-started-heading">
            <h2 ref={heading} tabIndex={-1} id="getting-started-title">
              {localMode ? 'Compare local changes' : 'Start a review'}
            </h2>
            <button className="getting-started-skip" aria-label="Dismiss getting started" onClick={onDismiss}>
              Dismiss setup
            </button>
          </div>
          <p>
            {localMode
              ? 'Choose a Git repository and compare two branches, tags or commits. A local review uses your AI tool.'
              : onSignIn
                ? 'Read a public PR’s description and branch details without signing in. Opening the overview won’t run AI.'
                : 'Paste a PR link to see what changed, or choose repositories to fill your review queue.'}
          </p>
          <div className="getting-started-actions">
            {!localMode && prForm}
            <Button size="sm" variant={localMode ? 'default' : 'outline'} onClick={onLocal}>
              <FolderGit2 size={16} /> Review local changes
            </Button>
            {!prForm && (
              <Button size="sm" variant="outline" onClick={onOpenPr}>
                Open a pull request <ArrowRight size={14} />
              </Button>
            )}
            {localMode && prForm}
          </div>
          <div className="getting-started-connections">
            {onSignIn ? (
              <div className="workbench-connect">
                <button className="workbench-help-link" onClick={onSignIn}>
                  Sign in to GitHub
                </button>
                <span>For private PRs and your review queue</span>
              </div>
            ) : githubLogin ? (
              <div className="getting-started-connected">
                <span>
                  <Check size={14} aria-hidden="true" /> GitHub connected as {githubLogin}
                </span>
                <button onClick={onRepositories}>Choose repositories</button>
              </div>
            ) : null}
            {onSetup && (
              <button className="workbench-help-link getting-started-guide" onClick={onSetup}>
                Set up review queue
              </button>
            )}
            <details className="getting-started-setup">
              <summary>
                Add AI explanations{' '}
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
        <Suspense fallback={<LoadingIndicator>Loading example…</LoadingIndicator>}>
          <ExampleReview />
        </Suspense>
      </div>
    </section>
  );
}
