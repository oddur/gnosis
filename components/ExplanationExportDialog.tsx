import { DeliveryHeader, DeliveryPreview, type DeliveryOptions } from './ExplanationDelivery';
import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Link, LockKeyhole, RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { LoadingIndicator } from './LoadingState';
import { toast } from './ui/toast';
import {
  exportPrivacyWarnings,
  formatBytes,
  snapshotBytes,
  type ExplanationExportInfo,
  type ExplanationSnapshot,
  type SnapshotCode,
} from '../lib/explanation-snapshot';
import type { ReviewGuide } from '../lib/types';
import { normalizePassphrase, passFragment } from '../lib/passphrase-crypto';
import { MIN_PASSPHRASE_LENGTH, passphraseStrength } from '../lib/passphrase-strength';

/** The generator and its 60 KB wordlist load when Encrypt is first turned on, not with the review page. */
let words: Promise<typeof import('../lib/passphrase-words')> | undefined;
const loadWords = () =>
  (words ??= import('../lib/passphrase-words').catch((error: unknown) => {
    // A failed load is not kept: the next Regenerate or Encrypt tries again.
    words = undefined;
    throw error;
  }));

export const CODE_OPTIONS: { value: SnapshotCode; label: string; description: string }[] = [
  { value: 'diffs', label: 'Diffs', description: 'Each section’s code, as the Explanation tab shows it.' },
  { value: 'none', label: 'No code', description: 'No code blocks or diffs; names of functions and files in the prose stay.' },
];

type PassphraseMode = 'generate' | 'own';
const PASSPHRASE_OPTIONS: { value: PassphraseMode; label: string }[] = [
  { value: 'generate', label: 'Generate a passphrase' },
  { value: 'own', label: 'Use my own' },
];

