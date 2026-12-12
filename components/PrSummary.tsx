import { usePrReadVisit } from '../lib/pr-read-context';
import { Button } from './ui/button';
import { PrActions } from './PrActions';
import { ReviewBreadcrumbProvider, useReviewBreadcrumbs } from '../lib/review-breadcrumbs';
import { ReviewBreadcrumbs } from './ReviewBreadcrumbs';
import type { ComponentProps } from 'react';
import { PrEntryActions, PrStarMarker, type PrGenerationActionsFor } from './PrEntryActions';
import { PrExplanation } from './PrExplanation';
import type { ExplanationDestination } from '../lib/explanation-workspace';
import type { ReviewHistoryEntry } from '../lib/types';
import { Tabs } from 'radix-ui';
import { PrCommitsView } from './PrCommitsView';
import { PrChangesView } from './PrChangesView';
import type { Preferences } from '../lib/types';
import { GitHubAuthor } from './GitHubAuthor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Layers } from 'lucide-react';
import { Markdown } from './Markdown';
import { PrSubjectDetails } from './PrSubjectDetails';
import { type QueueItem } from '../lib/workbench';
import type { PrStatus } from '../lib/types';
import { timeAgo } from '../lib/utils';
import { useQueueSignals } from '../lib/use-queue-signals';
import { subjectReadiness } from '../lib/merge-readiness';
import { ReadinessBadge, ReadinessCheckedAt } from './MergeReadiness';
import { SubjectReviewStatus } from './PrReviewStatus';
import { useChangesComments } from './useChangesComments';
import type { ReviewMember } from '../lib/workbench';

export interface PrReviewRequest {
  id: string;
  member: ReviewMember;
}

export interface PrReadingPosition {
  memberUrl: string;
  scroll: Record<string, number>;
}

