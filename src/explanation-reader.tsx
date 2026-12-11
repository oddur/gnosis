import { createRoot, type Root } from 'react-dom/client';
import { ExplanationSnapshotView } from '../components/ExplanationSnapshotView';
import { ExplanationUnlock, ExplanationUnlocking, openEncrypted, unlockError, type UnlockError } from '../components/ExplanationUnlock';
import { validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';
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

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
