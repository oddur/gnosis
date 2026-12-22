import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changelogReleases, type Release } from '../site/src/lib/releases';

const release = (tag_name: string, prerelease: boolean, published_at: string): Release => ({
  tag_name,
  prerelease,
  published_at,
  name: null,
  body: null,
  html_url: '',
  draft: false,
  assets: [],
});

// The changelog hides a pre-release when a stable release of the same or a higher version exists, by version, not by
// date: a beta published after its stable release is still hidden.
void test('the changelog hides pre-releases that a stable release includes', () => {
  const tags = changelogReleases([
    release('v0.44.0-beta.1', true, '2026-12-14T00:00:00Z'),
    release('v0.43.0-beta.23', true, '2026-12-13T00:00:00Z'),
    release('v0.43.0', false, '2026-12-12T21:39:36Z'),
    release('v0.43.0-beta.22', true, '2026-12-12T21:35:16Z'),
    release('v0.42.1-beta.1', true, '2026-12-01T00:00:00Z'),
    release('v0.42.0', false, '2026-11-27T11:20:13Z'),
    release('v.0.16.0', false, '2026-02-26T01:41:52Z'),
  ]).map((entry) => entry.tag_name);
  assert.deepEqual(tags, ['v0.44.0-beta.1', 'v0.43.0', 'v0.42.0', 'v.0.16.0']);
});

void test('with no stable release, every pre-release shows', () => {
  const tags = changelogReleases([release('v0.1.0-beta.2', true, '2026-01-02T00:00:00Z')]).map(
    (entry) => entry.tag_name
  );
  assert.deepEqual(tags, ['v0.1.0-beta.2']);
});
