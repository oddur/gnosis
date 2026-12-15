import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ActivityStep, ActivityTask } from '../lib/activity';
import type { ReviewGuide, Slide } from '../lib/types';

/** Only the arrival of content requires another themed draft over IPC. Titles, errors and queue
 * transitions are already in Activity. Use identities, since topics need not finish in order. */
export function liveContent(task?: ActivityTask) {
  const topics = task?.steps?.find((step) => step.id === 'topics')?.subtasks ?? [];
  const ready = topics.flatMap((topic) => (topic.status === 'done' && topic.slideId ? [topic.slideId] : []));
  const diagrams = task?.steps?.find((step) => step.id === 'diagrams')?.subtasks ?? [];
  const finished = diagrams.filter((d) => ['done', 'warning', 'cancelled'].includes(d.status));
  return {
    topics,
    ready,
    revision: ready.length ? JSON.stringify([ready, finished.map((d) => [d.id, d.status])]) : undefined,
  };
}

/** A run may end between two draft reads. Keep work already visible, but never leave a stopped
 * topic claiming to be writing. The full error and retry belong to its progress row. */
export function livePlaceholders(draft: ReviewGuide, topics: ActivityStep[], stopped: boolean): ReviewGuide {
  const byId = new Map(topics.map((topic) => [topic.slideId, topic]));
  let changed = false;
  const slides = draft.slides.map((slide) => {
    if (!slide.draftStatus) return slide;
    const topic = byId.get(slide.id);
    const status: Slide['draftStatus'] =
      stopped || topic?.status === 'failed' ? 'failed' : topic?.status === 'running' ? 'writing' : undefined;
    if (!status || slide.draftStatus === status) return slide;
    changed = true;
    return { ...slide, draftStatus: status, draftError: topic?.error };
  });
  return changed ? { ...draft, slides } : draft;
}

interface Snapshot {
  id: string;
  revision: string;
  draft?: ReviewGuide;
  error?: string;
}

/** One read at a time. If several topics finish during a read, the next effect requests just
 * the latest snapshot. Never replace a visible draft with a transient miss at the end of a run. */
export function useLiveExplanation(
  id: string | undefined,
  task: ActivityTask | undefined,
  enabled: boolean,
  stopped: boolean
) {
  const { topics, ready, revision } = useMemo(() => liveContent(task), [task]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [pending, setPending] = useState<Pick<Snapshot, 'id' | 'revision'>>();
  const current = snapshot?.id === id ? snapshot : undefined;
  // Release the potentially large themed draft when a different build or the saved reader takes over.
  useEffect(() => {
    setSnapshot((old) => (old?.id === id ? old : undefined));
    setPending((old) => (old?.id === id ? old : undefined));
  }, [id]);
  useEffect(() => {
    if (!enabled || !id || !revision || pending?.id === id || current?.revision === revision) return;
    if (!window.electronAPI.loadDraftReview) return;
    setPending({ id, revision });
  }, [enabled, id, revision, pending, current]);

  useEffect(() => {
    if (!pending || pending.id !== id || !enabled) return;
    let stale = false;
    const finish = (draft?: ReviewGuide, error?: string) => {
      if (stale) return;
      setSnapshot((previous) => ({
        ...pending,
        draft: draft ?? (previous?.id === id ? previous.draft : undefined),
        error,
      }));
      setPending(undefined);
    };
    void window.electronAPI.loadDraftReview(pending.id).then(
      (draft) =>
        draft?.reviewId === id && draft.draft && draft.slides.some((slide) => !slide.draftStatus)
          ? finish(draft)
          : finish(undefined, 'The draft isn’t available yet.'),
      (reason: unknown) => finish(undefined, reason instanceof Error ? reason.message : String(reason))
    );
    return () => {
      stale = true;
    };
    // Finish this read even when the content revision advances. The next read catches up.
  }, [pending, id, enabled]);

  const draft = useMemo(
    () => current?.draft && livePlaceholders(current.draft, topics, stopped),
    [current?.draft, topics, stopped]
  );
  const retry = useCallback(() => setSnapshot((old) => old && { ...old, error: undefined, revision: '' }), []);
  return { draft, ready, topics, error: enabled ? current?.error : undefined, retry };
}
