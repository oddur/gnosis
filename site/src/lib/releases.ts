export interface Release {
  tag_name: string;
  name: string | null;
  body: string | null;
  published_at: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; browser_download_url: string }[];
}
export const releasesUrl = 'https://github.com/oddur/gnosis/releases';
/** The site reads one page of releases. `more` says that GitHub has a next page, for the changelog's last link. */
const PER_PAGE = 20;

/** The numeric version of a tag, such as [0, 43, 0] for v0.43.0-beta.22. */
function versionOf(tag: string): number[] {
  return (/\d+(?:\.\d+)*/.exec(tag)?.[0] ?? '').split('.').map(Number);
}
function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * The releases that the changelog shows. A stable release includes its pre-releases, so a pre-release is hidden when
 * a stable release of the same or a higher version exists (v0.43.0 hides v0.43.0-beta.22). A pre-release of a newer
 * version stays.
 */
export function changelogReleases(releases: Release[]): Release[] {
  const stable = releases.filter((release) => !release.prerelease).map((release) => versionOf(release.tag_name));
  return releases.filter(
    (release) =>
      !release.prerelease || !stable.some((version) => compareVersions(version, versionOf(release.tag_name)) >= 0)
  );
}
let request: Promise<{ releases: Release[]; unavailable: boolean; more: boolean }> | undefined;
export function getReleases() {
  return (request ??= (async () => {
    try {
      const headers: Record<string, string> = { 'User-Agent': 'gnosis-site', Accept: 'application/vnd.github+json' };
      if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
      const response = await fetch(`https://api.github.com/repos/oddur/gnosis/releases?per_page=${PER_PAGE}`, {
        headers,
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
      const data = (await response.json()) as Release[];
      return {
        releases: data.filter((release) => !release.draft),
        unavailable: false,
        more: /rel="next"/.test(response.headers.get('link') ?? ''),
      };
    } catch {
      return { releases: [], unavailable: true, more: false };
    }
  })());
}
