import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ReviewDockProvider, useDockAction, useRequiredDock, useReviewDock } from './ReviewDock';
import type { HeaderReview } from '../lib/pr-header-review';
import { MessageSquare } from 'lucide-react';
import { useChangesReviewDrafts } from '../lib/changes-review-drafts';
import { ReviewDraftBoundary } from '../lib/session-drafts';
import { markSessionFinished } from '../lib/session-store';
import type { PrChanges } from '../lib/pr-changes';
import type { PendingReviewComment } from '../lib/types';
import type { ChangesInitialFile } from './PrChangesView';
import { SubmitReviewDialog } from './SubmitReviewDialog';
import { toast } from './ui/toast';

export interface ReviewRequest {
  account: string;
  target: Pick<PrChanges, 'url' | 'metadata'>;
  refresh: (url: string) => Promise<void>;
  onSubmitted?: (url: string, event: string) => void;
}

interface Drawer {
  request?: ReviewRequest;
  open: (request: ReviewRequest) => void;
  close: () => void;
  focus?: { id?: string };
  returnToReview: (id?: string) => void;
  selected?: string;
  select: (id: string) => void;
}

export const ReviewDrawerContext = createContext<Drawer | null>(null);

// A suspended submission keeps its original PR, even after changing stack members.
export function useDockReview(enabled: boolean, review: HeaderReview) {
  const drawer = useContext(ReviewDrawerContext);
  useDockAction('review', enabled && !!drawer && !drawer.request, review.openReview, {
    count: review.draftCount,
    blocked: review.reviewBlocked,
  });
}

// The drawer belongs to the PR workspace. A tab can be suspended, or the selected
// file can belong to a different stack member, without changing the submission.
export function ReviewDrawerProvider({ children }: { children: ReactNode }) {
  return <ReviewDockProvider><DrawerState>{children}</DrawerState></ReviewDockProvider>;
}

function DrawerState({ children }: { children: ReactNode }) {
  const selectPanel = useRequiredDock().select;
  const [request, setRequest] = useState<ReviewRequest>();
  const [focus, setFocus] = useState<Drawer['focus']>();
  const [selected, select] = useState<string>();
  const drawer = useMemo<Drawer>(
    () => ({
      request,
      focus,
      selected,
      select,
      open(next) {
        selectPanel('review');
        if (!request) setRequest(next);
        else {
          if (request.target.url !== next.target.url) {
            toast.add({
              title: `Close the review for PR #${request.target.url.split('/').pop()} before reviewing another PR.`,
            });
          }
          setFocus({});
        }
      },
      close() {
        selectPanel(null);
        setRequest(undefined);
        select(undefined);
        setFocus(undefined);
      },
      returnToReview(id) {
        selectPanel('review');
        if (id) select(id);
        setFocus({ id });
      },
    }),
    [request, focus, selected, selectPanel]
  );
  return <ReviewDrawerContext.Provider value={drawer}>{children}</ReviewDrawerContext.Provider>;
}

export function ReviewWorkspace({
  children,
  onInspect,
}: {
  children: ReactNode;
  onInspect: (file: ChangesInitialFile) => void;
}) {
  const drawer = useContext(ReviewDrawerContext);
  const request = drawer?.request;
  const reviewing = useReviewDock()?.panel === 'review' && !!request;
  const frame = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!request || !el) return;
    const measure = () => {
      const narrow = el.clientWidth < 800 || el.clientHeight < 360;
      setCompact(narrow);
      if (!narrow) setInspecting(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [request]);
  useLayoutEffect(() => setInspecting(false), [request, drawer?.focus]);
  const peek = reviewing && compact && inspecting;
  return (
    <div ref={frame} className="pr-review-split" data-review={reviewing ? (compact ? 'compact' : 'docked') : undefined}>
      {request && drawer && peek && (
        <button className="review-return" onClick={() => drawer.returnToReview(drawer.selected)}>
          <MessageSquare size={14} /> Return to review · PR #{request.target.url.split('/').pop()}
        </button>
      )}
      <div className="pr-review-surface" inert={reviewing && compact && !peek}>
        {children}
      </div>
      {request && drawer && (
        <ReviewSubmission
          request={request}
          onClose={drawer.close}
          open={reviewing && !peek}
          onInspect={(draft) => {
            drawer.select(draft.id);
            if (compact) setInspecting(true);
            onInspect({
              url: request.target.url,
              headSha: request.target.metadata.headSha,
              path: draft.filePath,
              line: draft.startLine ?? draft.line,
              endLine: draft.line,
              side: draft.side === 'LEFT' ? 'before' : 'after',
            });
          }}
        />
      )}
    </div>
  );
}

export function ReviewSubmission({
  request,
  open = true,
  onClose,
  onInspect,
}: {
  request: ReviewRequest;
  open?: boolean;
  onClose: () => void;
  onInspect?: (draft: PendingReviewComment) => void;
}) {
  const drawer = useContext(ReviewDrawerContext);
  const {
    account,
    target: { url, metadata },
    refresh,
    onSubmitted,
  } = request;
  const { drafts, update } = useChangesReviewDrafts(account, url);
  useDockAction('review', !!drawer, () => drawer?.returnToReview(drawer.selected), { count: drafts.length });
  const { headSha, baseSha, baseBranch } = metadata;
  const stale = drafts.some((d) => d.headSha !== headSha || d.baseSha !== baseSha || d.baseBranch !== baseBranch);
  return (
    <ReviewDraftBoundary value={`pending-review:${account}:${url}`}>
      <SubmitReviewDialog
        open={open}
        onOpenChange={onClose}
        comments={drafts}
        onInspect={stale ? undefined : onInspect}
        docked={!!drawer}
        selected={drawer?.selected}
        focusDraft={drawer?.focus}
        stale={stale}
        onEditComment={(id, body) => update((list) => list.map((d) => (d.id === id ? { ...d, body } : d)))}
        onRemoveComment={(id) => update((list) => list.filter((d) => d.id !== id))}
        prUrl={url}
        prTitle={metadata.title}
        headSha={headSha}
        isOwnPr={metadata.author.toLowerCase() === account.toLowerCase()}
        onSubmit={async (event, body) => {
          if (stale) throw new Error('Remove drafts from earlier versions before submitting.');
          const result = await window.electronAPI.submitReview({
            prUrl: url,
            headSha,
            baseSha,
            baseBranch,
            event,
            body,
            comments: drafts.map((d) => ({
              path: d.filePath,
              line: d.line,
              startLine: d.startLine,
              side: d.side,
              body: d.body,
            })),
          });
          // A refresh or cleanup failure after GitHub accepted the review must never offer a second submission.
          const sent = new Set(drafts);
          try {
            await update((list) => list.filter((d) => !sent.has(d)));
          } catch {
            toast.add({
              type: 'error',
              title: 'Review posted. Could not remove local drafts. Remove them before starting another review.',
            });
          }
          markSessionFinished(url);
          onSubmitted?.(url, event);
          void refresh(url);
          return result;
        }}
      />
    </ReviewDraftBoundary>
  );
}
