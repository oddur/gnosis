import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ActivityService } from './activity-service';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { usageTarget } from '../lib/model-usage';
import { withUsageFeature } from '../lib/model-usage-scope';
import { PROVIDERS, type Provider } from '../lib/models';
import { explanationModel } from '../lib/explanation-options';
import { BRIEF_MIN_SECTIONS, briefActivityNote, readSavedBrief } from '../lib/explanation-brief';
import { writeExplanationBrief } from '../lib/explanation-brief-pass';
import { computeKnownFacts, factSource } from '../lib/known-facts';
import { withoutCheckMarks } from '../lib/narrative-review';
import type { Preferences, ReviewGuide } from '../lib/types';

/**
 * Write Brief (lib/explanation-brief.ts): the Brief pass alone, on a saved explanation that has none: an older one, or
 * one whose Brief failed. It is the pass generation runs (lib/explanation-brief-pass.ts), with its checks, grounding
 * and one tighten, written with the explanation's own provider, model and effort. It saves `brief`, or
 * `briefUnavailable` with the reason, into the review file, and the reader reloads (`briefAt`).
 *
 * As Draw and the cross-check do, it refuses to start while the provider's usage pause holds, and a limit reached
 * while it runs pauses the provider and saves nothing. Cancelled, it saves nothing. An explanation regenerated,
 * deleted or changed while it ran saves nothing either.
 */

/**
 * `written` and `unavailable` were saved (or a valid Brief was already there: `written`, untouched). `skipped` saved
 * nothing, with why. `cancelled` saved nothing: the reader, Activity, a regeneration or a delete stopped it.
 */
export type WriteBriefResult =
  | { status: 'written' }
  | { status: 'unavailable'; reason: string }
  | { status: 'skipped'; reason: string }
  | { status: 'cancelled' };

export const WRITE_BRIEF_OFF = 'Write a Brief is off in Settings.';

interface Dependencies {
  reviewsDir: () => string;
  preferences: () => Preferences;
  activity?: Pick<ActivityService, 'start' | 'update' | 'finish'>;
  provider?: typeof getProvider;
  /** Whether a provider's CLI is installed: the explanation's provider is used or Write Brief fails, by name. */
  installed: (provider: Provider) => boolean;
  /** The provider's usage pause, as a notice, while it holds: Write Brief does not start. */
  paused: (provider: Provider) => string | undefined;
  /** A failed call: whether it paused the provider (a usage or rate limit), noted for the rest of the app. */
  pauseFrom: (provider: Provider, error: unknown) => boolean;
  /** The saved explanation changed: tell its readers (main's `briefAt`). */
  saved: (reviewId: string) => void;
  /** The repository's default model choice for this explanation, as generation reads it (main's explanationDefaults). */
  repositoryModel?: (review: ReviewGuide) => Parameters<typeof explanationModel>[2];
}

/** What the Brief is written from: the sections' text and the overview. A change to these makes the Brief stale. */
function fingerprint(review: ReviewGuide): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        review.summary,
        review.slides.map((slide) => [slide.id, slide.title, withoutCheckMarks(slide.narrative), slide.details ?? '']),
      ])
    )
    .digest('hex');
}

const REVIEW_ID = /^[a-zA-Z0-9-]{1,100}$/;

