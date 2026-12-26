import { NOISE_SWITCH_KEYS } from './noise-switches';
import { modelChoice, normalizeExplanationPreferences, withoutModelChoice, type ExplanationPreferences } from './explanation-options';
import lucideIconNames from './lucide-icon-names.json';
import type { Preferences } from './types';
import type { ReviewSubject } from './workbench';
import { isPrRecentlyUpdated, normalizePrInactivityDays, MAX_PR_INACTIVITY_DAYS } from './pr-inactivity';
import type { RepositoryNotificationLevel } from './notification-settings';

// Names only: main-process validation must not load React or the SVG library.
const lucideNames = new Set<string>(lucideIconNames);
export const LEGACY_REPOSITORY_ICONS: Record<string, string> = {
  book: 'book-marked',
  flask: 'flask-conical',
  gamepad: 'gamepad-2',
};
export function repositoryLucideName(icon: string): string | undefined {
  const name = icon.startsWith('lucide:') ? icon.slice(7) : (LEGACY_REPOSITORY_ICONS[icon] ?? icon);
  return lucideNames.has(name) ? name : undefined;
}
export const REPOSITORY_COLORS = ['blue', 'purple', 'cyan', 'teal', 'green', 'amber', 'orange', 'rose'] as const;
export interface RepositorySettings {
  explanation?: ExplanationPreferences;
  prInactivityDays?: number;
  ignoreDependabotPrs?: boolean;
  autoBriefings?: boolean;
  briefingDailyLimit?: number;
  icon?: string;
  color?: (typeof REPOSITORY_COLORS)[number];
  /** Notification level (#385). Unset: All for a watched repository, else the "Other repositories" default. */
  notifications?: RepositoryNotificationLevel;
  /**
   * Resolve conflicts: Merged conflicts still wait for you to review their file. On unless set to false; off, a file
   * whose every conflict is Merged is marked reviewed for you.
   */
  showMergedConflicts?: boolean;
  /**
   * Resolve conflicts: offer Undo this update after a push, which force-pushes the previous head back (#445 item 25).
   * Off unless set to true; only true is saved.
   */
  allowConflictUndo?: boolean;
  /**
   * Noise switches for this repository's diffs, by setting key (lib/noise-switches.ts): each one set here comes before
   * the reader's own. A switch not set follows the reader's.
   */
  noiseSwitches?: Record<string, boolean>;
}
export type RepositorySettingsMap = Record<string, RepositorySettings>;
export type RepositoryDefaults = Pick<
  Preferences,
  | 'prInactivityDays'
  | 'ignoreDependabotPrs'
  | 'autoBriefings'
  | 'briefingDailyLimit'
  | 'repositoryBriefingDailyLimit'
  | 'repositorySettings'
> &
  /** For the default notification level: All for watched repositories, else "Other repositories". */
  Partial<Pick<Preferences, 'watchedRepos' | 'notificationSettings'>> &
  /** The review model: the default for a repository's explanation model and effort (#573). */
  Partial<Pick<Preferences, 'provider' | 'model' | 'effort'>>;
