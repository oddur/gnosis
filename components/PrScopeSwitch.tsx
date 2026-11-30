import { Button } from './ui/button';
import type { PrScope } from '../lib/local-pr-link';

const SCOPES: { value: PrScope; label: string; title: string }[] = [
  { value: 'pr', label: 'PR', title: 'The PR as GitHub has it. Comments and reviews go here' },
  {
    value: 'branch',
    label: 'Local branch',
    title: 'Everything on the local branch since the PR’s base, uncommitted work included',
  },
  { value: 'uncommitted', label: 'Uncommitted', title: 'Changes in the worktree since its last commit' },
];

/**
 * The scope of a PR whose branch is checked out in a linked clone (docs/local-work.md, phase 3): the PR on GitHub, or
 * the worktree's branch or uncommitted work.
 */
export function PrScopeSwitch({ scope, onChange }: { scope: PrScope; onChange: (scope: PrScope) => void }) {
  return (
    <div className="stack-changes-switch pr-scope-switch" role="group" aria-label="Compare">
      {SCOPES.map((option) => (
        <Button
          key={option.value}
          size="sm"
          variant={scope === option.value ? 'secondary' : 'ghost'}
          aria-pressed={scope === option.value}
          data-pr-scope={option.value}
          title={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}
