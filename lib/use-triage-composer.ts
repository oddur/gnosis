import { useRef, useState } from 'react';

type ReviewForm = 'approve' | 'changes';
type Write = ReviewForm | 'reply';
type Draft = { text?: string; resolve?: boolean };
type Submission = { busy?: Write; error?: string };

/** In-memory only. Navigating away and back keeps a failed draft, but a different thread, review
 * decision or revision must never inherit its text. A write owns the PR until GitHub answers. */
export function useTriageComposer(login: string, url?: string, head?: string, thread?: string) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const [submissions, setSubmissions] = useState<Record<string, Submission>>({});
  const pending = useRef(new Set<string>());
  const pr = JSON.stringify([login, url]);
  const key = (kind: Write) => JSON.stringify([pr, kind, kind === 'reply' ? thread : head]);
  const draft = (kind: Write): Draft => drafts.get(key(kind)) ?? {};
  function edit(kind: Write, change: Draft) {
    const id = key(kind);
    setDrafts((all) => new Map(all).set(id, { ...all.get(id), ...change }));
  }
  async function submit<T>(kind: Write, run: () => Promise<T>, failure: (error: unknown) => string) {
    if (pending.current.has(pr)) return;
    pending.current.add(pr);
    setSubmissions((all) => ({ ...all, [pr]: { busy: kind } }));
    try {
      const value = await run();
      setDrafts((all) => {
        const next = new Map(all);
        next.delete(key(kind));
        return next;
      });
      setSubmissions((all) => ({ ...all, [pr]: {} }));
      return { value };
    } catch (reason) {
      const error = failure(reason);
      setSubmissions((all) => ({ ...all, [pr]: { error } }));
    } finally {
      pending.current.delete(pr);
    }
  }
  return { ...submissions[pr], draft, edit, submit };
}

/** After GitHub accepts the comment, only the optional resolve operation can be retried. */
export async function postTriageReply(
  post: () => Promise<unknown>,
  resolve: (() => Promise<unknown>) | undefined,
  onUnresolved: (reason: unknown, retry: () => Promise<boolean>) => void
) {
  await post();
  if (!resolve) return false;
  const attempt = async (): Promise<boolean> => {
    try {
      await resolve();
      return true;
    } catch (reason) {
      onUnresolved(reason, attempt);
      return false;
    }
  };
  return attempt();
}
