import { createContext } from 'react';
import { leftOutTagPlaces, reviewTagPlaces, ruleHunkTag, type HunkTag, type HunkTagEntry, type HunkTagPlace } from './hunk-tags';
import { fileCategory } from './file-categories';
import { effectiveFileKinds, fileOverrideKey, OVERRIDE_REASON, pathFileKinds, type FileFilterState, type FileKinds } from './file-kinds';
import type { ReviewGuide } from './types';
import { sourceForPath } from './workbench';

/**
 * Code-class tags for Changes (lib/hunk-tags.ts): the PR's current explanation's tags, by Changes' file (its PR and
 * path) and head, found by place in Changes' own hunks. Hunks no section shows get the rule tags only, which Changes
 * reads from each file itself. An explanation of another head tags nothing (its lines would not match).
 */
export interface ExplainedHunkTags {
  placesFor: (url: string, path: string, headSha: string) => readonly HunkTagPlace[] | undefined;
  /** Each tag the explanation gives, with the Changes files (`url\0path`) that hold it: the filter menu's choices. */
  files: ReadonlyMap<HunkTag, ReadonlySet<string>>;
}

export const HunkTagsContext = createContext<ExplainedHunkTags | undefined>(undefined);

export const tagFileKey = (url: string, path: string) => `${url}\u0000${path}`;

/** The explanation's tags by Changes' file; undefined when no section saved any. */
export function explainedHunkTags(review: ReviewGuide | undefined): ExplainedHunkTags | undefined {
  if (!review) return undefined;
  const byPath = reviewTagPlaces(review.slides);
  // Hunks the rules left out as quiet: Changes shows them, as Chore.
  for (const [filePath, places] of leftOutTagPlaces(review.noiseReduction?.leftOut)) {
    const list = byPath.get(filePath) ?? [];
    for (const place of places) if (!list.some((p) => p.side === place.side && p.line === place.line)) list.push(place);
    byPath.set(filePath, list);
  }
  if (!byPath.size) return undefined;
  const files = new Map<string, { headSha: string; places: HunkTagPlace[] }>();
  const tags = new Map<HunkTag, Set<string>>();
  for (const [filePath, places] of byPath) {
    const { member, path } = sourceForPath(review, filePath);
    const headSha = member?.headSha ?? review.headSha;
    if (!headSha) continue;
    const key = tagFileKey(member?.url ?? review.prUrl, path);
    files.set(key, { headSha, places });
    for (const place of places) {
      const set = tags.get(place.entry.tag) ?? new Set<string>();
      set.add(key);
      tags.set(place.entry.tag, set);
    }
  }
  return {
    placesFor: (url, path, headSha) => {
      const file = files.get(tagFileKey(url, path));
      return file && file.headSha === headSha ? file.places : undefined;
    },
    files: tags,
  };
}

/**
 * An explanation file's code-class rule tag, from the same kinds Changes reads: the kinds generation classified the
 * file with (`ReviewGuide.fileKinds`, Changes' inventory with its generated headers), else its path's, with the
 * reader's current overrides on top, as `effectiveFileKinds` applies them in Changes. An override saved then but
 * removed since no longer counts. The Explanation's diffs, its count line and exports all use this.
 */
export function explanationFileRule(
  review: Pick<ReviewGuide, 'snapshot' | 'prUrl' | 'fileKinds'>,
  filePath: string,
  overrides: FileFilterState['overrides']
): HunkTagEntry | undefined {
  const { member, path } = sourceForPath(review as ReviewGuide, filePath);
  const repo = member?.repo ?? /github\.com\/([^/]+\/[^/]+)\//.exec(review.prUrl)?.[1] ?? '';
  const detected = pathFileKinds(path);
  const saved = review.fileKinds?.[filePath];
  const base: FileKinds = saved
    ? {
        generated: saved.generated.reason === OVERRIDE_REASON ? detected.generated : saved.generated,
        test: saved.test.reason === OVERRIDE_REASON ? detected.test : saved.test,
      }
    : detected;
  return ruleHunkTag({ category: fileCategory(path, effectiveFileKinds(base, overrides[fileOverrideKey(repo, path)])) });
}
