import { LoadingIndicator } from './LoadingState';
import { RepositorySettingsList } from './RepositorySettingsList';
import { ModelEffortSelect } from './ModelEffortSelect';
import { effortLabels, normalizeEffort } from '../lib/effort';
import { GitHubIcon } from '../lib/constants';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Check, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog';
import { Button } from './ui/button';
import {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireTitle,
  QuestionnaireDescription,
  QuestionnaireProgress,
  QuestionnaireChoices,
  QuestionnaireChoice,
  QuestionnairePrevious,
  QuestionnaireNext,
  QuestionnaireSubmit,
} from './ui/questionnaire';
import { RepositoryPicker } from './RepositoryPicker';
import { SearchableSelect } from './SearchableSelect';
import { QueueFilterPanel } from './QueueFilterPanel';
import {
  SETUP_GOALS,
  setupSteps,
  setupPrerequisite,
  setupViews,
  recommendedSetupModel,
  setupForInstalledProviders,
  type SetupDraft,
  type SetupStep,
} from '../lib/onboarding';
import { normalizeQueueFilters } from '../lib/queue-filters';
import { PROVIDERS, PROVIDER_IDS, type Provider } from '../lib/models';
import type { QueueItem } from '../lib/workbench';
import { MenubarSetupItem, NotificationsSetupItem, useSystemSettingsPanes } from './DesktopSetup';
import { DESKTOP_STEPS, type DesktopOutcome, type DesktopSetupState, type DesktopStep } from '../lib/desktop-setup';
import { rendererPlatform } from '../lib/platform';

