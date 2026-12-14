import { createRoot, type Root } from 'react-dom/client';
import { ExplanationSnapshotView } from '../components/ExplanationSnapshotView';
import { ExplanationUnlock, ExplanationUnlocking, openEncrypted, unlockError, type UnlockError } from '../components/ExplanationUnlock';
import { formatReaderFragment, parseReaderFragment, validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';
import { PassphraseCryptoError, canDecryptHere, checkEncryptedExport, isEncryptedExport, takePassFragment, type EncryptedExport } from '../lib/passphrase-crypto';
import './explanation-reader.css';

/**
 * The exported explanation's page (vite.reader.config.ts): reads the snapshot spliced into the file
 * (lib/explanation-export-html.ts), checks it as untrusted input, and renders it read-only. It loads nothing.
 *
 * An encrypted file (lib/passphrase-crypto.ts) opens on a passphrase screen instead. Once it decrypts, the snapshot
 * takes the same path as a plain file's, so the reader shows exactly what the file would show unencrypted.
 *
 * A link may carry the passphrase (`#pass=…`, Export as HTML's Copy link ending): it is taken out of the URL before
 * anything renders, keeping the other keys (`#pass=…&s=3` leaves `#s=3`), and tried once; a `#pass=` added to the
 * open page is taken out and tried the same way while the passphrase screen shows. The reader never logs it, puts it
 * in the page or title, or stores it, but the browser may still keep the full link in its history and address-bar
 * suggestions. If it fails, the passphrase screen says so. A plain file ignores it.
 */
type Read =
  | { ok: true; snapshot: ExplanationSnapshot }
  | { ok: false; error: string; unsupported?: boolean }
  | { ok: 'locked'; file: EncryptedExport };

function read(): Read {
  // The template's data slot (lib/explanation-export-html.ts): null until an export fills it.
  const value = (window as { GNOSIS_SNAPSHOT?: unknown }).GNOSIS_SNAPSHOT;
  if (value == null) return { ok: false, error: 'This file has no explanation in it.' };
  if (!isEncryptedExport(value)) return validateExplanationSnapshot(value);
  try {
    const file = checkEncryptedExport(value);
    if (!canDecryptHere())
      return {
        ok: false,
        unsupported: true,
        error: 'This browser can’t decrypt the file. Open it in a current version of Chrome, Edge, Firefox or Safari.',
      };
    return { ok: 'locked', file };
  } catch (e) {
    return { ok: false, error: e instanceof PassphraseCryptoError ? e.message : 'The encrypted explanation is damaged.' };
  }
}

function show(root: Root, snapshot: ExplanationSnapshot) {
  delete document.documentElement.dataset.snapshotLocked;
  document.title = `${snapshot.meta.title} · Gnosis explanation`;
  root.render(<ExplanationSnapshotView snapshot={snapshot} />);
}

/** The passphrase a link carries, taken out of the URL at once, whatever the file is. */
function takeLinkPassphrase(): string | undefined {
  const { passphrase, hash } = takePassFragment(window.location.hash);
  if (hash !== window.location.hash) history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}${hash}`);
  return passphrase;
}

function start() {
  const container = document.getElementById('root');
  if (!container) return;
  const linkPassphrase = takeLinkPassphrase();
  // The system's theme before the first render: diagrams read it when they mount.
  document.documentElement.classList.toggle('dark', window.matchMedia('(prefers-color-scheme: dark)').matches);
  // A `#pass=` added to the open page, whatever the file: taken out at once, on popstate (which comes first, and which
  // the reader follows: registered here, before it mounts) and on hashchange. A locked file then tries it.
  let onLinkPassphrase: ((passphrase: string) => void) | undefined;
  const takeOut = () => {
    const passphrase = takeLinkPassphrase();
    if (passphrase !== undefined) onLinkPassphrase?.(passphrase);
  };
  window.addEventListener('popstate', takeOut);
  window.addEventListener('hashchange', takeOut);
  const result = read();
  const root = createRoot(container);
  if (result.ok === true) show(root, result.snapshot);
  else if (result.ok === 'locked') {
    const file = result.file;
    document.documentElement.dataset.snapshotLocked = '';
    const locked = () => document.documentElement.dataset.snapshotLocked !== undefined;
    // One try at a time: a link's passphrase that comes during a try (a link's or a typed one) waits, the newest only,
    // and is tried when that one fails.
    let trying = false;
    let typing = false;
    let pending: string | undefined;
    // A new screen each time, so a link's message is announced again.
    let screens = 0;
    const ask = (initialError?: UnlockError) =>
      root.render(
        <ExplanationUnlock
          key={screens++}
          file={file}
          initialError={initialError}
          onUnlock={(snapshot) => locked() && show(root, snapshot)}
          onBusyChange={(busy) => {
            typing = busy;
            if (!busy) next();
          }}
        />
      );
    const next = () => {
      if (pending === undefined || trying || typing || !locked()) return;
      const passphrase = pending;
      pending = undefined;
      trying = true;
      root.render(<ExplanationUnlocking />);
      openEncrypted(file, passphrase).then(
        (snapshot) => {
          trying = false;
          if (!locked()) return;
          document.documentElement.dataset.snapshotUnlockedBy = 'link';
          show(root, snapshot);
        },
        (e: unknown) => {
          trying = false;
          if (!locked()) return;
          if (pending !== undefined) next();
          else ask(unlockError(e, true));
        }
      );
    };
    onLinkPassphrase = (passphrase) => {
      if (!locked()) return;
      pending = passphrase;
      next();
    };
    if (linkPassphrase === undefined) ask();
    else onLinkPassphrase(linkPassphrase);
  } else {
    document.documentElement.dataset.snapshotError = result.error;
    if (result.unsupported) document.documentElement.dataset.snapshotUnsupported = '';
    root.render(
      <main className="snapshot-error" role="alert">
        <h1>This explanation can’t be shown</h1>
        <p>{result.error}</p>
      </main>
    );
  }
}

