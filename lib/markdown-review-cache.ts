import { approximateBytes } from './byte-cache';
import type { MarkdownReview, MarkdownReviewRequest } from './markdown-review';
// Immutable revision keys, bounded by entry count and document length. Full ASTs live in the backend's byte-bounded cache.
const cached = new Map<string, MarkdownReview>();
const pending = new Map<string, Promise<MarkdownReview>>();
/** The file each key renders, so another edit style of a file replaces it rather than another file. */
const files = new Map<string, string>();
let epoch = 0;
export function clearMarkdownReviews() {
  epoch++;
  cached.clear();
  files.clear();
  pending.clear();
}
export const peekMarkdownReview = (key: string) => cached.get(key);
/** Rendered Markdown files held and their estimated size, for the diagnostics export (#355). */
export const markdownReviewCacheStats = () => ({ entries: cached.size, bytes: approximateBytes([...cached.values()]) });
export function prepareMarkdownReview(
  key: string,
  request: MarkdownReviewRequest,
  file?: string
): Promise<MarkdownReview> {
  const value = cached.get(key);
  if (value) return Promise.resolve(value);
  const existing = pending.get(key);
  if (existing) return existing;
  const started = epoch;
  const work = window.electronAPI
    .renderMarkdownReview(request)
    .then((result) => {
      if (started !== epoch) throw new Error('The GitHub account changed. Reopen this file.');
      if (file !== undefined) {
        for (const [other, of] of files)
          if (of === file && other !== key) {
            cached.delete(other);
            files.delete(other);
          }
        files.set(key, file);
      }
      cached.set(key, result);
      while (cached.size > 8) {
        const oldest = cached.keys().next().value;
        if (oldest === undefined) break;
        cached.delete(oldest);
        files.delete(oldest);
      }
      return result;
    })
    .finally(() => {
      if (pending.get(key) === work) pending.delete(key);
    });
  pending.set(key, work);
  return work;
}
