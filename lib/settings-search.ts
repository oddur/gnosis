import type { Preferences } from './types';

export const settingsSections = {
  appearance: ['Appearance', 'Choose how Gnosis and your code look.'],
  review: ['Review', 'Set how you read changes and generate explanations.'],
  queue: ['Queue & briefings', 'Set defaults for all repositories in your queue.'],
  repositories: ['Repositories', 'Override queue defaults for individual repositories.'],
  notifications: ['Notifications', 'Choose where and when to hear about a review.'],
  integrations: ['Integrations', 'Manage GitHub usage, local tools and cached data.'],
  sharing: ['Shared links', 'Manage links to your shared explanations.'],
  usage: ['Usage', 'Review model activity and briefing usage.'],
  updates: ['Updates', 'Choose which Gnosis releases to receive.'],
  diagnostics: ['Diagnostics', 'Check the health of your workspace.'],
} as const;
export type SettingsSection = keyof typeof settingsSections;
export const sectionIds = Object.keys(settingsSections) as SettingsSection[];

// Search without mounting every panel (some read the network, disk or an AI tool).
type Field = [label: string, keys: (keyof Preferences)[], target?: string];
const fields: Record<SettingsSection, Field[]> = {
  appearance: [
    ['App theme · System, Light, Dark', ['theme'], '#app-theme'],
    ['Code font', ['codeFont'], '#settings-code-font'],
    ['Code theme', ['codeTheme'], '#settings-code-theme'],
    ['Syntax highlighting · Shiki, Highlights', ['diffHighlighter'], '#settings-diff-highlighter'],
    ['Code intelligence · Structure, functions and languages', ['codeIntelligence'], '#code-intelligence-title'],
  ],
  review: [
    ['Write sections in parallel', ['parallelReview'], '[aria-label="Write sections in parallel"]'],
    ['Research and tools', ['enableTools', 'researchBeforeWriting'], '[aria-label="Research before writing"]'],
    ['Write a Brief', ['writeBrief'], '[aria-label="Write a Brief"]'],
    ['Apply project conventions', ['claudeContext'], '[aria-label*="Claude conventions"]'],
    ['Explanation model and effort', ['model', 'provider', 'effort', 'thinking'], '[aria-label="Explanation model"]'],
    ['Hide noise in diffs · Whitespace, line breaks, comments, moved code, lockfiles', ['diffAppearance'], '[data-settings-noise]'],
    ['Sync Viewed with GitHub', ['syncViewed'], '[aria-label="Sync Viewed with GitHub"]'],
    ['Show changed symbols in the file tree', ['treeSymbols'], '[aria-label="Show changed symbols in the file tree"]'],
    ['Mark symbols viewed on scroll', ['autoViewSymbols'], '[aria-label^="Mark a symbol viewed"]'],
    ['Peek at symbols on hover', ['peekOnHover'], '[aria-label^="Peek at a symbol"]'],
    ['Simplify import changes', ['smartImports'], '[aria-label="Simplify import changes"]'],
    ['Custom instructions', ['instructions'], 'textarea'],
  ],
  queue: [
    ['Hide inactive PRs', ['prInactivityDays'], '#queue-defaults-title'],
    ['Ignore Dependabot PRs', ['ignoreDependabotPrs'], '#queue-defaults-title'],
    ['Automatic briefings', ['autoBriefings'], '#briefing-defaults-title'],
    ['Overall daily limit', ['briefingDailyLimit'], '#settings-briefing-limit'],
    ['Daily limit per repository', ['repositoryBriefingDailyLimit'], '#settings-repository-briefing-limit'],
    ['Briefing model and effort', ['proactiveReviewOverrides', 'proactiveModel', 'proactiveProvider', 'proactiveEffort'], '#briefing-model-title'],
  ],
  repositories: [['Watch repositories, link clones and edit overrides', []]],
  notifications: [
    ['Desktop notifications', ['notifications'], '#notifications-where-title'],
    ['In-app notifications, mentions, replies, checks, approvals, snooze and bots', ['notificationSettings'], '[aria-label="In-app notifications"]'],
    ['Menu bar badge and Dock icon', ['menubarSettings'], '#menubar-settings-title'],
  ],
  integrations: [
    ['External editor', ['editor'], '#editor-title'],
    ['Terminal app, font and refresh', ['terminalApp', 'terminalFont', 'terminalRefresh'], '#terminal-settings-title'],
    ['Preloading, queue and hourly GitHub budget', ['predictNavigation', 'preloadAmount', 'prepareQueue', 'preloadBudgetPercent'], '#preloading-title'],
    ['GitHub cache, disk storage and history', ['githubCacheSizeMB'], '#github-cache-title'],
    ['Set up Claude Code and Codex', ['claudePath', 'codexPath'], '#ai-setup-title'],
    ['Menu bar icon', ['trayEnabled'], '[aria-label="Menu bar icon"]'],
    ['Anonymous usage analytics', ['analytics'], '[aria-label="Anonymous usage analytics"]'],
    ['Environment, walkthrough, setup and logs', [], '#harness-environment-title'],
  ],
  sharing: [['Manage and revoke shared explanations', []]],
  usage: [['Costs, tokens and automatic briefings', []]],
  updates: [['Release channel, stable and prerelease versions', []]],
  diagnostics: [['Sync health, conflict resolution and export', []]],
};

export function settingsMatches(query: string, changed?: ReadonlySet<keyof Preferences>) {
  const words = query.toLowerCase().trim().split(/\s+/);
  return sectionIds.flatMap(section => {
    const text = settingsSections[section].join(' ');
    const rows = fields[section].filter(([label, keys]) =>
      (!changed || keys.some(k => changed.has(k))) &&
      words.every(word => (text + ' ' + label + ' ' + keys.join(' ')).toLowerCase().includes(word)));
    return rows.length ? [{ section, rows }] : [];
  });
}