export function createBriefService(deps: Dependencies) {
  const running = new Map<string, { controller: AbortController; promise: Promise<WriteBriefResult> }>();
  const load = (file: string): ReviewGuide => JSON.parse(fs.readFileSync(file, 'utf8')) as ReviewGuide;

  async function run(reviewId: string, controller: AbortController, taskId: string): Promise<WriteBriefResult> {
    const signal = controller.signal;
    const file = path.join(deps.reviewsDir(), `${reviewId}.json`);
    const review = load(file);
    if (review.draft || review.slides.length < BRIEF_MIN_SECTIONS)
      throw new Error('Only an explanation with two or more sections gets a Brief.');
    // A valid Brief is never replaced: Retry on an old Activity row, a second window or an older version's reader.
    if (readSavedBrief(review.brief, review.slides.length)) return { status: 'written' };
    const revision = fingerprint(review);
    const prefs = deps.preferences();
    if (prefs.writeBrief === false) return { status: 'skipped', reason: WRITE_BRIEF_OFF };
    // The explanation's own provider, model and effort, as Draw uses (src/main.ts); else the repository's default, as
    // generation uses; else the review model in Settings.
    const { provider, model, effort } = explanationModel(
      { ...(review.explanationOptions ?? {}), ...(review.generatedWith ?? {}) },
      { provider: prefs.provider, model: prefs.model, effort: prefs.effort, thinking: prefs.thinking },
      deps.repositoryModel?.(review)
    );
    if (!deps.installed(provider))
      throw new Error(`${PROVIDERS[provider].label} was not found. Open Settings → Integrations for AI setup.`);
    const pause = deps.paused(provider);
    if (pause) throw new Error(pause);
    deps.activity?.start(
      { id: taskId, kind: 'review', title: 'Write Brief', detail: review.prTitle, model, reviewId },
      { cancel: () => controller.abort(new Error('Write Brief cancelled.')), retry: () => service.write(reviewId) }
    );
    let pausedBy: Error | undefined;
    const generate = (options: GenerateOptions) =>
      withUsageFeature('write-brief', usageTarget(review.prUrl), () => (deps.provider ?? getProvider)(provider).generate(options))
        .catch((error: unknown) => {
          if (!signal.aborted && deps.pauseFrom(provider, error))
            pausedBy = error instanceof Error ? error : new Error('The AI provider’s usage limit was reached.');
          throw error;
        });
    const hunks = review.slides.flatMap((slide) => slide.diffHunks);
    const written = await writeExplanationBrief(
      {
        title: review.prTitle,
        description: review.prDescription ?? '',
        overview: review.summary,
        sections: review.slides.map((slide) => ({
          title: slide.title,
          narrative: withoutCheckMarks(slide.narrative),
          ...(slide.details ? { details: slide.details } : {}),
        })),
        findings: review.findings,
        // What the saved explanation keeps of its writers' sources: the diff and the sections' context snippets. The
        // research findings' cited lines are not saved, so their ids are known but ground no names.
        sources: {
          diff: hunks,
          context: review.slides.flatMap((slide) => slide.contextSnippets ?? []),
          findings: (review.findings ?? []).map((finding) => ({ id: finding.id, kind: finding.kind, text: '' })),
          author: [review.prDescription],
          // Known facts from what the saved explanation keeps: its files, head and sections. Commits are not saved, so
          // {{commits}} is unknown here and its sentence goes; an explanation saved without its files knows no counts.
          ...(review.changedFiles
            ? {
                facts: factSource(
                  computeKnownFacts({
                    files: review.changedFiles.map((file) => ({ path: file.filename, status: file.status, additions: file.additions, deletions: file.deletions })),
                    ...(review.local ? {} : { headSha: review.headSha }),
                    sections: review.slides.length,
                    sectionAlternatives: [review.slides.filter((slide) => slide.id !== 'other-changes').length],
                    hunkTags: review.slides.flatMap((slide) => Object.values(slide.hunkTags ?? {}).map((entry) => entry.tag)),
                  })
                ),
              }
            : {}),
        },
      },
      { model, effort, conventions: prefs.instructions, signal, generate }
    );
    signal.throwIfAborted();
    // A usage limit is not a reason the Brief failed: nothing is saved, and Write Brief can run once the pause ends.
    if (pausedBy) throw pausedBy;
    if (!fs.existsSync(file)) throw new Error('This explanation was deleted.');
    const current = load(file);
    if (fingerprint(current) !== revision)
      throw new Error('The explanation changed while its Brief was being written. Try Write Brief again.');
    // Another run saved a valid Brief meanwhile: keep it.
    if (readSavedBrief(current.brief, current.slides.length)) {
      deps.activity?.finish(taskId, 'completed', 'Brief already written');
      return { status: 'written' };
    }
    if ('brief' in written) {
      current.brief = written.brief;
      delete current.briefUnavailable;
    } else {
      delete current.brief;
      current.briefUnavailable = written.unavailable;
    }
    // Write beside the file and rename over it, as Draw does, so no reader sees a partial file.
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(current));
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    deps.saved(reviewId);
    if ('brief' in written) {
      deps.activity?.finish(taskId, 'completed', briefActivityNote(written.brief, written.rewritten, written.facts));
      return { status: 'written' };
    }
    console.warn(`[brief] ${reviewId}: ${written.unavailable}`);
    deps.activity?.finish(taskId, 'completed', 'Brief unavailable', [written.unavailable]);
    return { status: 'unavailable', reason: written.unavailable };
  }

  const service = {
    /** Writes the Brief of a saved explanation. A second request while one runs shares it. */
    write(reviewId: string): Promise<WriteBriefResult> {
      if (typeof reviewId !== 'string' || !REVIEW_ID.test(reviewId)) throw new Error('Invalid explanation.');
      const active = running.get(reviewId);
      if (active && !active.controller.signal.aborted) return active.promise;
      const controller = new AbortController();
      const taskId = `brief:${reviewId}:${randomUUID()}`;
      const promise = run(reviewId, controller, taskId)
        .catch((error: unknown) => {
          const cancelled = controller.signal.aborted;
          deps.activity?.finish(taskId, cancelled ? 'cancelled' : 'failed', cancelled ? 'Cancelled' : error instanceof Error ? error.message : String(error));
          // A cancel is an outcome, not an error, wherever it came from.
          if (cancelled) return { status: 'cancelled' } as const;
          throw error instanceof Error ? error : new Error(String(error));
        })
        .finally(() => {
          if (running.get(reviewId)?.controller === controller) running.delete(reviewId);
        });
      running.set(reviewId, { controller, promise });
      return promise;
    },
    /** Stops a running Write Brief: from the reader, or when its explanation is regenerated or deleted. */
    cancel(reviewId: string | undefined) {
      if (reviewId) running.get(reviewId)?.controller.abort(new Error('Write Brief cancelled.'));
    },
    /** Stops every running Write Brief: all explanations were deleted. */
    cancelAll() {
      for (const active of running.values()) active.controller.abort(new Error('Write Brief cancelled.'));
    },
    isRunning(reviewId: string) {
      const active = running.get(reviewId);
      return !!active && !active.controller.signal.aborted;
    },
  };
  return service;
}
