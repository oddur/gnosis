import { changelogReleases, getReleases, releasesUrl, type Release } from './releases';

/**
 * Preview tags. While new features are only in a pre-release, set this to true: the features that the page marks
 * with <PreviewTag /> show a small "Preview" tag, and the download areas show a "Get the preview build" link to the
 * newest pre-release. When those features reach a stable release, set it back to false.
 */
export const SHOW_PREVIEW = false;

export type Platform = 'mac' | 'windows' | 'linux';

export interface Download {
  platform: Platform;
  /** The button text, such as "Download for macOS". */
  label: string;
  /** The file or folder that the button opens. */
  href: string;
  /** The system or package detail, such as "Apple silicon". */
  detail: string;
  /** Other packages for the same system, such as the .rpm for Linux. */
  more: { label: string; href: string }[];
}

const asset = (release: Release | undefined, test: (name: string) => boolean) =>
  release?.assets.find((file) => test(file.name))?.browser_download_url;

/** The latest stable release, its file for each system, and the newest pre-release when it is newer. */
export async function getDownloads() {
  const { releases } = await getReleases();
  const stable = releases.find((release) => !release.prerelease);
  const newest = releases[0];
  const preview = SHOW_PREVIEW && newest?.prerelease ? newest : undefined;
  const latest = stable ? stable.html_url : `${releasesUrl}/latest`;
  const deb = asset(stable, (name) => name.endsWith('.deb'));
  const rpm = asset(stable, (name) => name.endsWith('.rpm'));
  const downloads: Download[] = [
    {
      platform: 'mac',
      label: 'Download for macOS',
      href: asset(stable, (name) => name === 'Gnosis.dmg') ?? latest,
      detail: 'Apple silicon',
      more: [],
    },
    {
      platform: 'windows',
      label: 'Download for Windows',
      href: asset(stable, (name) => name.endsWith('.Setup.exe')) ?? latest,
      detail: 'x64 installer',
      more: [],
    },
    {
      platform: 'linux',
      label: 'Download for Linux',
      href: deb ?? latest,
      detail: deb ? 'x64 .deb' : 'x64',
      more: rpm ? [{ label: '.rpm', href: rpm }] : [],
    },
  ];
  return { stable, preview, downloads, allDownloads: stable ? stable.html_url : releasesUrl };
}

export const brewCommand = 'brew tap oddur/gnosis && brew install --cask gnosis';

/**
 * The release that the homepage's "New in …" line names (components/ReleaseCallout.astro). For the next release,
 * change this value and the highlights in that component.
 */
export const highlightsVersion = '0.43';

/**
 * The "See what's new" link. The changelog page gives each release it shows the id of its tag (pages/changelog.astro),
 * from the same GitHub request. When the built changelog has that release, the link opens it there. When it does not
 * (GitHub did not answer, or the release is not out yet), the link opens the release on GitHub.
 */
export async function getHighlightsNotes(): Promise<string> {
  const tag = `v${highlightsVersion}.0`;
  const { releases } = await getReleases();
  return changelogReleases(releases).some((release) => release.tag_name === tag)
    ? `/changelog/#${tag}`
    : `${releasesUrl}/tag/${tag}`;
}
