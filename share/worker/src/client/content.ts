import {
  ShareCryptoError,
  decryptPayload,
  formatShareFragment,
  importShareKey,
  parseShareFragment,
} from '../../../../lib/share-crypto';

/**
 * The content page's script (src/pages.ts `contentPage`), bundled by scripts/build-client.mjs. It runs in the sandboxed
 * frame on the content origin, after the reader's script (src/explanation-reader.tsx), which registers the reader:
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

/**
 * The reader (src/explanation-reader.tsx, inlined before this script). It gets the decrypted snapshot and only the
 * reader's own fragment keys, never the key, and answers with the snapshot's title, or null when it can't show it.
 */
interface Reader {
  render(
    snapshot: unknown,
    context: { version: number; versions: Metadata['versions']; fragment: string }
  ): string | null;
  follow(fragment: string): void;
  /** Takes the view down (its listeners too) before a message replaces it. */
  unmount(): void;
}

/** The fragment keys the reader owns. Everything else (`key`, `v`) stays in this script. */
const READER_KEYS = ['s', 'sid', 'line', 'path'];

/** A fragment's reader keys only: what the reader may see and change. */
function readerPart(fragment: string): string {
  const from = parseShareFragment(fragment);
  const pairs = new Map<string, string>();
  for (const key of READER_KEYS) {
    const value = from.get(key);
    if (value !== undefined) pairs.set(key, value);
  }
  return formatShareFragment(pairs);
}

const reader = () => (window as { GNOSIS_READER?: Reader }).GNOSIS_READER;

const linkId = document.body.dataset.link ?? '';
const shellOrigin = document.body.dataset.shell ?? '';
let opened: { key: string; version: number } | null = null;

function show(title: string, text: string) {
  // Nothing is shown any more: the next fragment with the same key opens again rather than moving a view that is gone.
  opened = null;
  // Shown only for the newest open (older ones stop before): it has finished.
  settled = generation;
  delete document.documentElement.dataset.shareReady;
  reader()?.unmount();
  const root = document.getElementById('root');
  if (!root) return;
  const heading = document.createElement('h1');
  heading.textContent = title;
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  // The reader's own message box (src/explanation-reader.css `.snapshot-error`).
  const box = document.createElement('div');
  box.className = 'snapshot-error';
  box.setAttribute('role', 'alert');
  box.append(heading, paragraph);
  root.replaceChildren(box);
}

/** Hands the snapshot to the reader, and the title it shows to the shell. */
function renderSnapshot(snapshot: unknown, version: number, metadata: Metadata, fragment: string) {
  const view = reader();
  if (!view) {
    show('This explanation can’t be opened', 'The reader did not load. Reload the page to try again.');
    return;
  }
  const title = view.render(snapshot, { version, versions: metadata.versions, fragment: readerPart(fragment) });
  if (title === null) return;
  document.documentElement.dataset.shareReady = String(version);
  parent.postMessage({ type: 'gnosis-title', title: `${title.slice(0, 300)} · Gnosis explanation` }, shellOrigin);
}

/** A retryable failure: the server or the network, not the link. */
class LoadError extends Error {}

/** Each fragment starts a new open; a newer one makes the older one's results stale, and they are dropped. */
let generation = 0;
/** The last open that finished. While a newer one loads, the reader's place changes are dropped: they would build on
 * the fragment of what is still shown, and undo the newer one's `v=` or key in the shell. */
let settled = 0;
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
    settled = mine;
    reader()?.follow(readerPart(fragment));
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
  settled = mine;
  renderSnapshot(snapshot, version, metadata, fragment);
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
  open(data.fragment, mine)
    .catch((error: unknown) => {
      if (mine === generation) fail(error);
    })
    .finally(() => {
      if (mine === generation) settled = mine;
    });
});

/**
 * For the reader: keep the shell's address bar in step with the reader's place (`s`, `sid`, `line`, `path`). It builds
 * on the fragment of the open that last rendered, so the key (and `v=`) of what is shown is always kept, and the
 * reader can neither drop nor change them.
 */
/** The fragment of what is shown, with the reader's keys from `fragment`: the key and `v=` always kept. */
function withReaderKeys(fragment: string): string | null {
  if (settled !== generation) return null;
  const pairs = parseShareFragment(renderedFragment);
  if (!pairs.has('key') || typeof fragment !== 'string') return null;
  const next = parseShareFragment(fragment);
  for (const name of READER_KEYS) {
    const value = next.get(name);
    if (value === undefined) pairs.delete(name);
    else pairs.set(name, value);
  }
  return formatShareFragment(pairs);
}

(window as { GNOSIS_SHARE?: unknown }).GNOSIS_SHARE = {
  updateFragment(fragment: string) {
    const text = withReaderKeys(fragment);
    if (text === null || `#${text}` === renderedFragment) return;
    renderedFragment = `#${text}`;
    parent.postMessage({ type: 'gnosis-fragment-update', fragment: text }, shellOrigin);
  },
  /** A section or line link opened in a new tab: the shell opens its own page there, with the key. */
  openFragment(fragment: string) {
    const text = withReaderKeys(fragment);
    if (text !== null) parent.postMessage({ type: 'gnosis-open', fragment: text }, shellOrigin);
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
