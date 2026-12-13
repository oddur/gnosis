import { preferencesUpdated } from './use-repository-settings';
import { useEffect, useRef, useState } from 'react';
import { initialSetup, normalizeSetup, type OnboardingState, type SetupDraft } from './onboarding';
import type { Preferences } from './types';
import type { QueueViewsState } from './saved-views';
import { offerDesktopSetup, recordDesktopOutcome, type DesktopOutcome, type DesktopStep } from './desktop-setup';

export function useOnboarding(
  prefs: Preferences | null,
  login: string | null,
  views?: QueueViewsState,
  firstUse = true
) {
  const [state, setState] = useState<OnboardingState>({});
  const [loadedFor, setLoadedFor] = useState<string | null | undefined>(undefined);
  const current = useRef(state);
  const [open, setOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [offerTour, setOfferTour] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const ready = !!prefs;
  const latest = useRef({ prefs, views, open, login });
  latest.current = { prefs, views, open, login };
  // The saved setup for one account, read once. Starting setup waits for it, so a paused setup is never
  // replaced by a fresh one; a failed read is forgotten so the next start retries it.
  const loading = useRef<{ login: string | null; promise: Promise<OnboardingState> } | null>(null);
  function loadSaved(): Promise<OnboardingState> {
    const account = latest.current.login;
    if (loading.current?.login === account) return loading.current.promise;
    const promise = window.electronAPI.loadOnboarding().then((saved) => {
      saved = { ...saved, draft: saved.draft ? normalizeSetup(saved.draft) : undefined };
      if (latest.current.login === account) {
        current.current = saved;
        setState(saved);
        setLoadedFor(account);
      }
      return saved;
    });
    const entry = { login: account, promise };
    loading.current = entry;
    promise.catch(() => {
      if (loading.current === entry) loading.current = null;
    });
    return promise;
  }
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void loadSaved()
      .then(() => {
        if (!alive || latest.current.open) return;
        // The setup as it stands now: a cached load may predate a Finish later.
        const saved = current.current;
        const preferences = latest.current.prefs;
        // A new installation starts in the workbench. Resume an interrupted wizard only
        // when the user has already started it and hasn't chosen Finish later.
        if (firstUse && preferences && !preferences.firstRunSeen && saved.draft && !saved.paused && !saved.completed) {
          setOpen(true);
        }
      })
      .catch(() => {
        if (alive) setError('Could not load setup progress. Run setup again to retry.');
      });
    return () => {
      alive = false;
    };
  }, [ready, login]);
  function persist(next: OnboardingState) {
    current.current = next;
    setState(next);
    const operation = writes.current.then(() => window.electronAPI.saveOnboarding(next, login));
    writes.current = operation.catch(() => {});
    return operation;
  }
  const change = (draft: SetupDraft) => {
    setError('');
    void persist({ ...current.current, draft }).catch(() =>
      setError('Could not save setup progress. Keep this window open and retry.')
    );
  };
  const begin = () => {
    const preferences = latest.current.prefs;
    if (!preferences) return;
    const saved = current.current;
    const fresh = initialSetup(preferences, latest.current.views);
    const draft =
      !saved.completed && saved.draft
        ? saved.draft
        : {
            ...fresh,
            goals: saved.draft?.goals ?? fresh.goals,
            start: saved.draft?.start ?? fresh.start,
            refinements: saved.draft?.refinements ?? fresh.refinements,
          };
    void persist({ ...saved, draft, completed: false, paused: false }).catch(() =>
      setError('Could not save setup progress. Try again.')
    );
    setOpen(true);
  };
  const start = () => {
    if (!prefs) return;
    setTourOpen(false);
    setOfferTour(false);
    setError('');
    // Before the saved setup has loaded, current.current is empty: wait for it, and never write over
    // the saved setup when it can't be read.
    if (loadedFor === login) {
      begin();
      return;
    }
    const account = login;
    void loadSaved().then(
      () => {
        if (latest.current.login === account) begin();
      },
      () => setError('Could not load setup progress. Run setup again to retry.')
    );
  };
  const pause = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await persist({ ...current.current, paused: true });
      setOpen(false);
    } catch {
      setError('Could not save setup progress. Try Finish later again.');
    } finally {
      setSaving(false);
    }
  };
  const apply = async (): Promise<Preferences | undefined> => {
    if (!current.current.draft || saving) return;
    setSaving(true);
    setError('');
    try {
      await writes.current;
      const nextPrefs = await window.electronAPI.applyOnboarding(current.current.draft, login);
      preferencesUpdated(nextPrefs);
      const next = { ...current.current, completed: true, paused: false, tourStep: 0, tourCompleted: false };
      current.current = next;
      setState(next);
      setOpen(false);
      setOfferTour(true);
      return nextPrefs;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          : 'Could not apply setup. Try again.'
      );
    } finally {
      setSaving(false);
    }
  };
  const startTour = () => {
    setOfferTour(false);
    setTourOpen(true);
  };
  const tourStep = (step: number) => {
    void persist({ ...current.current, tourStep: step }).catch(() => setError('Could not save walkthrough progress.'));
  };
  const endTour = (completed = false) => {
    setTourOpen(false);
    void persist({
      ...current.current,
      tourCompleted: completed,
      tourStep: completed ? 0 : current.current.tourStep,
    }).catch(() => setError('Could not save walkthrough progress.'));
  };
  /** Notifications and menu bar steps: remember each answer as it is given, in setup or on their own. */
  const desktopOutcome = (step: DesktopStep, outcome: DesktopOutcome) => {
    void persist({
      ...current.current,
      desktop: recordDesktopOutcome(current.current.desktop, step, outcome),
    }).catch(() => setError('Could not save your notification setup.'));
  };
  const answerDesktopPrompt = (prompt: 'started' | 'dismissed') => {
    if (current.current.desktop?.prompt) return;
    void persist({ ...current.current, desktop: { ...current.current.desktop, prompt } }).catch(() =>
      setError('Could not save your notification setup.')
    );
  };
  const startDesktop = () => {
    setOfferTour(false);
    answerDesktopPrompt('started');
    setDesktopOpen(true);
  };
  const loaded = ready && loadedFor === login;
  return {
    ready: loaded,
    state,
    open,
    tourOpen,
    offerTour,
    setOfferTour,
    saving,
    error,
    start,
    pause,
    apply,
    change,
    startTour,
    tourStep,
    endTour,
    desktopOpen,
    startDesktop,
    closeDesktop: () => setDesktopOpen(false),
    desktopOutcome,
    /** The one-time prompt for people who finished setup before the notifications and menu bar steps. */
    offerDesktop:
      loaded &&
      !open &&
      !desktopOpen &&
      !offerTour &&
      offerDesktopSetup({ state, firstRunSeen: prefs.firstRunSeen, guestMode: prefs.guestMode, signedIn: !!login }),
    dismissDesktopOffer: () => answerDesktopPrompt('dismissed'),
  };
}