/** A row of choices as one radio group: arrows move the choice, as the tab's switches do. */
export function ChoiceSwitch<T extends string>({
  options,
  value,
  onChange,
  labelledBy,
  attribute,
  disabled,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  labelledBy: string;
  attribute: string;
  disabled?: boolean;
}) {
  return (
    <div className="explanation-diagrams-switch" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((option, index) => (
        <button
          type="button"
          role="radio"
          key={option.value}
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          disabled={disabled}
          {...{ [attribute]: option.value }}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const next = options[(index + step + options.length) % options.length];
            onChange(next.value);
            event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=radio]')[options.indexOf(next)]?.focus();
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export interface ExplanationExportActions {
  /** The snapshot for the open scope; no model calls (lib/explanation-snapshot-build.ts). */
  build: (code: SnapshotCode) => Promise<ExplanationSnapshot>;
  /** The reader's size and which repositories are private (src/explanation-export.ts). */
  info: (repos: string[]) => Promise<ExplanationExportInfo>;
  /**
   * Writes the file through the native save dialog; the path, or null when cancelled. With a passphrase the file is
   * encrypted (lib/passphrase-crypto.ts); without options it is the plain export.
   */
  save: (snapshot: ExplanationSnapshot, options?: { passphrase: string }) => Promise<string | null>;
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
 *
 * Encrypt (off by default, and off again each time the dialog opens) seals the file under a passphrase: a generated
 * one of six random words, or the user's own (at least 12 characters, typed twice, with a strength hint). The
 * passphrase lives in this dialog's state only, and goes to the main process with the snapshot; it is never logged,
 * stored or remembered.
 *
 * After an encrypted export the dialog stays open on its result, with Copy link ending: `#pass=…`, which opens the
 * file without the passphrase screen once it is added to the hosted file's URL. The passphrase is forgotten when the
 * dialog closes, as before; it never goes into the toast.
 */
export function ExplanationExportDialog({
  open,
  onOpenChange,
  review,
  version = '',
  sessionOpen = open,
  initialCode = 'diffs',
  onSwitch,
  actions,
}: DeliveryOptions & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  review: Pick<ReviewGuide, 'prUrl' | 'snapshot' | 'reviewId'>;
  /** Changes whenever what the snapshot would hold changes (the explanation, its diagrams, the diff appearance). */
  version?: string;
  actions: ExplanationExportActions;
}) {
  // The latest actions, read when they run: a parent's new closures alone don't build again.
  const latest = useRef(actions);
  latest.current = actions;
  const id = useId();
  const [selection, setCode] = useState<SnapshotCode>();
  const code = selection ?? initialCode;
  const [built, setBuilt] = useState<{ code: SnapshotCode; snapshot?: ExplanationSnapshot; error?: string }>();
  const [info, setInfo] = useState<ExplanationExportInfo>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [encrypt, setEncrypt] = useState(false);
  const [mode, setMode] = useState<PassphraseMode>('generate');
  const [generated, setGenerated] = useState('');
  const [copied, setCopied] = useState(false);
  // A generated passphrase is usable only once the user has it (Copy, or "I've saved this passphrase"): the dialog
  // forgets it on close, and a file sealed with words nobody kept can never be opened.
  const [kept, setKept] = useState(false);
  const [own, setOwn] = useState('');
  const [confirm, setConfirm] = useState('');
  // An encrypted export's result: where it went, and its link ending (`#pass=…`) until the dialog closes.
  const [exported, setExported] = useState<{ path: string; ending: string }>();
  const [endingCopied, setEndingCopied] = useState(false);
  // Each opening of the dialog is a session; a save that finishes after the dialog closed keeps nothing of it.
  const session = useRef(0);
  const isOpen = useRef(open);
  isOpen.current = open;
  const showingResult = useRef(false);
  showingResult.current = exported !== undefined;
  // Each wordlist request has a number; a result for an older one (closed, Encrypt off, another mode) is dropped.
  const wordsRequest = useRef(0);
  // Every passphrase is dropped when the dialog closes or Encrypt goes off: the next export starts plain.
  const forget = () => {
    wordsRequest.current++;
    setGenerated('');
    setCopied(false);
    setKept(false);
    setOwn('');
    setConfirm('');
    setExported(undefined);
    setEndingCopied(false);
    session.current++;
  };
  const regenerate = () => {
    const request = ++wordsRequest.current;
    setCopied(false);
    setKept(false);
    void loadWords().then(
      ({ generatePassphrase }) => request === wordsRequest.current && setGenerated(generatePassphrase()),
      (e: unknown) => request === wordsRequest.current && setError(e instanceof Error ? e.message : String(e))
    );
  };
  const cache = useRef(new Map<SnapshotCode, Promise<ExplanationSnapshot>>());
  // Switching destinations keeps a passphrase in memory for this review only.
  useEffect(() => {
    setEncrypt(false);
    setMode('generate');
    forget();
  }, [sessionOpen, review.reviewId]);
  // A new explanation or version, or the dialog opening again, build again.
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    cache.current.clear();
    setBuilt(undefined);
    setError('');
    if (!open) setCode(undefined);
    if (showingResult.current) forget(); // Another explanation or version: the old link ending goes.
    setGeneration((n) => n + 1);
  }, [open, review.reviewId, version]);
  const repos = explanationRepos(review);
  const repoKey = repos.join(' ');
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setInfo(undefined);
    latest.current.info(repos).then(
      (next) => !cancelled && setInfo(next),
      // The check itself failed: every repository is unknown, and so treated as private.
      () => !cancelled && setInfo({ readerBytes: 0, repos: repos.map((repo) => ({ repo, private: null })) })
    );
    return () => {
      cancelled = true;
    };
  }, [open, repoKey]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let job = cache.current.get(code);
    if (!job) cache.current.set(code, (job = latest.current.build(code)));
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
  }, [open, code, generation]);
  const snapshot = built?.code === code ? built.snapshot : undefined;
  const size = snapshot && info ? snapshotBytes(snapshot) + info.readerBytes : undefined;
  // Every repository in scope gets an answer: one the check left out is unknown, and so treated as private.
  const answers = new Map(info?.repos.map((answer) => [answer.repo, answer.private]));
  const warnings = info ? exportPrivacyWarnings(repos.map((repo) => ({ repo, private: answers.get(repo) ?? null })), code, encrypt) : [];
  const strength = passphraseStrength(own);
  const mismatch = confirm !== '' && normalizePassphrase(confirm) !== normalizePassphrase(own);
  // The passphrase the file will be sealed with, once it is usable: generated, or typed twice and long enough.
  const passphrase = !encrypt ? undefined : mode === 'generate' ? (kept ? generated : '') : strength.level !== 'too-short' && confirm !== '' && !mismatch ? own : '';
  // Export waits for the privacy check: its warning must be read before the file is written.
  const ready = !!snapshot && !!info && !saving && passphrase !== '';
  async function save() {
    if (!snapshot || !info || saving || passphrase === '') return;
    setSaving(true);
    setError('');
    const at = session.current;
    try {
      // Encrypt off: the plain export, exactly as before.
      const path = await (passphrase === undefined ? latest.current.save(snapshot) : latest.current.save(snapshot, { passphrase }));
      if (path) {
        toast.add({ title: 'Explanation exported', description: path });
        // Encrypted: the dialog stays on its result, so its link ending can still be copied.
        if (passphrase === undefined) onOpenChange(false);
        // Closed during the save (or another session since): the passphrase is not brought back.
        else if (isOpen.current && session.current === at) setExported({ path, ending: passFragment(passphrase) });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e));
    } finally {
      setSaving(false);
    }
  }
  if (exported)
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="explanation-export-dialog sm:max-w-md" data-export-done="">
          <DialogHeader>
            <DialogTitle>Explanation exported</DialogTitle>
            <DialogDescription className="explanation-export-path">{exported.path}</DialogDescription>
          </DialogHeader>
          <div className="explanation-export-link">
            <Button
              size="sm"
              variant="outline"
              data-copy-link-ending=""
              autoFocus
              aria-describedby={`${id}-link-ending`}
              onClick={() => {
                setError('');
                void navigator.clipboard.writeText(exported.ending).then(
                  () => setEndingCopied(true),
                  () => setError('Couldn’t copy the link ending.')
                );
              }}
            >
              {endingCopied ? <Check aria-hidden="true" /> : <Link aria-hidden="true" />}
              {endingCopied ? 'Copied' : 'Copy link ending'}
            </Button>
            <p id={`${id}-link-ending`} className="explanation-export-hint">
              Put it after the file’s URL wherever you host it, in place of anything after #. Anyone with the full link can read the explanation.
            </p>
          </div>
          {error && (
            <p className="explanation-export-error" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} data-export-close="">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="explanation-export-dialog delivery-dialog" showCloseButton={!saving}>
        <DeliveryHeader mode="file" snapshot={snapshot} disabled={saving} switchTo={onSwitch && (() => onSwitch(code))} />
        <div className="delivery-body">
          <div className="delivery-form">
            <div className="explanation-export-fields">
              <span id={`${id}-code`} className="explanation-diagrams-label">
                Code
              </span>
              <ChoiceSwitch options={CODE_OPTIONS} value={code} onChange={setCode} labelledBy={`${id}-code`} attribute="data-code" disabled={saving} />
              <p className="explanation-export-hint">{CODE_OPTIONS.find((option) => option.value === code)?.description}</p>
            </div>
            <div className="explanation-export-encrypt" data-export-encrypt={encrypt ? 'on' : 'off'}>
              <label className="explanation-export-encrypt-toggle">
                <input
                  type="checkbox"
                  checked={encrypt}
                  disabled={saving}
                  data-encrypt-toggle=""
                  onChange={(event) => {
                    const on = event.currentTarget.checked;
                    setEncrypt(on);
                    setError('');
                    forget();
                    if (on && mode === 'generate') regenerate();
                  }}
                />
                <LockKeyhole size={14} aria-hidden="true" />
                <span>Encrypt with a passphrase</span>
              </label>
              {encrypt && (
                <>
                  <p className="explanation-export-hint" data-export-encrypt-note="">
                    Anyone with the file and the passphrase can read it, and that can’t be revoked. Gnosis doesn’t keep the passphrase: if it is lost, the file
                    can’t be opened. Send the passphrase separately from the file.
                  </p>
                  <div className="explanation-export-fields">
                    <span id={`${id}-passphrase`} className="explanation-diagrams-label">
                      Passphrase
                    </span>
                    <ChoiceSwitch
                      options={PASSPHRASE_OPTIONS}
                      value={mode}
                      labelledBy={`${id}-passphrase`}
                      attribute="data-passphrase-mode"
                      disabled={saving}
                      onChange={(next) => {
                        if (next === mode) return;
                        setMode(next);
                        forget();
                        if (next === 'generate') regenerate();
                      }}
                    />
                  </div>
                  {mode === 'generate' ? (
                    <div className="explanation-export-generated">
                      <span id={`${id}-generated`} className="sr-only">
                        Generated passphrase
                      </span>
                      <code data-generated-passphrase="" aria-describedby={`${id}-generated`}>
                        {generated || '…'}
                      </code>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!generated || saving}
                        data-copy-passphrase=""
                        onClick={() => {
                          // Only if these are still the words shown: a Regenerate (or any reset) since makes the user copy again.
                          const request = wordsRequest.current;
                          void navigator.clipboard.writeText(generated).then(
                            () => {
                              if (wordsRequest.current !== request) return;
                              setCopied(true);
                              setKept(true);
                            },
                            () => setError('Couldn’t copy the passphrase. Select it and copy it yourself.')
                          );
                        }}
                      >
                        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                        {copied ? 'Copied' : 'Copy'}
                      </Button>
                      <Button size="sm" variant="outline" disabled={saving} data-regenerate-passphrase="" onClick={regenerate}>
                        <RefreshCw aria-hidden="true" />
                        Regenerate
                      </Button>
                      <label className="explanation-export-kept">
                        <input
                          type="checkbox"
                          checked={kept}
                          disabled={!generated || saving}
                          data-passphrase-saved=""
                          onChange={(event) => setKept(event.currentTarget.checked)}
                        />
                        <span>I’ve saved this passphrase</span>
                      </label>
                    </div>
                  ) : (
                    <div className="explanation-export-own">
                      <label htmlFor={`${id}-own`}>Passphrase</label>
                      <input
                        id={`${id}-own`}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={own}
                        disabled={saving}
                        data-own-passphrase=""
                        aria-describedby={`${id}-strength`}
                        onChange={(event) => setOwn(event.currentTarget.value)}
                      />
                      <label htmlFor={`${id}-confirm`}>Confirm</label>
                      <input
                        id={`${id}-confirm`}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={confirm}
                        disabled={saving}
                        data-confirm-passphrase=""
                        aria-invalid={mismatch || undefined}
                        aria-describedby={mismatch ? `${id}-mismatch` : undefined}
                        onChange={(event) => setConfirm(event.currentTarget.value)}
                      />
                      <p id={`${id}-strength`} className="explanation-export-strength" data-passphrase-strength={own ? strength.level : 'empty'} aria-live="polite">
                        {strength.level === 'too-short'
                          ? `At least ${MIN_PASSPHRASE_LENGTH} characters${own ? ` (${strength.length} so far)` : ''}.`
                          : strength.level === 'weak'
                            ? null
                            : strength.level === 'fair'
                              ? 'Fair. A longer passphrase is harder to guess.'
                              : 'Strong.'}
                      </p>
                      {strength.level === 'weak' && (
                        <p className="explanation-export-warning" role="note" data-passphrase-weak="">
                          <TriangleAlert size={16} aria-hidden="true" />
                          <span>
                            This passphrase looks easy to guess, and anyone with the file can keep guessing offline. A longer one, or a generated one, is safer.
                            You can still use it.
                          </span>
                        </p>
                      )}
                      {mismatch && (
                        <p id={`${id}-mismatch`} className="explanation-export-error" role="alert" data-passphrase-mismatch="">
                          The passphrases don’t match.
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            <p className="explanation-export-size" data-export-size={size} aria-live="polite">
              {built?.error ? (
                <span role="alert">{built.error}</span>
              ) : size !== undefined ? (
                <>
                  Estimated size: <strong>{encrypt ? `about ${formatBytes(size)}` : formatBytes(size)}</strong>
                  {encrypt && ', smaller once compressed'}
                </>
              ) : (
                <LoadingIndicator announce={false}>Estimating size…</LoadingIndicator>
              )}
            </p>
            {!info ? (
              <p className="explanation-export-check" data-export-privacy="pending">
                <LoadingIndicator announce={false}>Checking whether the repository is private…</LoadingIndicator>
              </p>
            ) : (
              warnings.map((warning) => (
                <p key={warning} className="explanation-export-warning" role="note" data-export-private="">
                  <TriangleAlert size={16} aria-hidden="true" />
                  <span>{warning}</span>
                </p>
              ))
            )}
            {error && (
              <p className="explanation-export-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <DeliveryPreview snapshot={snapshot} code={code} preview={{ mode: 'file', encrypted: encrypt }} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={!ready} data-export-submit="">
            {saving ? (encrypt ? 'Encrypting…' : 'Exporting…') : 'Export…'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
