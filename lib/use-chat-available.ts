import { useEffect, useState } from 'react';
import { PROVIDERS, type Provider } from './models';

/** One check per provider for the session: the main process caches the CLI lookup too. */
const checks = new Map<Provider, Promise<boolean>>();
const known = new Map<Provider, boolean>();
function check(provider: Provider) {
  let pending = checks.get(provider);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => window.electronAPI.checkCliInstalled(provider))
      .then((result) => {
        known.set(provider, result.installed);
        // Not found: asked again on the next mount, so installing it needs no restart.
        if (!result.installed) checks.delete(provider);
        return result.installed;
      });
    // A failed check is tried again next time.
    pending.catch(() => checks.delete(provider));
    checks.set(provider, pending);
  }
  return pending;
}

/**
 * Why chat cannot draft with `provider` now, or undefined when it can: its CLI was not found, or could not be looked
 * for. Model actions that write text for the reviewer (Suggest a change…, #405) are disabled with this reason, and
 * stay disabled until the check succeeds: they fail closed.
 */
export function useChatProviderProblem(provider: Provider | undefined): string | undefined {
  type State = 'checking' | 'found' | 'missing' | 'failed';
  const fromKnown = (p: Provider | undefined): State =>
    p && known.has(p) ? (known.get(p) ? 'found' : 'missing') : 'checking';
  const [checked, setChecked] = useState<{ provider: Provider | undefined; state: State }>(() => ({
    provider,
    state: fromKnown(provider),
  }));
  // Another provider: what is known about it shows at once, not the last one's answer.
  const state = checked.provider === provider ? checked.state : fromKnown(provider);
  useEffect(() => {
    if (!provider) return;
    let cancelled = false;
    check(provider).then(
      (installed) => !cancelled && setChecked({ provider, state: installed ? 'found' : 'missing' }),
      () => !cancelled && setChecked({ provider, state: 'failed' })
    );
    return () => {
      cancelled = true;
    };
  }, [provider]);
  if (!provider) return 'Choose a chat model in Settings first.';
  const label = (PROVIDERS as Partial<typeof PROVIDERS>)[provider]?.label ?? provider;
  if (state === 'found') return undefined;
  if (state === 'checking') return `Checking for ${label}…`;
  if (state === 'missing') return `${label} was not found. Open Settings → Integrations for AI setup.`;
  return `Couldn’t check for ${label}. Open Settings → Integrations for AI setup.`;
}
