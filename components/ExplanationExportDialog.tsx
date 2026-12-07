import { useEffect, useId, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { LoadingIndicator } from './LoadingState';
import { toast } from './ui/toast';
import { formatBytes, snapshotBytes, type ExplanationSnapshot, type SnapshotCode } from '../lib/explanation-snapshot';
import type { ReviewGuide } from '../lib/types';

const CODE_OPTIONS: { value: SnapshotCode; label: string; description: string }[] = [
  { value: 'diffs', label: 'Diffs', description: 'Each section’s code, as the Explanation tab shows it.' },
  { value: 'none', label: 'No code', description: 'Prose and diagrams only. No code or diffs are in the file.' },
];

export interface ExplanationExportActions {
  /** The snapshot for the open scope; no model calls (lib/explanation-snapshot-build.ts). */
  build: (code: SnapshotCode) => Promise<ExplanationSnapshot>;
  /** The reader's size and which repositories are private (src/explanation-export.ts). */
  info: (repos: string[]) => Promise<{ readerBytes: number; privateRepos: string[] | null }>;
  /** Writes the file through the native save dialog; the path, or null when cancelled. */
  save: (snapshot: ExplanationSnapshot) => Promise<string | null>;
}

/** The repositories an explanation covers: its PR's, or each of its stack's. */
export function explanationRepos(review: Pick<ReviewGuide, 'prUrl' | 'snapshot'>): string[] {
  const urls = review.snapshot?.subject.members.map((member) => member.url) ?? [review.prUrl];
  return [...new Set(urls.flatMap((url) => /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1] ?? []))];
}

/**
 * Export as HTML (the explanation's menu): one self-contained file with the reader and this explanation, which opens
 * offline from disk. Code is the reader's choice; the size is estimated from the snapshot the file will hold, and a
 * private repository is named in a plain warning.
 */
export function ExplanationExportDialog({
  open,
  onOpenChange,
  review,
  actions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  review: Pick<ReviewGuide, 'prUrl' | 'snapshot' | 'reviewId'>;
  actions: ExplanationExportActions;
}) {
  const id = useId();
  const [code, setCode] = useState<SnapshotCode>('diffs');
  const [built, setBuilt] = useState<{ code: SnapshotCode; snapshot?: ExplanationSnapshot; error?: string }>();
  const [info, setInfo] = useState<{ readerBytes: number; privateRepos: string[] | null }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const cache = useRef(new Map<SnapshotCode, Promise<ExplanationSnapshot>>());
  // A new explanation, or the dialog opening again, builds again.
  useEffect(() => {
    if (!open) {
      cache.current.clear();
      setBuilt(undefined);
      setError('');
      setCode('diffs');
    }
  }, [open, review.reviewId]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    actions.info(explanationRepos(review)).then(
      (next) => !cancelled && setInfo(next),
      () => !cancelled && setInfo({ readerBytes: 0, privateRepos: null })
    );
    return () => {
      cancelled = true;
    };
  }, [open, review.prUrl]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let job = cache.current.get(code);
    if (!job) cache.current.set(code, (job = actions.build(code)));
    setBuilt((current) => (current?.code === code ? current : { code }));
    job.then(
      (snapshot) => !cancelled && setBuilt({ code, snapshot }),
      (e: unknown) => {
        cache.current.delete(code);
        if (!cancelled) setBuilt({ code, error: e instanceof Error ? e.message : String(e) });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [open, code]);
  const snapshot = built?.code === code ? built.snapshot : undefined;
  const size = snapshot && info ? snapshotBytes(snapshot) + info.readerBytes : undefined;
  const privateRepos = info?.privateRepos ?? [];
  async function save() {
    if (!snapshot || saving) return;
    setSaving(true);
    setError('');
    try {
      const path = await actions.save(snapshot);
      if (path) {
        onOpenChange(false);
        toast.add({ title: 'Explanation exported', description: path });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="explanation-export-dialog sm:max-w-md" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>Export as HTML</DialogTitle>
          <DialogDescription>
            One file with this explanation and a reader. It opens in any browser, offline, with no Gnosis needed.
          </DialogDescription>
        </DialogHeader>
        <div className="explanation-export-fields">
          <span id={`${id}-code`} className="explanation-diagrams-label">
            Code
          </span>
          <div className="explanation-diagrams-switch" role="radiogroup" aria-labelledby={`${id}-code`}>
            {CODE_OPTIONS.map((option, index) => (
              <button
                type="button"
                role="radio"
                key={option.value}
                aria-checked={code === option.value}
                tabIndex={code === option.value ? 0 : -1}
                data-code={option.value}
                onClick={() => setCode(option.value)}
                onKeyDown={(event) => {
                  const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
                  if (!step) return;
                  event.preventDefault();
                  const next = CODE_OPTIONS[(index + step + CODE_OPTIONS.length) % CODE_OPTIONS.length];
                  setCode(next.value);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=radio]')[CODE_OPTIONS.indexOf(next)]?.focus();
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="explanation-export-hint">{CODE_OPTIONS.find((option) => option.value === code)?.description}</p>
        </div>
        <p className="explanation-export-size" data-export-size={size} aria-live="polite">
          {built?.error ? (
            <span role="alert">{built.error}</span>
          ) : size !== undefined ? (
            <>
              Estimated size: <strong>{formatBytes(size)}</strong>
            </>
          ) : (
            <LoadingIndicator announce={false}>Estimating size…</LoadingIndicator>
          )}
        </p>
        {privateRepos.length > 0 && (
          <p className="explanation-export-warning" role="note" data-export-private="">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>
              {code === 'diffs'
                ? `This file contains code from ${privateRepos.join(', ')}. Anyone with the file can read it.`
                : `This file describes changes in ${privateRepos.join(', ')}. Anyone with the file can read it.`}
            </span>
          </p>
        )}
        {error && (
          <p className="explanation-export-error" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={!snapshot || saving}>
            {saving ? 'Exporting…' : 'Export…'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
