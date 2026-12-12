import { useEffect, useState } from 'react';
import type { Provider } from '../lib/types';

type Status = 'checking' | 'ready' | 'missing' | 'failed';

/** Recheck after returning from setup, ignoring results for a previous tool or screen. */
export function useProviderStatus(provider: Provider | undefined, active: boolean) {
  const [status, setStatus] = useState<Status>('checking');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setStatus('checking');
    if (!active || !provider) return;
    let cancelled = false;
    void window.electronAPI.checkCliInstalled(provider, attempt > 0).then(
      (result) => {
        if (!cancelled) setStatus(result.installed ? 'ready' : 'missing');
      },
      () => {
        if (!cancelled) setStatus('failed');
      }
    );
    return () => {
      cancelled = true;
    };
  }, [provider, active, attempt]);
  return { status, retry: () => setAttempt((n) => n + 1) };
}
