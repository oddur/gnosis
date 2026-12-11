import { useEffect, useState } from 'react';
import { Button } from './ui/button';
import { SettingRow } from './SettingsControls';
import { formatBytes } from '../lib/utils';

/**
 * Settings › Integrations, beside the other stores on disk: the usage history (src/model-usage-store.ts), the token
 * figures of each AI call for 90 days, with its size and Clear.
 */
export function UsageHistorySettings() {
  const api = window.electronAPI;
  const [size, setSize] = useState<{ calls: number; bytes: number }>();
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void api.usageHistorySize?.().then(
      (next) => live && setSize(next),
      () => live && setError('Could not read the usage history’s size.')
    );
    return () => {
      live = false;
    };
  }, []);
  async function clear() {
    if (!api.clearUsageHistory) return;
    setClearing(true);
    setError('');
    try {
      setSize(await api.clearUsageHistory());
    } catch {
      setError('Could not clear the usage history. Try again.');
    } finally {
      setClearing(false);
    }
  }
  if (!api.usageHistorySize) return null;
  const amount =
    size === undefined
      ? '…'
      : `${size.calls.toLocaleString()} ${size.calls === 1 ? 'AI call' : 'AI calls'} · ${formatBytes(size.bytes)} on disk`;
  return (
    <div className="w-full" data-testid="usage-history">
      <SettingRow
        label="Usage history"
        description={`${amount}. Token counts of each AI call for the last 90 days, kept only on this computer. No prompt or answer text.`}
      >
        <Button
          variant="outline"
          size="sm"
          aria-label="Clear usage history"
          disabled={clearing || !size?.calls}
          onClick={() => void clear()}
        >
          {clearing ? 'Clearing…' : 'Clear'}
        </Button>
      </SettingRow>
      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}
    </div>
  );
}
