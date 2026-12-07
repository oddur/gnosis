import { createRoot } from 'react-dom/client';
import { ExplanationSnapshotView } from '../components/ExplanationSnapshotView';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import './explanation-reader.css';

/**
 * The exported explanation's page (vite.reader.config.ts): reads the snapshot spliced into the file
 * (lib/explanation-export-html.ts), checks it as untrusted input, and renders it read-only. It loads nothing.
 */
function read(): { ok: true; snapshot: import('../lib/explanation-snapshot').ExplanationSnapshot } | { ok: false; error: string } {
  // The template's data slot (lib/explanation-export-html.ts): null until an export fills it.
  const value = (window as { GNOSIS_SNAPSHOT?: unknown }).GNOSIS_SNAPSHOT;
  if (value == null) return { ok: false, error: 'This file has no explanation in it.' };
  return validateExplanationSnapshot(value);
}

function start() {
  const container = document.getElementById('root');
  if (!container) return;
  // The system's theme before the first render: diagrams read it when they mount.
  document.documentElement.classList.toggle('dark', window.matchMedia('(prefers-color-scheme: dark)').matches);
  const result = read();
  const root = createRoot(container);
  if (result.ok) {
    document.title = `${result.snapshot.meta.title} · Gnosis explanation`;
    root.render(<ExplanationSnapshotView snapshot={result.snapshot} />);
  } else {
    document.documentElement.dataset.snapshotError = result.error;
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
