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
  // Every write bumps `written`; `unloaded` marks a write made before the account's saved setup loaded. Such a
  // write can replace the whole file, so the load merges the saved setup under it and writes the result back.
  const written = useRef(0);
  const unloaded = useRef(false);
  const loadedAccount = useRef<string | null | undefined>(undefined);
  // The read in flight, shared by the launch check and Set up review queue. It is dropped once it settles: a later
  // read goes to disk again, and a failed read is retried by the next start.
  const loading = useRef<{ login: string | null; promise: Promise<OnboardingState> } | null>(null);
  function loadSaved(): Promise<OnboardingState> {
    const account = latest.current.login;
    if (loading.current?.login === account) return loading.current.promise;
    const before = written.current;
    const promise = window.electronAPI.loadOnboarding().then((loaded) => {
      const saved = { ...loaded, draft: loaded.draft ? normalizeSetup(loaded.draft) : undefined };
      if (latest.current.login !== account) return saved;
      const newer = unloaded.current || written.current !== before;
      unloaded.current = false;
      loadedAccount.current = account;
      setLoadedFor(account);
      if (!newer) {
        current.current = saved;
        setState(saved);
        return saved;
      }
      // Something was saved while the read was in flight: keep it over what the read returned.
      const merged = mergeOnboarding(saved, current.current);
      void persist(merged).catch(() => setError('Could not save setup progress. Keep this window open and retry.'));
      return merged;
    });
    const entry = { login: account, promise };
    loading.current = entry;
    const settle = () => {
      if (loading.current === entry) loading.current = null;
    };
    promise.then(settle, settle);
    return promise;
  }
  useEffect(() => {
    if (!ready) return;
    // Another account's setup must not leak into this one while its own loads.
    if (loadedAccount.current !== undefined && loadedAccount.current !== login) {
      loadedAccount.current = undefined;
      current.current = {};
      setState({});
    }
    let alive = true;
    void loadSaved()
      .then(() => {
        if (!alive || latest.current.open) return;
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
    const account = latest.current.login;
    written.current++;
    if (loadedAccount.current !== account) unloaded.current = true;
    current.current = next;
    setState(next);
    const operation = writes.current.then(() => window.electronAPI.saveOnboarding(next, account));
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
    // the saved setup when it can't be read. If the account changes during the read, wait for the new
    // account's setup instead.
    if (loadedFor === login) {
      begin();
      return;
    }
    const attempt = (): Promise<void> => {
      const account = latest.current.login;
      return loadSaved().then(() => (latest.current.login === account ? begin() : attempt()));
    };
    void attempt().catch(() => setError('Could not load setup progress. Run setup again to retry.'));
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

/** The saved setup with the fields written since the read on top. Unset fields don't hide saved ones. */
function mergeOnboarding(saved: OnboardingState, newer: OnboardingState): OnboardingState {
  const set = Object.fromEntries(Object.entries(newer).filter(([, value]) => value !== undefined)) as OnboardingState;
  const merged: OnboardingState = { ...saved, ...set };
  if (saved.desktop && newer.desktop) merged.desktop = { ...saved.desktop, ...newer.desktop };
  return merged;
}
