import { useEffect, useState } from 'react';
import { Button } from './ui/button';
import { SettingRow, Toggle } from './SettingsControls';
import { formatBytes } from '../lib/utils';
import type { ResearchMode } from '../lib/research-pipeline';

/** "1.2 GB" from a gigabyte up, else formatBytes' MB or KB. */
export function cloneSize(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : formatBytes(bytes);
}

/**
 * Settings › Review: "Research before writing" (lib/research-pipeline.ts, Automatic by default) and the research
 * clones' disk use with Clear (src/research-repo.ts), which also empties the findings cache (lib/research-cache.ts).
 * Research runs on the two-phase path only, so it needs "Write sections in parallel"; without it the row says so.
 */
export function ResearchSettings({
  mode,
  parallel,
  onChange,
}: {
  mode: ResearchMode;
  parallel: boolean;
  onChange: (mode: ResearchMode) => void;
}) {
  const api = window.electronAPI;
  const [size, setSize] = useState<number>();
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void api.researchClonesSize?.().then(
      (bytes) => live && setSize(bytes),
      () => live && setError('Could not read the research clones’ size.')
    );
    return () => {
      live = false;
    };
  }, []);
  async function clear() {
    if (!api.clearResearchClones) return;
    setClearing(true);
    setError('');
    try {
      setSize(await api.clearResearchClones());
    } catch {
      setError('Could not clear the research clones. Try again when no explanation is being written.');
    } finally {
      setClearing(false);
    }
  }
  const on = mode === 'automatic';
  return (
    <>
      <SettingRow
        label="Research before writing"
        description={
          parallel
            ? `${on ? 'Automatic' : 'Off'}. Automatic looks up what the diff cannot show (callers, reachability, the earlier behaviour) in a read-only copy of the PR’s code before writing, and every fact found this way cites lines Gnosis checks. PRs under 40 changed lines and docs, config or test changes skip it; a PR under 400 lines in up to 3 sections makes one extra model call, a larger one up to one per section. Regenerating at the same commit reuses the previous run’s answers.`
            : 'Research needs “Write sections in parallel”. Turn that on to use it; until then explanations are written without research.'
        }
      >
        <Toggle
          checked={parallel && on}
          disabled={!parallel}
          ariaLabel="Research before writing"
          onChange={() => onChange(on ? 'off' : 'automatic')}
        />
      </SettingRow>
      {api.researchClonesSize && (
        <SettingRow
          label="Research clones"
          description={`${size === undefined ? '…' : cloneSize(size)} on disk, up to 5 GB. The least recently used clone is removed first. Clear also forgets saved research answers.`}
        >
          <Button variant="outline" size="sm" disabled={clearing || !size} onClick={() => void clear()}>
            {clearing ? 'Clearing…' : 'Clear'}
          </Button>
        </SettingRow>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * Settings › Review: "Web search and context (Claude only)", the single-pass writer's tools (src/main.ts). It applies
 * only when sections are written in one pass. With "Write sections in parallel" on, the switch is off and disabled:
 * then research looks things up on the web itself, for external questions only, with every query checked.
 */
export function SinglePassWebSetting({
  enabled,
  parallel,
  onChange,
}: {
  enabled: boolean;
  parallel: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <SettingRow
      label="Web search and context (Claude only)"
      description={
        parallel
          ? 'Applies only when sections are written in one pass. Sections are written in parallel, so “Research before writing” does the web lookups: only for questions about libraries, APIs, CVEs or specs, and each search is checked for names from your code before it is sent.'
          : 'Applies only when sections are written in one pass, as now. Lets Claude search the web and read GitHub while it writes. More thorough, but slower.'
      }
    >
      <Toggle
        checked={!parallel && enabled}
        disabled={parallel}
        ariaLabel="Web search and context"
        onChange={() => onChange(!enabled)}
      />
    </SettingRow>
  );
}
