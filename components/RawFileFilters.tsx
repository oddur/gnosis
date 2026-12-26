import { useId } from 'react';
import { FileExtensionFilter } from './FileExtensionFilter';
import { Popover } from 'radix-ui';
import { ListFilter } from 'lucide-react';
import { Button } from './ui/button';
import { EntryActions } from './EntryActions';
import { fileOverrideKey, fileSource, type FileKinds } from '../lib/file-kinds';
import type { PrChanges, PrChangeFile } from '../lib/pr-changes';
import type { useRawFileFilters } from '../lib/use-raw-file-filters';
import { hunkTagInfo, type HunkTag } from '../lib/hunk-tags';
import type { CollapseKind } from '../lib/changes-folds';
export type RawFilters = ReturnType<typeof useRawFileFilters>;
export function RawFileFilters({
  filters,
  generated,
  tests,
  hidden,
  paths,
  tags = [],
  tagOnly,
  onTagOnly,
  collapse,
}: {
  filters: RawFilters;
  generated: number;
  tests: number;
  hidden: number;
  paths: string[];
  /** Code-class tags the files hold (lib/hunk-tags.ts), with how many files hold each: "Show only: <tag>". */
  tags?: readonly { tag: HunkTag; files: number }[];
  tagOnly?: HunkTag;
  onTagOnly?: (tag: HunkTag | undefined) => void;
  /** One-shot folds of the files shown now (lib/changes-folds.ts), with how many each would fold; each shows above 0. */
  collapse?: { viewed: number; tests: number; run: (kind: CollapseKind) => void };
}) {
  const { state, busy } = filters;
  const countId = useId();
  const tagName = useId();
  // The chosen tag stays listed while it is chosen, even when no file holds it any more.
  const tagChoices = tagOnly && !tags.some((t) => t.tag === tagOnly) ? [...tags, { tag: tagOnly, files: 0 }] : tags;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Filter files"
          title="Filter files"
          aria-describedby={hidden ? countId : undefined}
        >
          <ListFilter size={15} /> <span className="toolbar-label">Files</span>
          {hidden > 0 && (
            <span id={countId} className="file-filter-count">
              {hidden} hidden
            </span>
          )}
          {tagOnly && <span className="file-filter-count" data-tag-only={tagOnly}>{hunkTagInfo(tagOnly).label} only</span>}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="raw-file-filter-popover"
          aria-label="File filters"
          data-combobox-container="inside"
        >
          <strong>Hide files</strong>
          <label>
            <input
              type="checkbox"
              checked={state.hideGenerated}
              disabled={busy}
              onChange={(e) =>
                void filters.update({ filters: { hideGenerated: e.target.checked, hideTests: state.hideTests } })
              }
            />{' '}
            Generated files <span>{generated}</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={state.hideTests}
              disabled={busy}
              onChange={(e) =>
                void filters.update({ filters: { hideGenerated: state.hideGenerated, hideTests: e.target.checked } })
              }
            />{' '}
            Test files <span>{tests}</span>
          </label>
          <FileExtensionFilter
            paths={paths}
            value={state.hiddenExtensions}
            disabled={busy}
            onChange={(extensions) =>
              void filters.update({
                filters: {
                  hideGenerated: state.hideGenerated,
                  hideTests: state.hideTests,
                  hiddenExtensions: extensions,
                },
              })
            }
          />
          {onTagOnly && tagChoices.length > 0 && (
            <fieldset className="raw-file-filter-tags" data-tag-filter="">
              <legend>
                <strong>Show only</strong>
              </legend>
              <label>
                <input type="radio" name={tagName} checked={!tagOnly} onChange={() => onTagOnly(undefined)} /> All hunks
              </label>
              {tagChoices.map(({ tag, files }) => (
                <label key={tag} title={hunkTagInfo(tag).meaning}>
                  <input type="radio" name={tagName} value={tag} checked={tagOnly === tag} onChange={() => onTagOnly(tag)} />{' '}
                  {hunkTagInfo(tag).label} <span>{files}</span>
                </label>
              ))}
            </fieldset>
          )}
          <p>Applies to Changes and Commits. Hidden files still count toward review progress.</p>
          {(state.hideGenerated || state.hideTests || state.hiddenExtensions.length > 0 || !!tagOnly) && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                onTagOnly?.(undefined);
                if (state.hideGenerated || state.hideTests || state.hiddenExtensions.length > 0)
                  void filters.update({ filters: { hideGenerated: false, hideTests: false, hiddenExtensions: [] } });
              }}
            >
              Show hidden files
            </Button>
          )}
          {/* After the filters and Show only: these fold files once, they hide nothing. */}
          {collapse && (collapse.viewed > 0 || collapse.tests > 0) && (
            <div className="raw-file-filter-collapse" data-collapse-files="">
              <strong>Collapse now</strong>
              <div>
                {collapse.viewed > 0 && (
                  <Button variant="outline" size="sm" onClick={() => collapse.run('viewed')}>
                    Collapse viewed files <span>{collapse.viewed}</span>
                  </Button>
                )}
                {collapse.tests > 0 && (
                  <Button variant="outline" size="sm" onClick={() => collapse.run('tests')}>
                    Collapse test files <span>{collapse.tests}</span>
                  </Button>
                )}
              </div>
              <p>Folds the files shown now, once. Show file opens a folded file again.</p>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
/**
 * A file's kinds and the menu that changes them. `part` renders one half: the tags (Generated, Test), which the file
 * header shows beside the path, or the menu, which ends its actions. Both by default.
 */
export function FileKindControl({
  snapshot,
  file,
  kinds,
  filters,
  part,
  aside,
}: {
  snapshot: PrChanges;
  file: PrChangeFile;
  kinds: FileKinds;
  filters: RawFilters;
  part?: 'tags' | 'menu';
  /** Lockfiles and generated files (lib/noise-safety.ts `setAsideOf`): set aside, or kept open and why. */
  aside?: { reason?: string; keptOpen?: string[] };
}) {
  const repo = snapshot.metadata.baseRepo ?? fileSource(snapshot, file).repo;
  const override = filters.state.overrides[fileOverrideKey(repo, file.path)] ?? {};
  const tags = part !== 'menu' && (
    <>
      {aside?.reason && (
        <span className="file-kind-tag" title={`Set aside by Lockfiles and generated files: ${aside.reason}`} data-set-aside="">
          Set aside
        </span>
      )}
      {!!aside?.keptOpen?.length && (
        <span className="file-kind-tag" title={`Kept open: ${aside.keptOpen.join('. ')}`} data-kept-open="">
          Kept open
        </span>
      )}
      {kinds.generated.value && (
        <span className="file-kind-tag" title={kinds.generated.reason}>
          Generated
        </span>
      )}
      {kinds.test.value && (
        <span className="file-kind-tag" title={kinds.test.reason}>
          Test
        </span>
      )}
    </>
  );
  if (part === 'tags')
    return kinds.generated.value || kinds.test.value || aside?.reason || aside?.keptOpen?.length ? <span className="file-kind-tags">{tags}</span> : null;
  return (
    <div className="file-kind-control">
      {tags}
      <EntryActions
        label={`File classification for ${file.path}`}
        description={
          <div className="file-kind-reasons">
            <p>
              <strong>Generated: {kinds.generated.value ? 'yes' : 'no'}</strong>
              <span>{kinds.generated.reason}</span>
            </p>
            <p>
              <strong>Test: {kinds.test.value ? 'yes' : 'no'}</strong>
              <span>{kinds.test.reason}</span>
            </p>
          </div>
        }
        groups={[
          (['generated', 'test'] as const).map((kind) => ({
            label: `Treat as ${kinds[kind].value ? 'not ' : ''}${kind === 'test' ? 'a test file' : 'generated'}`,
            disabled: filters.busy,
            run: () => filters.update({ repo, path: file.path, override: { ...override, [kind]: !kinds[kind].value } }),
          })),
          [
            {
              label: 'Use automatic classification',
              disabled: filters.busy || !Object.keys(override).length,
              run: () => filters.update({ repo, path: file.path, override: {} }),
            },
          ],
        ]}
      />
    </div>
  );
}
