import { preferencesUpdated } from './use-repository-settings';
import { useEffect, useRef, useState } from 'react';
import { initialSetup, normalizeSetup, offersSetup, type OnboardingState, type SetupDraft } from './onboarding';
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
  // Nothing is written for an account until its saved setup has loaded. Until then, persist() only updates
  // current.current and marks it as holding writes for that account; a successful load merges them over the saved
  // setup and writes once. A failed load writes nothing and keeps them for the next try.
  const loadedAccount = useRef<string | null | undefined>(undefined);
  const held = useRef<{ account: string | null } | null>(null);
  // Bumped on every account change, so a read started for an earlier account (even the same one, A → B → A) is ignored.
  const epoch = useRef(0);
  // The read in flight, shared by the launch check and Set up review queue. It is dropped once it settles. After a
  // successful read the in-memory setup is the record, so the account is not read again.
  const loading = useRef<{ epoch: number; promise: Promise<OnboardingState> } | null>(null);
  const seenLogin = useRef(login);
  if (seenLogin.current !== login) {
    seenLogin.current = login;
    epoch.current++;
    held.current = null;
    current.current = {};
    loadedAccount.current = undefined;
    loading.current = null;
  }
  function loadSaved(): Promise<OnboardingState> {
    const account = latest.current.login;
    if (loadedAccount.current === account) return Promise.resolve(current.current);
    const started = epoch.current;
    if (loading.current?.epoch === started) return loading.current.promise;
    const promise = window.electronAPI.loadOnboarding().then((loaded) => {
      const saved = { ...loaded, draft: loaded.draft ? normalizeSetup(loaded.draft) : undefined };
      if (epoch.current !== started) return saved;
      loadedAccount.current = account;
      setLoadedFor(account);
      if (held.current?.account !== account) {
        current.current = saved;
        setState(saved);
        return saved;
      }
      held.current = null;
      const merged = mergeOnboarding(saved, current.current);
      void persist(merged).catch(() => setError('Could not save setup progress. Keep this window open and retry.'));
      return merged;
    });
    const entry = { epoch: started, promise };
    loading.current = entry;
    const settle = () => {
      if (loading.current === entry) loading.current = null;
    };
    promise.then(settle, settle);
    return promise;
  }
  useEffect(() => {
    // An account change cleared the setup (above): show that, and wait for the new account's load.
    setState(current.current);
    setLoadedFor(loadedAccount.current);
  }, [login]);
  useEffect(() => {
    if (!ready) return;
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
    current.current = next;
    setState(next);
    if (loadedAccount.current !== account) {
      held.current = { account };
      return Promise.resolve();
    }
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
    if (loadedAccount.current === login) {
      begin();
      return;
    }
    // Open only on the current account's loaded setup; a read that an account change made stale waits again.
    const attempt = (): Promise<void> =>
      loadSaved().then(() => (loadedAccount.current === latest.current.login ? begin() : attempt()));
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
  const loaded = ready && loadedFor === login && loadedAccount.current === login;
  return {
    ready: loaded,
    state,
    /**
     * A sample guide's last step offers setup only to someone who hasn't completed it. Until the saved setup has loaded
     * (or when the load failed) it is offered, as before; start() then retries the load.
     */
    offerSetup: !loaded || offersSetup(state),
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

/**
 * Writes held before the load, over the saved setup. Unset fields don't hide saved ones, and a notification prompt
 * already answered on disk (such as a dismissal) stays answered.
 */
function mergeOnboarding(saved: OnboardingState, newer: OnboardingState): OnboardingState {
  const set = Object.fromEntries(Object.entries(newer).filter(([, value]) => value !== undefined)) as OnboardingState;
  const merged: OnboardingState = { ...saved, ...set };
  if (saved.desktop || newer.desktop) {
    merged.desktop = { ...saved.desktop, ...newer.desktop };
    if (saved.desktop?.prompt) merged.desktop.prompt = saved.desktop.prompt;
  }
  return merged;
}
