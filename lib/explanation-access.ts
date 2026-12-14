/**
 * A PR's Explanation tab without a GitHub sign-in. Explanations saved on this computer stay readable, and the reader
 * stays mounted when the sign-in drops mid-read. Generate, Regenerate and Retry read the PR from GitHub, so they ask
 * for sign-in instead. With nothing saved to read, the tab shows the sign-in screen that Changes, Commits and Checks show.
 */
export function explanationAccess<Generate extends (...args: never[]) => void>({
  signedOut,
  saved,
  onGenerate,
  onSignIn,
}: {
  signedOut: boolean;
  /** An explanation of this PR is saved, or one is running or failed: something to show without GitHub. */
  saved: boolean;
  onGenerate: Generate;
  onSignIn?: () => void;
}): { view: 'reader' | 'sign-in'; onGenerate: Generate; setup: boolean } {
  if (!signedOut) return { view: 'reader', onGenerate, setup: true };
  const signIn = ((..._args: Parameters<Generate>) => onSignIn?.()) as Generate;
  return { view: saved ? 'reader' : 'sign-in', onGenerate: signIn, setup: false };
}
