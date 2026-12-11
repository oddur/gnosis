import { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { Button } from './ui/button';
import { PassphraseCryptoError, decryptWithPassphrase, type EncryptedExport } from '../lib/passphrase-crypto';
import { validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';

/**
 * An encrypted export's first screen (src/explanation-reader.tsx): one passphrase field. The passphrase is checked in
 * this browser, offline; nothing is sent or kept, and there is no "remember". A wrong one says so and the field stays
 * for another try. The decrypted snapshot is checked as untrusted input, as a plain file's is, before the reader shows it.
 */
export function ExplanationUnlock({ file, onUnlock }: { file: EncryptedExport; onUnlock: (snapshot: ExplanationSnapshot) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ reason: string; message: string }>();
  // Each try gets a new number, so a retry after the same wrong passphrase still announces the message.
  const [attempt, setAttempt] = useState(0);

  async function unlock(event: { preventDefault: () => void }) {
    event.preventDefault();
    const passphrase = input.current?.value ?? '';
    if (busy || !passphrase.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const checked = validateExplanationSnapshot(await decryptWithPassphrase(file, passphrase));
      if (!checked.ok) throw new PassphraseCryptoError(`The explanation can’t be shown: ${checked.error}.`, 'damaged');
      if (input.current) input.current.value = '';
      onUnlock(checked.snapshot);
    } catch (e) {
      const reason = e instanceof PassphraseCryptoError ? e.reason : 'damaged';
      setError({
        reason,
        message: reason === 'passphrase' ? 'Wrong passphrase. Check it and try again.' : e instanceof Error ? e.message : 'The encrypted explanation is damaged.',
      });
      setAttempt((n) => n + 1);
      setBusy(false);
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
        <LockKeyhole className="snapshot-unlock-icon" size={20} aria-hidden="true" />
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
            aria-invalid={error?.reason === 'passphrase' || undefined}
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
