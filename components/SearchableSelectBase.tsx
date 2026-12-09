import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Combobox,
  findComboboxContainer,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from './ui/combobox';

/**
 * The searchable selector itself (components/SearchableSelect.tsx dresses its options with icons): a compact trigger
 * that opens a list with local search. Typing never changes the committed value. The exported reader's section picker
 * uses it as it is (components/ExplanationSnapshotView.tsx), without the app's icon sets.
 */
export function SearchableSelectBase({
  options,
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
  optionLabel = (_value, text) => text,
}: {
  options: readonly { value: string; label: string }[];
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
  /** What the trigger shows instead of the option's label. */
  triggerLabel?: ReactNode;
  current?: boolean;
  placeholder?: string;
  /** An option as the trigger and the list show it. */
  optionLabel?: (value: string, label: string | undefined) => ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  // Saved views may refer to a value absent from the currently cached queue.
  const choices = useMemo(
    () => (options.some((o) => o.value === value) || !value ? options : [{ value, label: value }, ...options]),
    [options, value]
  );
  const labels = useMemo(() => new Map(choices.map((o) => [o.value, o.label])), [choices]);
  const items = useMemo(() => choices.map((o) => o.value), [choices]);
  return (
    <Combobox
      items={items}
      value={value || null}
      itemToStringLabel={(item) => labels.get(item) ?? item}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
      open={open}
      onOpenChange={(next) => {
        if (next) setContainer(findComboboxContainer(trigger.current));
        setOpen(next);
        setQuery('');
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      autoHighlight
      disabled={disabled}
    >
      <ComboboxTrigger
        ref={trigger}
        id={id}
        value={value}
        aria-label={label}
        aria-describedby={describedBy}
        aria-current={current ? 'page' : undefined}
        className={className}
        title={labels.get(value) ?? placeholder}
        onKeyDown={(event) => {
          if (
            open ||
            event.nativeEvent.isComposing ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.key.length !== 1 ||
            event.key === ' '
          )
            return;
          // Base UI's closed-trigger typeahead commits immediately. Search first,
          // leaving the current selection intact until the user chooses an item.
          event.preventBaseUIHandler();
          event.preventDefault();
          event.stopPropagation();
          setContainer(findComboboxContainer(trigger.current));
          setQuery(event.key);
          setOpen(true);
        }}
      >
        {triggerLabel ?? optionLabel(value, labels.get(value)) ?? placeholder}
      </ComboboxTrigger>
      <ComboboxContent container={container} collisionBoundary={popupBoundary === 'viewport' ? [] : popupBoundary === 'container' ? undefined : popupBoundary} className={popupClassName}>
        <ComboboxInput aria-label={`Search ${label.toLowerCase()}`} placeholder="Type to search…" />
        <ComboboxEmpty>No matches. Try another search.</ComboboxEmpty>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item} data-value={item}>
              {optionLabel(item, labels.get(item)) ?? item}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