// ── A shared link's reader (share/worker/src/pages.ts) ──────────────────────────────────────────────────────────────

/** The fragment keys the reader owns: the section, its stable id, and a code line. */
const READER_KEYS = ['s', 'sid', 'line', 'path'];

/** Only the reader's own keys of a fragment, as `#s=3&sid=…`, or '' when it has none. */
function readerFragment(fragment: string): string {
  const from = parseReaderFragment(fragment);
  const pairs = new Map<string, string>();
  for (const key of READER_KEYS) {
    const value = from.get(key);
    if (value !== undefined) pairs.set(key, value);
  }
  return pairs.size ? `#${formatReaderFragment(pairs)}` : '';
}

/** What the content page's script (share/worker/src/client/content.ts) gives the reader to keep the shell in step. */
interface ShareBridge {
  updateFragment(readerFragment: string): void;
  openFragment(readerFragment: string): void;
}

/**
 * A shared link's page: the content page's script fetches and decrypts the snapshot, then calls
 * `GNOSIS_READER.render`. The snapshot takes the same path as an exported file's: checked as untrusted input, then
 * rendered by the same view. The reader never sees the link's key: it gets only its own fragment keys (`s`, `sid`,
 * `line`, `path`), keeps them in this frame's URL as the exported file does, and reports each change so the shell's
 * address bar shows `#key=…&s=3`.
 */
function startShared(container: HTMLElement) {
  const bridge = () => (window as { GNOSIS_SHARE?: ShareBridge }).GNOSIS_SHARE;
  const original = { push: history.pushState.bind(history), replace: history.replaceState.bind(history) };
  const setFragment = (fragment: string) => original.replace(history.state, '', `${window.location.pathname}${window.location.search}${fragment}`);
  const report = () => bridge()?.updateFragment(readerFragment(window.location.hash));
  // The view moves the section with replaceState and symbol jumps with pushState, which fire no event.
  history.pushState = (...args: Parameters<History['pushState']>) => {
    original.push(...args);
    report();
  };
  history.replaceState = (...args: Parameters<History['replaceState']>) => {
    original.replace(...args);
    report();
  };
  window.addEventListener('popstate', report);
  // A section, line or peek link opened in a new tab (a modifier, or the middle button): this frame's own URL would be
  // a page without the shell or the key, so the shell opens its page at that place instead.
  const newTab = (event: MouseEvent) => {
    const modified = event.type === 'auxclick' ? event.button === 1 : event.button === 0 && (event.metaKey || event.ctrlKey || event.shiftKey);
    // The reader's own links only, as the view writes them (`refreshLinks`): sections, lines and peeks.
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#s="], a[data-target][href^="#"]') : null;
    if (!modified || !link) return;
    event.preventDefault();
    event.stopPropagation();
    bridge()?.openFragment(readerFragment(link.getAttribute('href') ?? ''));
  };
  document.addEventListener('click', newTab, true);
  document.addEventListener('auxclick', newTab, true);
  document.documentElement.classList.toggle('dark', window.matchMedia('(prefers-color-scheme: dark)').matches);
  let root: Root | undefined;
  (window as { GNOSIS_READER?: unknown }).GNOSIS_READER = {
    render(value: unknown, context: { version: number; fragment: string }) {
      const result = validateExplanationSnapshot(value);
      // A root of its own each time: the content page's script writes its messages into the container in between.
      root?.unmount();
      delete document.documentElement.dataset.snapshotError;
      delete document.documentElement.dataset.snapshotReady;
      const mount = document.createElement('div');
      container.replaceChildren(mount);
      root = createRoot(mount);
      if (!result.ok) {
        document.documentElement.dataset.snapshotError = result.error;
        root.render(
          <main className="snapshot-error" role="alert">
            <h1>This explanation can’t be shown</h1>
            <p>{result.error}</p>
          </main>
        );
        return null;
      }
      setFragment(readerFragment(context.fragment));
      document.title = `${result.snapshot.meta.title} · Gnosis explanation`;
      root.render(<ExplanationSnapshotView key={context.version} shared snapshot={result.snapshot} />);
      return result.snapshot.meta.title;
    },
    /** Takes the view down before the content page shows a message in its place. */
    unmount() {
      root?.unmount();
      root = undefined;
      delete document.documentElement.dataset.snapshotError;
      delete document.documentElement.dataset.snapshotReady;
    },
    /** A new fragment from the shell (typed, or Back and Forward): the view follows it as it follows popstate. */
    follow(fragment: string) {
      const next = readerFragment(fragment);
      if (next === readerFragment(window.location.hash)) return;
      setFragment(next);
      window.dispatchEvent(new PopStateEvent('popstate'));
    },
  };
}

const sharedContainer = document.body?.dataset.link ? document.getElementById('root') : null;
if (sharedContainer) startShared(sharedContainer);
else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
