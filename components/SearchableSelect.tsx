import { WorkspaceIcon } from './WorkspaceIcon';
import type { WorkspaceTab } from '../lib/navigation-history';
import { FileTypeIcon } from './FileTypeIcon';
import { SubjectIcon } from './SubjectIcon';
import type { PrStateSource } from '../lib/pr-state';
import { RepositoryMark } from './RepositoryAppearance';
import { useRepositorySettings } from '../lib/use-repository-settings';
import { repositoryKey, validRepository } from '../lib/repository-settings';
import type { ReactNode } from 'react';
import { SearchableSelectBase } from './SearchableSelectBase';

export interface SelectionOption {
  value: string;
  label: string;
  kind?: 'stack' | 'pr' | 'repository' | 'commit';
  /** The PR a `pr` option names, for its state icon. */
  pr?: PrStateSource | null;
  filePath?: string;
  workspaceTab?: WorkspaceTab;
}

/** A compact selector with local search. Typing never changes the committed value. */
export function SearchableSelect({
  options,
  repositoryOptions = false,
  value,
  onValueChange,
  label,
  id,
  className,
  popupClassName,
  popupBoundary = 'container',
  disabled,
  describedBy,
  triggerLabel,
  current,
  placeholder = 'Choose an option',
}: {
  repositoryOptions?: boolean;
  options: SelectionOption[];
  value: string;
  onValueChange: (value: string) => void;
  label: string;
  id?: string;
  className?: string;
  popupClassName?: string;
  /** Small parent popovers can retain focus ownership while positioning against the window or a dialog. */
  popupBoundary?: 'container' | 'viewport' | Element;
  disabled?: boolean;
  describedBy?: string;
  triggerLabel?: string;
  current?: boolean;
  placeholder?: string;
}) {
  const { settings } = useRepositorySettings();
  const identities = new Map(options.map(option => [option.value, option]));
  const identityLabel = (value: string, label: ReactNode) => {
    const option = identities.get(value);
    const icon = option?.workspaceTab ? <WorkspaceIcon tab={option.workspaceTab} /> : option?.filePath ? <FileTypeIcon filePath={option.filePath} /> : option?.kind ? <SubjectIcon kind={option.kind} pr={option.pr} /> : null;
    return icon && label ? <span className="subject-name">{icon}<span>{label}</span></span> : label;
  };
  const optionLabel = (value: string, label: string | undefined) => repositoryOptions && validRepository(value) ? <RepositoryMark repo={label ?? value} settings={settings[repositoryKey(value)]} /> : identityLabel(value, label);
  return (
    <SearchableSelectBase
      options={options}
      value={value}
      onValueChange={onValueChange}
      label={label}
      id={id}
      className={className}
      popupClassName={popupClassName}
      popupBoundary={popupBoundary}
      disabled={disabled}
      describedBy={describedBy}
      triggerLabel={triggerLabel !== undefined ? identityLabel(value, triggerLabel) : undefined}
      current={current}
      placeholder={placeholder}
      optionLabel={optionLabel}
    />
  );
}
