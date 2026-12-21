import { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { Button } from './ui/button';
import { PassphraseCryptoError, decryptWithPassphrase, type EncryptedExport } from '../lib/passphrase-crypto';
import { validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';

/** Why a try failed, as the screen shows it: the reason is `PassphraseCryptoError`'s, or `link` for a link's passphrase. */
export interface UnlockError {
  reason: string;
  message: string;
}

/**
 * The snapshot in an encrypted file, decrypted with a passphrase and checked as untrusted input, as a plain file's is.
 * Throws `PassphraseCryptoError`.
 */
export async function openEncrypted(file: EncryptedExport, passphrase: string): Promise<ExplanationSnapshot> {
  const checked = validateExplanationSnapshot(await decryptWithPassphrase(file, passphrase));
  if (!checked.ok) throw new PassphraseCryptoError(`The explanation can’t be shown: ${checked.error}.`, 'damaged');
  return checked.snapshot;
}

/** What a failed try says. */
export function unlockError(e: unknown, fromLink = false): UnlockError {
  const reason = e instanceof PassphraseCryptoError ? e.reason : 'damaged';
  if (reason === 'passphrase')
    return fromLink
      ? { reason: 'link', message: 'The link’s passphrase didn’t work.' }
      : { reason, message: 'Wrong passphrase. Check it and try again.' };
  return { reason, message: e instanceof Error ? e.message : 'The encrypted explanation is damaged.' };
}

/** While a link's passphrase (`#pass=`) is tried: no field, since the link should open the file by itself. */
export function ExplanationUnlocking() {
  return (
    <main className="snapshot-unlock" data-snapshot-unlocking="" aria-busy="true">
      <div className="snapshot-unlock-card">
        <div className="snapshot-brand">Gnosis <LockKeyhole size={16} aria-hidden="true" /></div>
        <p className="snapshot-unlock-about" role="status">
          Unlocking…
        </p>
      </div>
    </main>
  );
}

/**
 * An encrypted export's first screen (src/explanation-reader.tsx): one passphrase field. The passphrase is checked in
 * this browser, offline; nothing is sent or kept, and there is no "remember". A wrong one says so and the field stays
 * for another try. The decrypted snapshot is checked as untrusted input, as a plain file's is, before the reader shows it.
 * `initialError` is shown from the start: a link's passphrase that didn't work.
 */
export function ExplanationUnlock({
  file,
  onUnlock,
  initialError,
  onBusyChange,
}: {
  file: EncryptedExport;
  onUnlock: (snapshot: ExplanationSnapshot) => void;
  initialError?: UnlockError;
  /** Whether a typed passphrase is being tried: a link's passphrase waits for it (src/explanation-reader.tsx). */
  onBusyChange?: (busy: boolean) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UnlockError>();
  // Each try gets a new number, so a retry after the same wrong passphrase still announces the message.
  const [attempt, setAttempt] = useState(0);
  // A link's failed passphrase is set after the first render, so the alert is inserted and announced.
  useEffect(() => {
    if (!initialError) return;
    setError(initialError);
    setAttempt((n) => n + 1);
  }, [initialError]);

  async function unlock(event: { preventDefault: () => void }) {
    event.preventDefault();
    const passphrase = input.current?.value ?? '';
    if (busy || !passphrase.trim()) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(undefined);
    try {
      const snapshot = await openEncrypted(file, passphrase);
      if (input.current) input.current.value = '';
      onUnlock(snapshot);
    } catch (e) {
      setError(unlockError(e));
      setAttempt((n) => n + 1);
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  // After a failed try, the field is ready for the next: focused, its text selected.
  useEffect(() => {
    if (!attempt) return;
    input.current?.focus();
    input.current?.select();
  }, [attempt]);

  return (
    <main className="snapshot-unlock" data-snapshot-unlock="">
      <form className="snapshot-unlock-card" onSubmit={(event) => void unlock(event)} aria-describedby={`${id}-about`}>
        <div className="snapshot-brand">Gnosis <LockKeyhole size={16} aria-hidden="true" /></div>
        <h1>This explanation is encrypted</h1>
        <p id={`${id}-about`} className="snapshot-unlock-about">
          Enter the passphrase you were given. It is checked in this browser, and nothing is sent anywhere.
        </p>
        <label htmlFor={`${id}-passphrase`} className="snapshot-unlock-label">
          Passphrase
        </label>
        <div className="snapshot-unlock-field">
          <input
            ref={input}
            id={`${id}-passphrase`}
            type={visible ? 'text' : 'password'}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            disabled={busy}
            aria-invalid={error?.reason === 'passphrase' || error?.reason === 'link' || undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            data-unlock-input=""
          />
          <button
            type="button"
            className="snapshot-unlock-reveal"
            aria-pressed={visible}
            aria-label={visible ? 'Hide passphrase' : 'Show passphrase'}
            title={visible ? 'Hide passphrase' : 'Show passphrase'}
            onClick={() => setVisible((v) => !v)}
          >
            {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
          </button>
        </div>
        {error && (
          <p key={attempt} id={`${id}-error`} className="snapshot-unlock-error" role="alert" data-unlock-error={error.reason}>
            {error.message}
          </p>
        )}
        <Button type="submit" disabled={busy} data-unlock-submit="">
          {busy ? 'Unlocking…' : 'Unlock'}
        </Button>
      </form>
    </main>
  );
}
