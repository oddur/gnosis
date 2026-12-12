import { memo, useEffect, useState, useRef, type ReactNode } from 'react';
import { ArrowRight, Check, FileCode2, FolderGit2, X } from 'lucide-react';
import { DEFAULT_DIFF_APPEARANCE } from '../lib/review-diff';
import { useProviderStatus } from './useProviderStatus';
import { ReviewDiff } from './ReviewDiff';
import { Button } from './ui/button';
import type { Provider } from '../lib/types';

export function GettingStarted({
  provider,
  localMode = false,
  focusOnMount = false,
  settingsOpen,
  prForm,
  onSignIn,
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
        <p>Select a row for a briefing. Open the PR to read the diff or generate a guided explanation.</p>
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
            <button className="getting-started-skip" aria-label="Skip getting started" onClick={onDismiss}>
              Skip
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
        <ExampleReview />
      </div>
    </section>
  );
}

const examples = [
  {
    label: 'Fix',
    filePath: 'retries.ts',
    hunkHeader: '@@ -1,3 +1,3 @@',
    content: ' function retries(limit?: number) {\n-  return limit || 3;\n+  return limit ?? 3;\n }',
    code: '  return limit ?? 3;',
    text: 'The old `||` treated `0` as missing. With `??`, zero disables retries and an omitted limit still defaults to three.',
  },
  {
    label: 'Test',
    filePath: 'retries.test.ts',
    hunkHeader: '@@ -1,3 +1,4 @@',
    content: " test('retry limits', () => {\n+  expect(retries(0)).toBe(0);\n   expect(retries()).toBe(3);\n });",
    code: '  expect(retries(0)).toBe(0);',
    text: 'This assertion fails with the old fallback. The next one checks that callers who omit the limit still get three retries.',
  },
];

const ExampleReview = memo(function ExampleReview() {
  const [index, setIndex] = useState(0);
  const { filePath, hunkHeader, content, code, text } = examples[index];
  return (
    <section className="example-review" aria-label="Example review">
      <div className="getting-started-heading">
        <h3>Example review</h3>
        <div role="group" aria-label="Example change">
          {examples.map(({ label }, i) => (
            <button key={label} aria-pressed={i === index} onClick={() => setIndex(i)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <p>A caller sets the retry limit to zero. Why does the client still send three more requests?</p>
      <div aria-live="polite">
        <div className="example-file">
          <FileCode2 size={15} aria-hidden="true" />
          {filePath}
        </div>
        <ReviewDiff
          filePath={filePath}
          hunks={[{ filePath, hunkHeader, content, language: 'typescript', renderedHtml: '' }]}
          diffLayout="unified"
          appearance={{ ...DEFAULT_DIFF_APPEARANCE, wrap: true }}
          slideIndex={index}
          inlineExplanations={[{ filePath, line: 2, side: 'RIGHT', code, text }]}
        />
      </div>
    </section>
  );
});