function PrSummaryContent({
  item,
  starredUrls,
  starBusy,
  starError,
  onStarChange,
  onMute,
  muteBusy,
  account,
  signedOut,
  statusRefreshing,
  tab,
  onTabChange,
  preferences,
  starting,
  error,
  statuses,
  statusErrors,
  onBack,
  onGenerate,
  generationActions,
  onReview,
  reviewRequest,
  onReviewRequestHandled,
  explanationDestination,
  explanations,
  onShowActivity,
  onRetryStatus,
  onAiSetup,
  onGitHubAuth,
  navigation,
  positions,
  shortcutsEnabled = true,
}: {
  item: QueueItem;
  starredUrls: ReadonlySet<string>;
  starBusy: boolean;
  muteBusy: boolean;
  onMute: (members: QueueItem['subject']['members']) => void;
  starError: string;
  onStarChange: (members: QueueItem['subject']['members'], starred: boolean) => void;
  account: string | null;
  signedOut: boolean;
  statusRefreshing: boolean;
  tab: 'summary' | 'changes' | 'commits' | 'explanation';
  onTabChange: (tab: 'summary' | 'changes' | 'commits' | 'explanation') => void;
  preferences: Preferences | null;
  starting: boolean;
  error: string;
  statuses: Partial<Record<string, PrStatus>>;
  statusErrors: Record<string, string>;
  onBack: () => void;
  onGenerate: () => void;
  generationActions?: PrGenerationActionsFor;
  onReview?: (member: ReviewMember) => void;
  reviewRequest?: PrReviewRequest;
  onReviewRequestHandled?: () => void;
  explanationDestination?: ExplanationDestination;
  explanations: ReviewHistoryEntry[];
  onShowActivity: () => void;
  onRetryStatus: () => void;
  onAiSetup?: () => void;
  onGitHubAuth?: () => void;
  navigation: {
    index: number;
    total: number;
    viewName: string;
    previous?: string;
    next?: string;
    move: (direction: number) => void;
    choices: { value: string; label: string }[];
    select: (id: string) => void;
  };
  positions: Map<string, PrReadingPosition>;
  shortcutsEnabled?: boolean;
}) {
  usePrReadVisit(item.subject.members, tab === 'summary', 'summary');
  const [initialFile, setInitialFile] = useState<{ url: string; path: string }>();
  useEffect(() => {
    if (tab !== 'changes') setInitialFile(undefined);
  }, [tab]);
  const heading = useRef<HTMLHeadingElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const restoring = useRef(false);
  const [position] = useState(() => {
    const saved = positions.get(item.subject.id) ?? { memberUrl: item.subject.members[0].url, scroll: {} };
    positions.set(item.subject.id, saved);
    return saved;
  });
  const [memberUrl, setMemberUrl] = useState(position.memberUrl);
  useEffect(() => {
    position.memberUrl = memberUrl;
  }, [memberUrl, position]);
  const activeUrl = item.subject.members.find((m) => m.url === memberUrl)?.url ?? item.subject.members[0].url;
  const stacked = item.subject.members.length > 1;
  const first = item.subject.members[0];
  const activeMember = item.subject.members.find(m => m.url === activeUrl) ?? first;
  // Capture the revision the menu targeted, even if discovery advances while opening the dialog.
  const reviewMember = reviewRequest?.member.url === activeUrl ? reviewRequest.member : activeMember;
  const summaryReview = useChangesComments({
    enabled: !signedOut,
    snapshot: { version: 1, url: reviewMember.url, metadata: reviewMember, comparisonBase: reviewMember.baseSha, files: [], fetchedAt: 0 },
    activeKey: `summary:${reviewMember.url}`,
    inline: [],
    replaceThread: () => {},
    refresh: () => { onRetryStatus(); return Promise.resolve(); },
    onOpenChanges: (path) => {
      setInitialFile({ url: reviewMember.url, path });
      onTabChange('changes');
    },
  });
  const handledReviewRequest = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (reviewRequest && item.subject.members.some(m => m.url === reviewRequest.member.url)) {
      setMemberUrl(reviewRequest.member.url);
    }
  }, [reviewRequest?.id]);
  useEffect(() => {
    if (!reviewRequest || handledReviewRequest.current === reviewRequest.id ||
      reviewRequest.member.url !== activeUrl || !summaryReview.ready) return;
    handledReviewRequest.current = reviewRequest.id;
    summaryReview.openReview();
    onReviewRequestHandled?.();
  }, [reviewRequest, activeUrl, summaryReview.ready, summaryReview.openReview, onReviewRequestHandled]);
  const { ref: statusRef, values: signals, loaded: signalsLoaded } = useQueueSignals(
    account,
    item.subject.members.map((m) => ({ url: m.url, headSha: m.headSha }))
  );
  const readiness = subjectReadiness(item.subject, signals);
  const state = first.merged ? 'Merged' : first.state === 'closed' ? 'Closed' : first.isDraft ? 'Draft' : 'Open';
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const element = page.current;
    if (!element) return;
    const desired = position.scroll[activeUrl] ?? 0;
    restoring.current = desired > 0;
    const content = element.querySelector('.pr-summary-body');
    const observer = new ResizeObserver(() => restore());
    const stop = () => {
      restoring.current = false;
      observer.disconnect();
    };
    const restore = () => {
      if (!restoring.current) return;
      element.scrollTop = desired;
      if (Math.abs(element.scrollTop - desired) < 2) stop();
    };
    element.scrollTop = desired;
    if (content && restoring.current) observer.observe(content);
    const frame = requestAnimationFrame(restore);
    const timer = setTimeout(stop, 5000);
    element.addEventListener('wheel', stop, { passive: true });
    element.addEventListener('pointerdown', stop);
    return () => {
      stop();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      element.removeEventListener('wheel', stop);
      element.removeEventListener('pointerdown', stop);
    };
  }, [activeUrl, position, tab]);
  const remember = () => {
    if (page.current && !restoring.current) position.scroll[activeUrl] = page.current.scrollTop;
  };
  const move = (direction: number) => {
    remember();
    navigation.move(direction);
  };
  const back = () => {
    remember();
    onBack();
  };
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const keydown = (event: KeyboardEvent) => {
      const changeShortcut = event.shiftKey && (event.key === 'J' || event.key === 'K');
      const key = changeShortcut ? event.key.toLowerCase() : event.key;
      if (!changeShortcut && tab === 'explanation' && event.key !== 'Escape') return;
      if (!changeShortcut && event.composedPath().some((node) => node instanceof Element && node.matches('.pr-changes'))) return;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target?.isContentEditable ||
        target?.closest(
          'input, textarea, select, summary, [role="combobox"], [role="dialog"], [role="menu"], .review-breadcrumbs, .activity-shell, .workbench-help'
        )
      )
        return;
      if (document.querySelector('[role="dialog"], [role="menu"], .workbench-help')) return;
      if (key === 'j' && navigation.next) {
        event.preventDefault();
        move(1);
      }
      if (key === 'k' && navigation.previous) {
        event.preventDefault();
        move(-1);
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        back();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [navigation, onBack, shortcutsEnabled, activeUrl, position, tab]);
  useReviewBreadcrumbs('summary', stacked ? [{
    id: 'member', label: `#${item.subject.members.find(m => m.url === activeUrl)?.number}`,
    title: item.subject.members.find(m => m.url === activeUrl)?.title,
    pickerLabel: 'PR in stack', value: activeUrl,
    options: item.subject.members.map(m => ({ value: m.url, label: `#${m.number} · ${m.title}` })),
    select: url => { remember(); setMemberUrl(url); },
  }] : []);
  const signInForCode = (
    <div className="explanation-empty">
      <h2>Sign in to inspect the code</h2>
      <p>Gnosis uses your GitHub account to load changed files and commits. You can keep reading the summary without signing in.</p>
      <div className="explanation-empty-actions">
        <Button onClick={onGitHubAuth}>Sign in to GitHub</Button>
        <Button variant="outline" onClick={() => onTabChange('summary')}>Back to summary</Button>
      </div>
    </div>
  );
  const tabs = [{ value: 'summary', label: 'Summary' }, { value: 'changes', label: 'Changes' },
    { value: 'commits', label: 'Commits' }, { value: 'explanation', label: 'Explanation' }];
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => {
        if (tab === 'summary') remember();
        onTabChange(value as 'summary' | 'changes' | 'commits' | 'explanation');
      }}
      asChild
    >
      <main className={`pr-summary-page ${stacked ? 'is-stack' : ''} ${tab !== 'summary' ? 'showing-changes' : ''}`}>
        <div className="pr-summary-toolbar">
          <div className="pr-summary-toolbar-inner">
            <ReviewBreadcrumbs scope={tab} base={[
              { id: 'origin', label: navigation.viewName, navigate: back },
              { id: 'subject', label: stacked ? `Stack · ${item.subject.title}` : `${first.repo} #${first.number}`,
                title: item.subject.title, navigate: () => { remember(); onTabChange('summary'); },
                pickerLabel: 'PR or stack', value: item.subject.id, options: navigation.choices,
                select: id => { remember(); navigation.select(id); } },
              { id: 'tab', label: tabs.find(t => t.value === tab)?.label ?? 'Summary',
                pickerLabel: 'Review tab', value: tab, options: tabs,
                select: value => { remember(); onTabChange(value as typeof tab); } },
            ]} />
            <nav className="pr-queue-navigation" aria-label="Changes in current view">
              <button
                aria-label="Previous change"
                disabled={!navigation.previous}
                title={navigation.previous ? `Previous: ${navigation.previous}${tab === 'summary' ? ' (k)' : ' (Shift+K)'}` : 'First change in this view'}
                onClick={() => move(-1)}
              >
                <ChevronLeft size={16} />
              </button>
              <span title={navigation.viewName}>
                {navigation.index < 0 ? 'Outside current view' : `${navigation.index + 1} / ${navigation.total}`}
              </span>
              <button
                aria-label="Next change"
                disabled={!navigation.next}
                title={navigation.next ? `Next: ${navigation.next}${tab === 'summary' ? ' (j)' : ' (Shift+J)'}` : 'Last change in this view'}
                onClick={() => move(1)}
              >
                <ChevronRight size={16} />
              </button>
            </nav>
          </div>
        </div>
        <div className="pr-subject-bar">
          <PrEntryActions
            {...generationActions?.(item.subject.members)}
            onReview={onReview}
            reviewDisabled={!account}
            members={item.subject.members}
            starredUrls={starredUrls}
            busy={starBusy || muteBusy || statusRefreshing}
            onStarChange={onStarChange}
            onMute={onMute}
            onRefresh={signedOut ? undefined : onRetryStatus}
          >
            {(actions) => (
              <header className="pr-overview-heading">
                <div className="pr-title-with-star">
                  <h1 title={item.subject.title} ref={heading} tabIndex={-1}>
                    {item.subject.title}
                  </h1>
                  <PrStarMarker members={item.subject.members} starredUrls={starredUrls} />
                  {actions}
                </div>
                {starError && (
                  <p role="alert" className="text-sm text-destructive">
                    {starError}
                  </p>
                )}
                <div className="pr-summary-context">
                  <span>
                    {stacked ? (
                      <>
                        <Layers size={14} />
                        {item.subject.members.length} PRs · one AI explanation
                      </>
                    ) : (
                      <>
                        {first.repo} #{first.number} ·{' '}
                        <span className={`pr-state pr-state-${state.toLowerCase()}`}>{state}</span> · by{' '}
                        <GitHubAuthor login={first.author} /> · updated{' '}
                        <time dateTime={first.updatedAt}>{timeAgo(first.updatedAt)}</time>
                      </>
                    )}
                  </span>
                  {!stacked && (
                    <a className="pr-github-link" href={first.url} target="_blank" rel="noopener noreferrer">
                      GitHub <ExternalLink size={13} />
                    </a>
                  )}
                </div>
              </header>
            )}
          </PrEntryActions>
          <div ref={statusRef} className="pr-merge-status" aria-label="PR status">
            {signedOut ? tab === 'summary' && (
              <span className="text-sm text-muted-foreground">
                <button className="workbench-help-link" onClick={onGitHubAuth}>Sign in to GitHub</button>
                {' '}to see the diff, checks and reviews.
              </span>
            ) : (
              <>
                <SubjectReviewStatus subject={item.subject} signals={signals} checking={!signalsLoaded && !!account} />
                <ReadinessBadge readiness={readiness} reviewStatusShown />
                <ReadinessCheckedAt readiness={readiness} />
                <div
                  className="pr-summary-review-actions"
                  inert={tab !== 'summary'}
                  style={{ visibility: tab === 'summary' ? 'visible' : 'hidden' }}
                >
                  {summaryReview.controls}
                </div>
                {stacked && (
                  <PrActions
                    member={item.subject.members[item.subject.members.length - 1]}
                    stackMembers={item.subject.members}
                    onChanged={onRetryStatus}
                  />
                )}
              </>
            )}
          </div>
        </div>
        <Tabs.List className="pr-overview-tabs" aria-label="PR overview">
          <Tabs.Trigger value="summary">Summary</Tabs.Trigger>
          <Tabs.Trigger value="changes">Changes</Tabs.Trigger>
          <Tabs.Trigger value="commits">Commits</Tabs.Trigger>
          <Tabs.Trigger value="explanation">Explanation</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="changes" className="pr-changes-tab">
          {signedOut ? signInForCode : preferences && (
            <PrChangesView
              key={item.subject.id}
              subject={item.subject}
              preferences={preferences}
              initialFile={initialFile}
            />
          )}
        </Tabs.Content>
        <Tabs.Content value="commits" className="pr-changes-tab">
          {signedOut ? signInForCode : preferences && (
            <PrCommitsView
              key={item.subject.id}
              subject={item.subject}
              preferences={preferences}
              onOpenCurrentFile={(url, path) => {
                setInitialFile({ url, path });
                onTabChange('changes');
              }}
            />
          )}
        </Tabs.Content>
        <Tabs.Content value="explanation" className="pr-changes-tab" forceMount>
          <PrExplanation
            item={item}
            entries={explanations}
            destination={explanationDestination}
            active={tab === 'explanation' && shortcutsEnabled}
            preferences={preferences}
            starting={starting}
            error={error}
            onGenerate={onGenerate}
            onAiSetup={onAiSetup}
            onGitHubAuth={onGitHubAuth}
            onShowActivity={onShowActivity}
            onBack={back}
            feedbackUrl={memberUrl}
            onFeedbackChange={setMemberUrl}
            onOpenChanges={(url, path) => {
              setInitialFile({ url, path });
              onTabChange('changes');
            }}
          />
        </Tabs.Content>
        <Tabs.Content value="summary" className="pr-summary-content" ref={page} onScroll={remember}>
          <div className="pr-summary-body">
            {!signedOut && summaryReview.panel}
            {item.subject.warnings.map((warning) => (
              <p key={warning} className="workbench-notice" role="status">
                {warning}
              </p>
            ))}
            {item.briefing?.status === 'ready' && (
              <details className="pr-briefing" open>
                <summary>AI briefing</summary>
                <Markdown>{item.briefing.summary ?? ''}</Markdown>
              </details>
            )}
            <PrSubjectDetails
              showReadiness={!signedOut}
              generationActions={generationActions}
              onReview={onReview}
              reviewDisabled={!account}
              starredUrls={starredUrls}
              starBusy={starBusy}
              onStarChange={onStarChange}
              onMute={onMute}
              muteBusy={muteBusy}
              signals={signals}
              compactIdentity
              statusChecking={!signalsLoaded && !!account}
              subject={item.subject}
              activeUrl={activeUrl}
              onSelect={(url) => {
                remember();
                setMemberUrl(url);
              }}
              statuses={statuses}
              statusErrors={statusErrors}
              onRetryStatus={onRetryStatus}
            />
          </div>
        </Tabs.Content>
      </main>
    </Tabs.Root>
  );
}

export function PrSummary(props: ComponentProps<typeof PrSummaryContent>) {
  return <ReviewBreadcrumbProvider><PrSummaryContent {...props} /></ReviewBreadcrumbProvider>;
}
