// A checkpoint stores only a step in the bundled exercise, never a user's repo or review state.
const key = 'gnosis.sample.591.step';
export type GuideStep = 1 | 2 | 3 | 4 | 5;
export type GuideStage = GuideStep | 'complete' | null;
export function savedGuideStep(): GuideStep {
  try {
    const value = Number(window.localStorage.getItem(key));
    if (value === 2 || value === 3 || value === 4 || value === 5) return value;
  } catch { /* Storage is optional for the tutorial. */ }
  return 1;
}

export function saveGuideStep(step: GuideStage) {
  try {
    if (step === 'complete' || step === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(step));
  } catch { /* In-memory progress still works. */ }
}