export const repositoryKey = (repo: string) => repo.trim().toLowerCase();
export const validRepository = (repo: string) => /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repo);
export function normalizeBriefingLimit(value: unknown, fallback = 10): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : fallback;
}
export function validRepositoryIcon(value: string): boolean {
  if (repositoryLucideName(value)) return true;
  return (
    value.startsWith('emoji:') &&
    value.length <= 40 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value.slice(6)) &&
    [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value.slice(6))].length === 1
  );
}
export function normalizeRepositorySettings(input: unknown): RepositorySettingsMap {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return Object.fromEntries(
    Object.entries(input).flatMap(([name, raw]) => {
      if (!validRepository(name) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
      const v = raw as Record<string, unknown>,
        settings: RepositorySettings = {};
      if (
        typeof v.prInactivityDays === 'number' &&
        Number.isInteger(v.prInactivityDays) &&
        v.prInactivityDays >= 0 &&
        v.prInactivityDays <= MAX_PR_INACTIVITY_DAYS
      )
        settings.prInactivityDays = v.prInactivityDays;
      if (typeof v.ignoreDependabotPrs === 'boolean') settings.ignoreDependabotPrs = v.ignoreDependabotPrs;
      if (typeof v.autoBriefings === 'boolean') settings.autoBriefings = v.autoBriefings;
      if (typeof v.briefingDailyLimit === 'number' && normalizeBriefingLimit(v.briefingDailyLimit, -1) !== -1)
        settings.briefingDailyLimit = v.briefingDailyLimit;
      if (v.explanation && typeof v.explanation === 'object') settings.explanation = normalizeExplanationPreferences(v.explanation);
      if (typeof v.icon === 'string' && validRepositoryIcon(v.icon)) settings.icon = v.icon;
      if (typeof v.color === 'string' && (REPOSITORY_COLORS as readonly string[]).includes(v.color))
        settings.color = v.color as RepositorySettings['color'];
      if (typeof v.showMergedConflicts === 'boolean') settings.showMergedConflicts = v.showMergedConflicts;
      if (v.allowConflictUndo === true) settings.allowConflictUndo = true;
      if (v.notifications === 'all' || v.notifications === 'on-me' || v.notifications === 'none') settings.notifications = v.notifications;
      if (v.noiseSwitches && typeof v.noiseSwitches === 'object' && !Array.isArray(v.noiseSwitches)) {
        const switches = Object.fromEntries(
          Object.entries(v.noiseSwitches).filter(([key, value]) => NOISE_SWITCH_KEYS.has(key) && typeof value === 'boolean')
        ) as Record<string, boolean>;
        if (Object.keys(switches).length) settings.noiseSwitches = switches;
      }
      return Object.keys(settings).length ? [[repositoryKey(name), settings]] : [];
    })
  );
}
export function repositorySettings(p: RepositoryDefaults, repo: string) {
  const overrides = p.repositorySettings?.[repositoryKey(repo)] ?? {};
  return {
    prInactivityDays: overrides.prInactivityDays ?? normalizePrInactivityDays(p.prInactivityDays),
    ignoreDependabotPrs: overrides.ignoreDependabotPrs ?? p.ignoreDependabotPrs !== false,
    autoBriefings: overrides.autoBriefings ?? p.autoBriefings !== false,
    briefingDailyLimit: overrides.briefingDailyLimit ?? normalizeBriefingLimit(p.repositoryBriefingDailyLimit),
    icon: overrides.icon,
    color: overrides.color,
  };
}
export function subjectRepositories(subject: ReviewSubject): string[] {
  return [...new Set(subject.members.map((m) => repositoryKey(m.repo)))];
}
export function subjectRecentlyUpdated(
  subject: ReviewSubject,
  p: RepositoryDefaults,
  now: number,
  starred: ReadonlySet<string>
): boolean {
  return subject.members.some(
    (m) =>
      starred.has(m.url) ||
      (m.state === 'open' &&
        !m.merged &&
        isPrRecentlyUpdated(m.updatedAt, repositorySettings(p, m.repo).prInactivityDays, now))
  );
}
/** Search must include the widest configured cutoff; apply each repository's exact rule afterwards. */
export function discoveryInactivityDays(p: RepositoryDefaults): number {
  const days = [
    normalizePrInactivityDays(p.prInactivityDays),
    ...Object.keys(p.repositorySettings ?? {}).map((repo) => repositorySettings(p, repo).prInactivityDays),
  ];
  return days.includes(0) ? 0 : Math.max(...days);
}
export function repositoryDiscoverySettings(p: RepositoryDefaults) {
  return Object.entries(p.repositorySettings ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([, s]) => s.prInactivityDays !== undefined || s.ignoreDependabotPrs !== undefined)
    .map(([repo, s]) => [repo, s.prInactivityDays, s.ignoreDependabotPrs]);
}
export function localBriefingDay(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function briefingResetAt(now: number): string {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.toISOString();
}
export interface BriefingBudget {
  limit: number;
  used: number;
  remaining: number;
  resetsAt: string;
  repositories: Record<string, { limit: number; used: number; remaining: number; automatic: boolean }>;
}
export function briefingBudget(
  p: RepositoryDefaults,
  repos: string[],
  used: number,
  repositoryUsed: Record<string, number>,
  now: number
): BriefingBudget {
  const limit = normalizeBriefingLimit(p.briefingDailyLimit);
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetsAt: briefingResetAt(now),
    repositories: Object.fromEntries(
      [...new Set(repos.map(repositoryKey))].map((repo) => {
        const settings = repositorySettings(p, repo),
          used = repositoryUsed[repo] ?? 0;
        return [
          repo,
          {
            limit: settings.briefingDailyLimit,
            used,
            remaining: Math.max(0, settings.briefingDailyLimit - used),
            automatic: settings.autoBriefings,
          },
        ];
      })
    ),
  };
}
/** The kind of block `automaticBriefingBlock` returned: automatic briefings off, or a daily limit. */
export function automaticBriefingBlockReason(block: string): 'manual' | 'limit' {
  return block.startsWith('Automatic briefings are off') ? 'manual' : 'limit';
}
export function automaticBriefingBlock(
  subject: ReviewSubject,
  p: RepositoryDefaults,
  used: number,
  repositoryUsed: Record<string, number>
): string | undefined {
  const repos = subjectRepositories(subject);
  const disabled = repos.filter((repo) => !repositorySettings(p, repo).autoBriefings);
  if (disabled.length)
    return `Automatic briefings are off for ${disabled.join(', ')}. You can generate a briefing manually.`;
  if (used >= normalizeBriefingLimit(p.briefingDailyLimit))
    return 'Overall daily automatic briefing limit reached. Resets at midnight. You can generate a briefing manually.';
  const limited = repos.filter((repo) => (repositoryUsed[repo] ?? 0) >= repositorySettings(p, repo).briefingDailyLimit);
  if (limited.length)
    return `Daily automatic briefing limit reached for ${limited.join(', ')}. Resets at midnight. You can generate a briefing manually.`;
}
/**
 * "Remember for this repository" in Generate explanation: the preferences patch that makes these options the
 * repository's explanation default. File choices are not part of it. The provider, model and effort are saved only when
 * the reader chose them in the dialog (`modelChosen`); otherwise the repository keeps the override it had, or none.
 */
export function rememberExplanationDefault(
  prefs: Pick<Preferences, 'localExplanationPreferences' | 'repositorySettings'>,
  repo: string,
  options: ExplanationPreferences,
  modelChosen: boolean
): Pick<Preferences, 'localExplanationPreferences' | 'repositorySettings'> {
  const local = repo.startsWith('local:');
  const previous = local ? prefs.localExplanationPreferences?.[repo] : prefs.repositorySettings?.[repo]?.explanation;
  const value = normalizeExplanationPreferences({
    ...withoutModelChoice(options),
    ...modelChoice(modelChosen ? options : (previous ?? {})),
  });
  return local
    ? { localExplanationPreferences: { ...prefs.localExplanationPreferences, [repo]: value } }
    : { repositorySettings: { ...prefs.repositorySettings, [repo]: { ...prefs.repositorySettings?.[repo], explanation: value } } };
}
