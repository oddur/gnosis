import type { WebContents } from 'electron';
import { waitFor } from './workbench-ready';

// Use the destination or action as the identity. Labels can change, and inactive
// workspace panels can keep a second copy of the same control mounted.
export const controls = {
  origin: '.review-breadcrumbs [data-breadcrumb=origin] > button',
  queue: 'button[data-sidebar-destination=all]',
  starred: 'button[data-sidebar-destination=starred]',
  stacks: 'button[data-sidebar-destination=stacks]',
  saved: 'button[data-sidebar-destination=saved]',
  overview: 'button[data-sidebar-destination=overview]',
  openPr: 'button[data-open-subject=pr]',
  openStack: 'button[data-open-subject=stack]',
  openExplanation: 'button[data-open-explanation=current]',
  conversation: '[role=tab][data-pr-tab=summary]',
  checks: '[role=tab][data-pr-tab=checks]',
  changes: '[role=tab][data-pr-tab=changes]',
  commits: '[role=tab][data-pr-tab=commits]',
  explanation: '[role=tab][data-pr-tab=explanation]',
  shorter: 'button.reader-shorter',
  setupStart: '.getting-started button[data-setup-action=start]',
  setupResume: 'button[data-setup-action=resume]',
  setupLocal: '.workspace-setup button.setup-local',
  setupNext: '.workspace-setup [data-setup-action=next]',
  setupBack: '.workspace-setup [data-setup-action=back]',
  setupPause: '.workspace-setup [data-setup-action=pause]',
  setupApply: '.workspace-setup [data-setup-action=apply]',
  setupSkipAI: '.workspace-setup [data-setup-action=skip-ai]',
  setupConnect: '.workspace-setup [data-setup-action=connect]',
} as const;

export type Control = keyof typeof controls;

/** Find and activate in one page call. Only a missing or disabled control retries.
 * Radix tabs activate on primary mousedown. Callers wait for the resulting state. */
export function clickExpression(key: Control): string {
  const selector = JSON.stringify(controls[key]);
  return `(() => {
    const matches = [...document.querySelectorAll(${selector})].filter(b => b.checkVisibility({visibilityProperty:true}));
    if (matches.length > 1) throw Error('Multiple visible controls: ' + ${selector});
    const button = matches[0];
    if (!button || button.matches(':disabled,[aria-disabled=true]') || button.closest('[inert]')) return false;
    button.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, button:0}));
    button.click();
    return true;
  })()`;
}

export function clickControl(contents: WebContents, key: Control): Promise<void> {
  const selector = JSON.stringify(controls[key]);
  return waitFor(contents, clickExpression(key), {
    label: `enabled ${key} (${controls[key]})`,
    dump: `[...document.querySelectorAll(${selector})].map(b => ({html:b.outerHTML.slice(0,400), visible:b.checkVisibility(), inert:!!b.closest('[inert]')}))`,
  });
}
