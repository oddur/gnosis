import type { ExplanationView } from './explanation-brief';

/**
 * The Explanation tab's Brief · Full choice, remembered per repository in preferences (`explanationViews`), as other
 * per-repository explanation choices are. Only Brief is saved: Full is the default, so a repository that switches
 * back to Full drops its entry. Pure, for the renderer and main.
 */

/** The repository an explanation belongs to: `owner/name` in lower case, or `local:<path>` for local work. */
export function explanationViewRepository(prUrl: string): string | undefined {
  if (prUrl.startsWith('local:')) {
    const path = prUrl.slice('local:'.length).split('#')[0];
    return path ? `local:${path}` : undefined;
  }
  const match = /github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(prUrl);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined;
}

const MAX_REPOSITORIES = 1000;

/** The saved map, checked: string keys of a sane length, and only the value `'brief'`. */
export function normalizeExplanationViews(value: unknown): Record<string, 'brief'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([repo, view]) => view === 'brief' && !!repo && repo.length <= 4096)
      // The newest choices are last (`withExplanationView` adds at the end): keep those.
      .slice(-MAX_REPOSITORIES)
      .map(([repo]) => [repo, 'brief' as const])
  );
}

/** The view a repository opens explanations in. */
export function explanationViewFor(views: unknown, repo: string | undefined): ExplanationView {
  return repo && normalizeExplanationViews(views)[repo] === 'brief' ? 'brief' : 'full';
}

/** The saved map with this repository's choice. */
export function withExplanationView(views: unknown, repo: string, view: ExplanationView): Record<string, 'brief'> {
  const others = Object.entries(normalizeExplanationViews(views)).filter(([key]) => key !== repo);
  return normalizeExplanationViews(Object.fromEntries(view === 'brief' ? [...others, [repo, 'brief' as const]] : others));
}
