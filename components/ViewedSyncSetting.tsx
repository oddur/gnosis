import { useEffect, useState } from 'react';
import { SettingRow, Toggle } from './SettingsControls';
import { GitHubScopePrompt } from './GitHubScopePrompt';
import type { ViewedSyncStatus } from '../lib/viewed-sync';

/** The copy when GitHub refused a Viewed change: Gnosis's own marks keep working. */
export const viewedSyncAccessMessage = (repos: readonly string[]) =>
  `GitHub didn’t let Gnosis mark files Viewed in ${repos.join(', ')}. Your Viewed marks stay in Gnosis. Sign in with access to change pull requests to sync them.`;

/** The sync's state from main, followed. */
function useViewedSyncStatus(): ViewedSyncStatus | undefined {
  const [status, setStatus] = useState<ViewedSyncStatus>();
  useEffect(() => {
    const api = window.electronAPI;
    let alive = true;
    void api.getViewedSyncStatus?.().then((value) => alive && setStatus(value)).catch(() => {});
    const stop = api.onViewedSyncStatus?.((value) => setStatus(value));
    return () => {
      alive = false;
      // Previews and fixtures may answer any call with a promise: only a function is a stop.
      if (typeof stop === 'function') stop();
    };
  }, []);
  return status;
}

/**
 * Settings › Review › "Sync Viewed with GitHub" (lib/viewed-sync.ts). When GitHub refused a Viewed change for lack of
 * access, a quiet note under it names the repositories and offers the sign-in prompt; nothing else stops.
 */
export function ViewedSyncSetting({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  const status = useViewedSyncStatus();
  const refused = checked ? (status?.needsAccess ?? []) : [];
  return (
    <div className="flex flex-col gap-2" data-viewed-sync-setting={checked ? 'on' : 'off'}>
      <SettingRow
        label="Sync Viewed with GitHub"
        description="Mark files Viewed on GitHub when you mark them in Gnosis, and the other way round. Only your own Viewed marks are shared. A file Gnosis shows at an older commit than the PR’s head waits until you update."
      >
        <Toggle checked={checked} ariaLabel="Sync Viewed with GitHub" onChange={() => onChange(!checked)} />
      </SettingRow>
      {refused.length > 0 && (
        <div data-viewed-sync-status="needs-access">
          <GitHubScopePrompt message={viewedSyncAccessMessage(refused)} />
        </div>
      )}
    </div>
  );
}
