import { Fragment, useLayoutEffect } from 'react';
import { Activity, Bell, Boxes, ChartNoAxesColumn, Check, ChevronRight, CloudDownload, Eye, FolderGit2, GitPullRequest, Inbox, Link2, ListFilter, Monitor, Moon, Palette, Search, Settings, Sun } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { CODE_FONTS, CODE_THEMES, type CodeFont, type CodeTheme } from '../lib/constants';
import { diffThemeName } from '../lib/diff-worker-pool';
import { applyCodePalette } from '../lib/diff-code-palette';
import { settingsSections, sectionIds, settingsMatches, type SettingsSection } from '../lib/settings-search';
import type { ThemeChoice } from '../lib/theme';
import type { DiffHunk, Preferences } from '../lib/types';
import { ReviewDiff } from './ReviewDiff';
import './SettingsWorkbench.css';

const icons = {
  appearance: Palette, review: GitPullRequest, queue: Inbox,
  repositories: FolderGit2, notifications: Bell, integrations: Boxes, sharing: Link2,
  usage: ChartNoAxesColumn, updates: CloudDownload, diagnostics: Activity,
};
const groups: Partial<Record<SettingsSection, string>> = {
  appearance: 'Workspace', repositories: 'Connections', usage: 'Application',
};

export function SettingsNavigation({ query, search, changed, count, toggleChanged }: {
  query: string; search: (value: string) => void; changed: boolean; count: number; toggleChanged: () => void;
}) {
  return <div className="settings-nav">
    <h1><Settings size={16}/>Settings</h1>
    <label className="settings-find">
      <Search size={15}/>
      <input id="settings-search" aria-label="Search all settings" type="search" placeholder="Search settings" value={query}
        onChange={e => search(e.target.value)} />
      {!query && <kbd>/</kbd>}
    </label>
    <Tabs.List className="settings-sections" aria-label="Settings sections">
      {sectionIds.map(id => {
        const Icon = icons[id];
        return <Fragment key={id}>
          {groups[id] && <span className="settings-category">{groups[id]}</span>}
          <Tabs.Trigger value={id}><Icon size={15}/>{settingsSections[id][0]}</Tabs.Trigger>
        </Fragment>;
      })}
    </Tabs.List>
    <button className="settings-changed" aria-pressed={changed} onClick={toggleChanged}>
      <ListFilter size={15}/>Changed globally <span>{count}</span>
    </button>
  </div>;
}

export function SettingsResults({ query, changed, jump }: {
  query: string; changed?: ReadonlySet<keyof Preferences>; jump: (section: SettingsSection, target?: string) => void;
}) {
  const matches = settingsMatches(query, changed);
  return <div className="settings-results">
    {!matches.length && <p role="status">{changed
      ? changed.size ? 'No changed settings match. Turn off “Changed globally” to search all settings.'
        : 'No global changes yet. Turn off “Changed globally” to see all settings.'
      : 'No settings found. Try “theme” or “briefings”.'}</p>}
    {matches.map(({section, rows}) => {
      const Icon = icons[section];
      return <section key={section}>
        <h3><Icon size={15}/>{settingsSections[section][0]}</h3>
        {rows.map(([label, , target]) =>
          <button key={label} onClick={() => jump(section, target)}>
            {label}<ChevronRight size={14}/>
          </button>)}
      </section>;
    })}
  </div>;
}

const modes = [['system', 'Match system', Monitor], ['light', 'Light', Sun], ['dark', 'Dark', Moon]] as const;
export function AppThemeChoices({ value, choose }: { value: ThemeChoice; choose: (theme: ThemeChoice) => void }) {
  return <section id="app-theme">
    <h3>App theme</h3>
    <div className="settings-modes">
      {modes.map(([id, label, Icon]) =>
        <button key={id} type="button" aria-pressed={value === id} onClick={() => choose(id)}>
          <span aria-hidden className="theme-swatch" data-theme={id}><i/><i/></span>
          <span><Icon size={14}/>{label}{value === id && <Check size={14}/>}</span>
        </button>)}
    </div>
  </section>;
}

const example: DiffHunk[] = [{
  filePath: 'retry.ts', language: 'typescript', renderedHtml: '', hunkHeader: '@@ -1,5 +1,6 @@',
  content: [
    ' export function retry(n: number) {',
    '-  const delay = 100 * n;',
    '+  const max = 3000;',
    '+  const delay = Math.min(100 * n, max);',
    '   // Wait before trying again',
    '   return wait(delay);',
    ' }',
  ].join('\n'),
}];

export function SettingsCodePreview({ codeTheme, codeFont }: { codeTheme: CodeTheme; codeFont: CodeFont }) {
  const theme = diffThemeName(codeTheme);
  useLayoutEffect(() => applyCodePalette(theme), [theme]);
  return <div className="settings-code-preview">
    <div className="review-file-group" data-code-theme={theme}>
      <div className="settings-sample-meta">retry.ts <span>TypeScript</span></div>
      <ReviewDiff filePath="retry.ts" hunks={example} theme={theme} diffLayout="unified" slideIndex={-1}
        keyScope="settings-preview" expandable={false} outline={false} plainGaps />
      <div className="settings-sample-meta">{CODE_FONTS.find(f => f.id === codeFont)?.label}
        <span>{CODE_THEMES.find(t => t.id === codeTheme)?.label}</span>
      </div>
    </div>
  </div>;
}

export function SettingsPreview({ section, children }: { section: SettingsSection; children: React.ReactNode }) {
  return <aside className="settings-preview" aria-label="Settings preview">
    <h3><Eye size={15}/>Preview <span>{settingsSections[section][0]}</span></h3>
    {children}
  </aside>;
}

export function SettingsSummary({ rows }: { rows: [string, string | boolean | number][] }) {
  return <dl className="settings-summary">{rows.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{typeof value === 'boolean' ? value ? 'On' : 'Off' : value}</dd></div>)}</dl>;
}