export function OnboardingSetup({
  draft,
  onChange,
  onPause,
  onApply,
  onConnect,
  login,
  items,
  saving,
  saveError,
  desktop,
  onDesktopOutcome,
}: {
  draft: SetupDraft;
  onChange: (draft: SetupDraft) => void;
  onPause: () => void;
  onApply: () => void;
  onConnect: () => void;
  login: string | null;
  items: QueueItem[];
  saving: boolean;
  saveError: string;
  desktop?: DesktopSetupState;
  onDesktopOutcome: (step: DesktopStep, outcome: DesktopOutcome) => void;
}) {
  const platform = rendererPlatform();
  const panes = useSystemSettingsPanes();
  const title = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState('');
  const [cli, setCli] = useState<Partial<Record<Provider, 'found' | 'missing' | 'error'>> | null>(null);
  const [retry, setRetry] = useState(0);
  const [linkError, setLinkError] = useState('');
  const latest = useRef({ draft, onChange });
  latest.current = { draft, onChange };
  const available = PROVIDER_IDS.filter((id) => cli?.[id] === 'found');
  const detectionFailed = PROVIDER_IDS.some(id => cli?.[id] === 'error');
  const modelOptions = (role: 'explanation' | 'briefing') =>
    available.flatMap((provider) =>
      PROVIDERS[provider].models.map((model) => ({
        value: model.id,
        label: `${PROVIDERS[provider].label} · ${model.label}${model.id === recommendedSetupModel(provider, role) ? ' (recommended)' : ''}`,
      }))
    );
  const patch = (next: Partial<SetupDraft>) => {
    setError('');
    onChange({ ...draft, ...next });
  };
  const steps = setupSteps(draft.local, platform);
  const active = steps.includes(draft.step) ? draft.step : 'goals';
  const progress = `Step ${steps.indexOf(active) + 1} of ${steps.length}`;
  const checkingAI = active === 'ai';
  // Populate the checklist once, then refresh when the AI step opens or the user retries.
  const checkTools = checkingAI || cli === null;
  useEffect(() => {
    if (!checkTools) return;
    let alive = true;
    setCli(null);
    void Promise.allSettled(PROVIDER_IDS.map((provider) => window.electronAPI.checkCliInstalled(provider, true))).then(
      (results) => {
        if (!alive) return;
        const statuses: Partial<Record<Provider, 'found' | 'missing' | 'error'>> = {};
        results.forEach((result, index) => {
          statuses[PROVIDER_IDS[index]] =
            result.status === 'rejected' ? 'error' : result.value.installed ? 'found' : 'missing';
        });
        setCli(statuses);
        const installed = PROVIDER_IDS.filter((id) => statuses[id] === 'found');
        if (checkingAI && installed.length) latest.current.onChange(setupForInstalledProviders(latest.current.draft, installed));
      }
    );
    return () => {
      alive = false;
    };
  }, [checkTools, checkingAI, retry]);
  const validate = () => {
    if (active === 'goals' && !draft.local && !draft.goals.length)
      return 'Choose at least one goal, or use local reviews.';
    if (active === 'github' && !login) return 'Connect GitHub, or choose local reviews on the previous step.';
    if (active === 'repositories' && draft.goals.includes('repositories') && !draft.repositories.length)
      return 'Choose at least one repository for Repository activity.';
    if (active === 'ai' && !available.length)
      return !cli
        ? 'Checking installed AI tools. You can also set up AI later.'
        : detectionFailed
          ? 'Check again, or choose Set up AI later.'
          : 'Install an AI tool and check again, or choose Set up AI later.';
    return '';
  };
  const move = (step: string) => {
    const failure = steps.indexOf(step as SetupStep) > steps.indexOf(active) ? validate() : '';
    if (failure) {
      setError(failure);
      return;
    }
    const required = setupPrerequisite(draft, login, step as SetupStep);
    if (required) {
      patch({ step: required });
      return;
    }
    // Moving past the notifications or menu bar step without an answer counts as skipping it.
    const from = steps.indexOf(active), to = steps.indexOf(step as SetupStep);
    for (const passed of steps.slice(from, Math.max(from, to)))
      if ((DESKTOP_STEPS as readonly string[]).includes(passed) && !desktop?.[passed as DesktopStep])
        onDesktopOutcome(passed as DesktopStep, 'skipped');
    patch({ step: step as SetupStep });
  };
  const skipWarningId = useId();
  const automaticEnabled = draft.autoBriefings || Object.values(draft.repositorySettings ?? {}).some(s => s.autoBriefings === true);
  const goals = SETUP_GOALS.filter((goal) => draft.goals.includes(goal.id));
  const passed = (step: SetupStep) => steps.indexOf(step) < steps.indexOf(active);
  const desktopStatus = (name: DesktopStep) => {
    const status = desktop?.[name];
    if (status === 'completed') return 'Verified';
    if (status === 'skipped') return 'Skipped';
    if (status === 'not-seen') return 'Check again';
    return 'Optional';
  };
  const aiStatus = !cli ? 'Checking tools…'
    : available.length ? available.map(id => id === 'claude' ? 'Claude Code' : 'Codex').join(' + ')
    : detectionFailed ? 'Check again' : 'No tool found';
  const labels: Record<SetupStep, [string, string, boolean]> = {
    goals: ['Review queue', draft.local ? 'Local reviews' : `${goals.length} selected`, passed('goals')],
    github: ['GitHub', login ? `@${login}` : 'Connect account', !!login],
    repositories: ['Repositories', draft.repositories.length ? `${draft.repositories.length} followed` :
      draft.goals.includes('repositories') ? 'Choose at least one' : 'Optional', !!draft.repositories.length],
    filters: ['Queue filters', draft.days ? `Last ${draft.days} days` : 'All dates', passed('filters')],
    notifications: ['Notifications', desktopStatus('notifications'), desktop?.notifications === 'completed'],
    menubar: ['Menu bar', desktopStatus('menubar'), desktop?.menubar === 'completed'],
    ai: [draft.local ? 'AI tool' : 'AI and briefings', passed('ai') && !draft.configureAI ? 'Skipped' : aiStatus,
      passed('ai') && draft.configureAI && !!available.length],
    finish: ['Review setup', 'Confirm choices', false],
  };
  const checklist = steps.map(name => ({
    name, label: labels[name][0], detail: labels[name][1], done: labels[name][2],
    disabled: saving || !!setupPrerequisite(draft, login, name) || (name === 'finish' && active === 'ai' && !available.length),
  }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onPause();
      }}
    >
      <DialogContent
        className="setup-dialog workspace-setup"
        data-setup-step={active}
        showCloseButton={false}
        onOpenAutoFocus={event => {
          event.preventDefault();
          title.current?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (saving || document.querySelector('[data-slot=combobox-content]')) event.preventDefault();
        }}
      >
        <div className="setup-heading">
          <div>
            <DialogTitle ref={title} tabIndex={-1}>Set up Gnosis</DialogTitle>
            <DialogDescription>
              {draft.local ? 'Compare revisions on this computer without connecting GitHub.'
                : 'Choose what appears in your queue. You can resume setup later.'}
            </DialogDescription>
          </div>
          <Button variant="ghost" size="icon" disabled={saving} aria-label="Save setup and close" onClick={onPause}>
            <X size={18} />
          </Button>
        </div>
        <Questionnaire
          className="setup-questionnaire"
          item={active}
          items={steps.map((name) => ({ name }))}
          onItemChange={move}
          onSubmit={(event) => {
            event.preventDefault();
            if (saving) return;
            if (active !== 'finish') {
              move(steps[steps.indexOf(active) + 1]);
              return;
            }
            try {
              setupViews(draft);
              onApply();
            } catch (failure) {
              setError(failure instanceof Error ? failure.message : 'Check your setup choices.');
            }
          }}
        >
          <div className="setup-pages">
            <nav className="setup-checklist" aria-label="Workspace setup checklist">
              {checklist.map(({ name, label, detail, done, disabled }) => (
                <button key={name} data-setup-item={name} type="button" disabled={disabled} aria-current={active === name ? 'step' : undefined}
                  onClick={() => move(name)}>
                  {done ? <Check size={15} aria-label="Complete" /> : <span aria-hidden="true" />}
                  <span>{label}<small>{detail}</small></span>
                </button>
              ))}
            </nav>
            <div className="setup-current">
              <div className="setup-position">
                <QuestionnaireProgress className="setup-progress" aria-label="Setup progress" aria-valuetext={progress}>
                  {progress}
                </QuestionnaireProgress>
                <select aria-label="Workspace setup checklist" value={active} disabled={saving}
                  onChange={event => move(event.target.value)}>
                  {checklist.map(({ name, label, detail, disabled }) =>
                    <option key={name} value={name} disabled={disabled}>{label} · {detail}</option>)}
                </select>
              </div>
          <div inert={saving} className="setup-body">
            <QuestionnaireItem name="goals" multiple>
              <QuestionnaireTitle>Choose queue views</QuestionnaireTitle>
              <QuestionnaireDescription>
                Each selection creates a saved view. Choose as many as you need.
              </QuestionnaireDescription>
              <QuestionnaireChoices className="setup-choices">
                {SETUP_GOALS.map((goal) => (
                  <QuestionnaireChoice
                    key={goal.id}
                    data-setup-goal={goal.id}
                    value={goal.id}
                    checked={!draft.local && draft.goals.includes(goal.id)}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...draft.goals, goal.id]
                        : draft.goals.filter((id) => id !== goal.id);
                      patch({
                        local: false,
                        goals: [...new Set(next)],
                        start: next.includes(draft.start) ? draft.start : (next[0] ?? 'review'),
                      });
                    }}
                  >
                    <strong>{goal.label}</strong>
                    <span className="setup-choice-description">{goal.description}</span>
                  </QuestionnaireChoice>
                ))}
              </QuestionnaireChoices>
              <Button
                type="button"
                className="setup-local"
                variant={draft.local ? 'secondary' : 'ghost'}
                onClick={() => patch({ local: !draft.local })}
                aria-pressed={draft.local}
              >
                {draft.local && <Check size={15} />}Use local reviews without GitHub
              </Button>
            </QuestionnaireItem>
            {!draft.local && (
              <QuestionnaireItem name="github">
                <QuestionnaireTitle>Connect your GitHub account</QuestionnaireTitle>
                <QuestionnaireDescription>
                  Gnosis uses your access to find PRs and load their code, comments, and checks.
                </QuestionnaireDescription>
                {login ? (
                  <p className="setup-connected">
                    <Check size={18} />
                    Connected as <strong>{login}</strong>
                  </p>
                ) : (
                  <Button type="button" data-setup-action="connect" onClick={onConnect}>
                    <GitHubIcon className="size-4" />
                    Connect GitHub
                  </Button>
                )}
                <p className="setup-note">
                  Browser sign-in, device code, and personal access tokens are supported. AI sign-in is separate.
                </p>
              </QuestionnaireItem>
            )}
            {!draft.local && (
              <QuestionnaireItem name="repositories">
                <QuestionnaireTitle>
                  {draft.goals.includes('repositories')
                    ? 'Which repositories should appear in your queue?'
                    : 'Follow any repositories?'}
                </QuestionnaireTitle>
                <QuestionnaireDescription>
                  {draft.goals.includes('repositories')
                    ? 'Add repositories for your Repository activity view.'
                    : 'Optional. Your own PRs and review requests are included without adding repositories.'}
                </QuestionnaireDescription>
                <RepositoryPicker
                  value={draft.repositories}
                  onChange={(repositories) => patch({ repositories })}
                  search
                />
                <RepositorySettingsList repositories={draft.repositories} settings={draft.repositorySettings ?? {}}
                  defaults={{ prInactivityDays: draft.days, ignoreDependabotPrs: draft.ignoreDependabot, autoBriefings: draft.autoBriefings, briefingDailyLimit: draft.dailyLimit, repositoryBriefingDailyLimit: draft.repositoryDailyLimit }}
                  onChange={repositorySettings => patch({ repositorySettings })} />
                <p className="setup-note">
                  Following a repository here adds its open PRs to Gnosis and leaves your GitHub watch settings unchanged.
                </p>
              </QuestionnaireItem>
            )}
            {!draft.local && (
              <QuestionnaireItem name="filters">
                <QuestionnaireTitle>Queue filters</QuestionnaireTitle>
                <QuestionnaireDescription>
                  Choose which PRs appear in your queue.
                </QuestionnaireDescription>
                <label className="setup-field">
                  PRs last updated
                  <SearchableSelect
                    label="PRs last updated"
                    value={String(draft.days)}
                    onValueChange={(value) => patch({ days: Number(value) })}
                    options={[0, 7, 14, 30, 90, 180, 365].map((days) => ({
                      value: String(days),
                      label: days ? `Within ${days} days` : 'Any time',
                    }))}
                  />
                </label>
                <label className="setup-check">
                  <input
                    type="checkbox"
                    checked={draft.ignoreDependabot}
                    onChange={(event) => patch({ ignoreDependabot: event.target.checked })}
                  />
                  Hide Dependabot PRs
                </label>
                <p className="setup-note">
                  These defaults apply to read and unread PRs across Gnosis. Saved views can narrow the results further.
                </p>
                <details>
                  <summary>Refine labels, authors, or target branches</summary>
                  <QueueFilterPanel
                    setup
                    filters={normalizeQueueFilters(draft.refinements)}
                    items={items}
                    onChange={(change) => patch({ refinements: { ...draft.refinements, ...change } })}
                  />
                </details>
              </QuestionnaireItem>
            )}
            {steps.includes('notifications') && (
              <NotificationsSetupItem
                platform={platform}
                panes={panes}
                outcome={desktop?.notifications}
                onOutcome={(outcome) => onDesktopOutcome('notifications', outcome)}
                onLater={() => move(steps[steps.indexOf('notifications') + 1])}
              />
            )}
            {steps.includes('menubar') && (
              <MenubarSetupItem
                panes={panes}
                outcome={desktop?.menubar}
                onOutcome={(outcome) => onDesktopOutcome('menubar', outcome)}
                onLater={() => move(steps[steps.indexOf('menubar') + 1])}
              />
            )}
            <QuestionnaireItem name="ai">
              <QuestionnaireTitle>Explanations and briefings</QuestionnaireTitle>
              <QuestionnaireDescription>
                {draft.local ? 'Choose a tool to explain local changes. You can also set it up later.'
                  : 'AI is optional. You can review code and comments without setting up a model.'}
              </QuestionnaireDescription>
              <div className="setup-cli">
                <span role="status">
                  {cli === null
                    ? <LoadingIndicator announce={false}>Checking Claude Code and Codex…</LoadingIndicator>
                    : available.length
                      ? `${available.map((id) => (id === 'claude' ? 'Claude Code' : 'Codex')).join(' and ')} found on this computer.`
                      : detectionFailed
                        ? 'Tool detection was incomplete. Check again or set up AI later.'
                        : 'No AI tool found yet. You can still read PRs and inspect diffs.'}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={cli === null}
                  onClick={() => setRetry((value) => value + 1)}
                >
                  Check again
                </Button>
              </div>
              {cli &&
                PROVIDER_IDS.filter((id) => cli[id] === 'error').map((id) => (
                  <p key={id} className="setup-note" role="status">
                    Could not check {PROVIDERS[id].label}. Use Check again to retry.
                  </p>
                ))}
              {available.length > 0 && (
                <div className="setup-ai-roles">
                  <p className="setup-note">Higher effort allows more reasoning time and can take longer.</p>
                  <div className="setup-ai-role">
                    <div>
                      <label htmlFor="setup-explanation-model">Explanations</label>
                      <p id="setup-explanation-help" className="setup-note">
                        On-demand walkthroughs that show the code alongside each topic. Sign in to the tool in your terminal first.
                      </p>
                    </div>
                    <ModelEffortSelect
                      id="setup-explanation-model"
                      label="Explanation model"
                      describedBy="setup-explanation-help"
                      provider={draft.provider}
                      model={draft.model}
                      effort={normalizeEffort(draft.provider, draft.model, draft.effort)}
                      options={modelOptions('explanation')}
                      onChange={(selection) => patch({ ...selection, configureAI: true })}
                    />
                  </div>
                  {!draft.local && (
                    <div className="setup-ai-role">
                      <div>
                        <label htmlFor="setup-briefing-model">Briefings</label>
                        <p id="setup-briefing-help" className="setup-note">
                          Short summaries to help you triage the review queue.
                        </p>
                      </div>
                      <ModelEffortSelect
                        id="setup-briefing-model"
                        label="Briefing model"
                        describedBy="setup-briefing-help"
                        provider={draft.briefingProvider}
                        model={draft.briefingModel}
                        effort={normalizeEffort(
                          draft.briefingProvider,
                          draft.briefingModel,
                          draft.briefingEffort,
                          false
                        )}
                        options={modelOptions('briefing')}
                        onChange={(selection) =>
                          patch({
                            briefingProvider: selection.provider,
                            briefingModel: selection.model,
                            briefingEffort: selection.effort,
                            configureAI: true,
                          })
                        }
                      />
                    </div>
                  )}
                </div>
              )}
              {cli && (
                <details className="setup-ai-guides" open={available.length === 0 || undefined}>
                  <summary>
                    {available.length ? 'Installation and sign-in guides' : 'Install Claude Code or Codex'}
                  </summary>
                  <p className="setup-note">
                    Gnosis detects installed tools. Check your sign-in and model access in the terminal.
                  </p>
                  <div className="setup-guide-links">
                    {PROVIDER_IDS.map((provider) => (
                      <Button
                        key={provider}
                        type="button"
                        variant="link"
                        className="setup-link"
                        onClick={() => {
                          setLinkError('');
                          void window.electronAPI
                            .openExternal(
                              provider === 'claude'
                                ? 'https://code.claude.com/docs/en/setup'
                                : 'https://developers.openai.com/codex/cli/'
                            )
                            .catch(() => setLinkError('Could not open the guide. Try again.'));
                        }}
                      >
                        {provider === 'claude' ? 'Claude Code' : 'Codex'} guide <ArrowRight size={14} />
                      </Button>
                    ))}
                  </div>
                </details>
              )}
              {linkError && <p role="alert">{linkError}</p>}
              {!draft.local && available.length > 0 && (
                <div className="setup-ai-automation">
                  <label className="setup-check">
                    <input
                      type="checkbox"
                      checked={draft.autoBriefings}
                      onChange={(event) => patch({ autoBriefings: event.target.checked })}
                    />
                    Create automatic briefings by default
                  </label>
                  {automaticEnabled && (
                    <label className="setup-field">
                      Daily limit across all repositories
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={draft.dailyLimit}
                        onChange={(event) =>
                          patch({ dailyLimit: Math.min(100, Math.max(1, Number(event.target.value) || 1)) })
                        }
                      />
                      <span className="setup-note">
                        Each automatic attempt counts. Manual briefings are excluded. The limit resets at midnight.
                      </span>
                    </label>
                  )}
                </div>
              )}
              {automaticEnabled && !draft.local && (
                <p className="setup-note" id={skipWarningId}>
                  Choosing “Set up AI later” turns off automatic briefings when you apply setup, even for repositories with custom settings.
                </p>
              )}
              <Button
                type="button"
                variant="ghost"
                aria-describedby={automaticEnabled && !draft.local ? skipWarningId : undefined}
                data-setup-action="skip-ai"
                onClick={() => patch({ autoBriefings: false, configureAI: false, repositorySettings: Object.fromEntries(Object.entries(draft.repositorySettings ?? {}).map(([repo, settings]) => [repo, settings.autoBriefings === true ? { ...settings, autoBriefings: false } : settings])), step: 'finish' })}
              >
                Set up AI later
              </Button>
            </QuestionnaireItem>
            <QuestionnaireItem name="finish">
              <QuestionnaireTitle>
                Review setup
              </QuestionnaireTitle>
              <QuestionnaireDescription>
                {draft.local ? 'Apply setup to start comparing local revisions. Your saved queue views stay as they are.'
                  : 'Confirm your saved views and choose which one to open first.'}
              </QuestionnaireDescription>
              {!draft.local && (
                <div className="setup-views">
                  {goals.map((goal) => (
                    <label className="setup-field" key={goal.id}>
                      {goal.view}
                      <input
                        aria-label={`${goal.view} view name`}
                        maxLength={60}
                        value={draft.names[goal.id]}
                        onChange={(event) => patch({ names: { ...draft.names, [goal.id]: event.target.value } })}
                      />
                      <span className="setup-note">{goal.description}</span>
                    </label>
                  ))}
                  <label className="setup-field">
                    Open first
                    <SearchableSelect
                      label="Starting view"
                      value={draft.start}
                      options={goals.map((goal) => ({ value: goal.id, label: draft.names[goal.id] || goal.view }))}
                      onValueChange={(value) => patch({ start: value as SetupDraft['start'] })}
                    />
                  </label>
                </div>
              )}
              <ul className="setup-summary">
                {draft.configureAI && (
                  <>
                    <li>
                      Explanations: {PROVIDERS[draft.provider].label} ·{' '}
                      {PROVIDERS[draft.provider].models.find((model) => model.id === draft.model)?.label}
                      {` · ${effortLabels[normalizeEffort(draft.provider, draft.model, draft.effort)]} effort`}
                    </li>
                    {!draft.local && (
                      <li>
                        Briefings: {PROVIDERS[draft.briefingProvider].label} ·{' '}
                        {
                          PROVIDERS[draft.briefingProvider].models.find((model) => model.id === draft.briefingModel)
                            ?.label
                        }
                        {` · ${effortLabels[normalizeEffort(draft.briefingProvider, draft.briefingModel, draft.briefingEffort, false)]} effort`}
                      </li>
                    )}
                  </>
                )}
                {!draft.local && (
                  <li>
                    {draft.repositories.length} {draft.repositories.length === 1 ? 'repository' : 'repositories'} followed ·{' '}
                    {draft.days ? `PRs updated in the last ${draft.days} ${draft.days === 1 ? 'day' : 'days'}` : 'PRs from any date'}
                  </li>
                )}
                {!draft.local && Object.keys(draft.repositorySettings ?? {}).length > 0 && (
                  <li>Repositories with custom settings · {Object.keys(draft.repositorySettings ?? {}).length}</li>
                )}
                {!draft.local && <li>{draft.ignoreDependabot ? 'Dependabot hidden' : 'Dependabot included'}</li>}
                <li>
                  {automaticEnabled && !draft.local
                    ? `Automatic briefings · ${draft.dailyLimit} ${draft.dailyLimit === 1 ? 'attempt' : 'attempts'} per day`
                    : 'AI generation starts only when you ask'}
                </li>
              </ul>
              <p className="setup-note">
                {draft.local ? 'You can connect GitHub later in Settings.'
                  : 'Running setup again updates these views. Other saved views, reviews and drafts are kept.'}
              </p>
            </QuestionnaireItem>
          </div>
            </div>
          </div>
          {(error || saveError) && (
            <p className="setup-error" role="alert">
              {error || saveError}
            </p>
          )}
          <div className="setup-actions">
            <Button type="button" variant="ghost" data-setup-action="pause" onClick={onPause} disabled={saving}>
              Finish later
            </Button>
            <div>
              <QuestionnairePrevious data-setup-action="back" disabled={saving}>Back</QuestionnairePrevious>
              <QuestionnaireNext data-setup-action="next"
                disabled={saving || (active === 'ai' && available.length === 0)}
                onClick={(event) => {
                  event.preventDefault();
                  move(steps[steps.indexOf(active) + 1]);
                }}
              >
                Next
              </QuestionnaireNext>
              <QuestionnaireSubmit data-setup-action="apply"
                disabled={saving}
                onClick={(event) => {
                  event.preventDefault();
                  try {
                    setupViews(draft);
                    onApply();
                  } catch (failure) {
                    setError(failure instanceof Error ? failure.message : 'Check your choices.');
                  }
                }}
              >
                {saving ? 'Applying…' : 'Apply setup'}
              </QuestionnaireSubmit>
            </div>
          </div>
        </Questionnaire>
      </DialogContent>
    </Dialog>
  );
}
