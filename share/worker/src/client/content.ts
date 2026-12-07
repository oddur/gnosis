import {
  ShareCryptoError,
  decryptPayload,
  formatShareFragment,
  importShareKey,
  parseShareFragment,
} from '../../../../lib/share-crypto';

/**
 * The content page's script (src/pages.ts `contentPage`), bundled by scripts/build-client.mjs. It runs in the sandboxed
 * frame on the content origin:
 *
 *   1. tells the shell it is ready; the shell answers with its URL fragment (`#key=…&s=3&v=2`);
 *   2. fetches the link's metadata, then the chosen version's envelope (`v=` or the latest), from its own origin;
 *   3. decrypts it with the key from the fragment and hands the snapshot to the reader.
 *
 * It takes messages only from the shell's origin and its parent window, and the key never leaves this frame.
 */

interface Metadata {
  id: string;
  deleted: boolean;
  reason?: string;
  latest: number | null;
  versions: { n: number; size: number; createdAt: string }[];
}

interface Reader {
  render(snapshot: unknown, context: { version: number; versions: Metadata['versions']; section: string | null }): void;
  section?(section: string | null): void;
}

const linkId = document.body.dataset.link ?? '';
const shellOrigin = document.body.dataset.shell ?? '';
let opened: { key: string; version: number } | null = null;

function show(title: string, text: string) {
  const root = document.getElementById('root');
  if (!root) return;
  const heading = document.createElement('h1');
  heading.textContent = title;
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  root.replaceChildren(heading, paragraph);
}

/**
 * INTEGRATION POINT (PR #715): the reader registers `window.GNOSIS_READER`; until it does, the placeholder shows the
 * snapshot's title so the whole path (fetch, decrypt, parse) can be tested.
 */
function renderSnapshot(snapshot: unknown, version: number, metadata: Metadata, section: string | null) {
  const reader = (window as { GNOSIS_READER?: Reader }).GNOSIS_READER;
  if (reader) {
    reader.render(snapshot, { version, versions: metadata.versions, section });
    return;
  }
  const meta = (snapshot as { meta?: { title?: unknown } } | null)?.meta;
  const title = typeof meta?.title === 'string' ? meta.title.slice(0, 300) : 'Gnosis explanation';
  show(
    title,
    `Version ${version} of ${metadata.versions.length} decrypted. The explanation reader is not part of this page yet.`
  );
  document.documentElement.dataset.shareReady = String(version);
  parent.postMessage({ type: 'gnosis-title', title: `${title} · Gnosis explanation` }, shellOrigin);
}

/** A retryable failure: the server or the network, not the link. */
class LoadError extends Error {}

/** Each fragment starts a new open; a newer one makes the older one's results stale, and they are dropped. */
let generation = 0;
/**
 * The fragment of the open that last rendered (or moved to a section of what is shown). Section updates build on it,
 * so they keep the key and version of what the reader actually shows, whatever arrived since.
 */
let renderedFragment = '';

async function open(fragment: string, mine: number) {
  const current = () => mine === generation;
  const pairs = parseShareFragment(fragment);
  const keyText = pairs.get('key');
  if (!keyText) {
    show('This link is missing its key', 'Shared explanation links end in #key=…. Ask for the full link.');
    return;
  }
  const requested = Number(pairs.get('v'));
  if (opened && opened.key === keyText && (!requested || requested === opened.version)) {
    renderedFragment = fragment;
    (window as { GNOSIS_READER?: Reader }).GNOSIS_READER?.section?.(pairs.get('s') ?? null);
    return;
  }
  const response = await fetch(`/api/links/${linkId}`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!current()) return;
  if (response.status === 404) {
    show('This link does not exist', 'Check that you have the whole link.');
    return;
  }
  if (!response.ok && response.status !== 410) throw new LoadError();
  const metadata = (await response.json()) as Metadata;
  if (!current()) return;
  if (metadata.deleted) {
    if (metadata.reason === 'expired') show('This link has expired', 'Its owner shared it for a limited time.');
    else if (metadata.reason === 'removed') show('This explanation was removed', 'It was taken down after a report.');
    else show('This explanation was deleted by its owner', 'Ask them for a new link.');
    return;
  }
  const version = requested && metadata.versions.some((item) => item.n === requested) ? requested : metadata.latest;
  if (!version) {
    show('This link has no versions', 'Ask its owner to share it again.');
    return;
  }
  const key = await importShareKey(keyText);
  const blob = await fetch(`/api/links/${linkId}/versions/${version}`, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!current()) return;
  if (blob.status === 404 || blob.status === 410) {
    show('This version is not available', 'Open the link again for the latest version.');
    return;
  }
  if (!blob.ok) throw new LoadError();
  const snapshot = await decryptPayload(await blob.json(), key);
  if (!current()) return;
  opened = { key: keyText, version };
  renderedFragment = fragment;
  renderSnapshot(snapshot, version, metadata, pairs.get('s') ?? null);
}

function fail(error: unknown) {
  if (error instanceof ShareCryptoError) show('This explanation can’t be opened', error.message);
  else if (error instanceof LoadError)
    show('This explanation didn’t load', 'The server had a problem. Reload the page to try again.');
  else show('This explanation can’t be opened', 'Check your connection and reload the page.');
}

addEventListener('message', (event: MessageEvent) => {
  if (event.origin !== shellOrigin || event.source !== parent) return;
  const data = event.data as { type?: unknown; fragment?: unknown } | null;
  if (data?.type !== 'gnosis-fragment' || typeof data.fragment !== 'string') return;
  const mine = ++generation;
  open(data.fragment, mine).catch((error: unknown) => {
    if (mine === generation) fail(error);
  });
});

/**
 * For the reader: keep the shell's address bar in step with the section. It builds on the fragment of the
 * open that last rendered, so the key (and `v=`) of what is shown is always kept.
 */
(window as { GNOSIS_SHARE?: unknown }).GNOSIS_SHARE = {
  updateSection(section: string) {
    const pairs = parseShareFragment(renderedFragment);
    if (!pairs.has('key')) return;
    pairs.set('s', section);
    renderedFragment = `#${formatShareFragment(pairs)}`;
    parent.postMessage({ type: 'gnosis-fragment-update', fragment: formatShareFragment(pairs) }, shellOrigin);
  },
};

const reportButton = document.getElementById('report-send');
reportButton?.addEventListener('click', () => {
  const field = document.getElementById('report-reason') as HTMLTextAreaElement | null;
  const status = document.getElementById('report-status');
  const reason = field?.value.trim() ?? '';
  if (!reason || !status) return;
  fetch(`/api/report/${linkId}`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  })
    .then((response) => {
      status.textContent = response.ok ? 'Thank you. The report was sent.' : 'The report could not be sent.';
    })
    .catch(() => {
      status.textContent = 'The report could not be sent.';
    });
});

if (window.parent === window) show('Open this link in full', 'Shared explanations open at gnosis.to.');
else parent.postMessage({ type: 'gnosis-ready' }, shellOrigin);
