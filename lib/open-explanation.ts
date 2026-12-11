/**
 * Opens a saved explanation, or a PR's Explanation, from outside the workspace (Settings › Usage): src/App.tsx opens it
 * as a link to it would, in the tab already showing it or the active one.
 */
export type OpenExplanationRequest = { reviewId: string } | { url: string };

export function openExplanation(request: OpenExplanationRequest) {
  window.dispatchEvent(new CustomEvent('gnosis-open-explanation', { detail: request }));
}
