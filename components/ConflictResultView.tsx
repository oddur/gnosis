import { useLayoutEffect, useMemo, type ReactNode } from 'react';
import { File } from '@pierre/diffs/react';
import { GitMerge } from 'lucide-react';
import { conflictPreviews } from '../lib/conflict-diff';
import { editOpen, type BlockPicks, type ConflictLabels, type ConflictModel } from '../lib/conflict-blocks';
import type { ConflictProposal } from '../lib/conflict-resolution';
import { blockVerdict, type Verdict } from '../lib/conflict-verify';
import { applyCodePalette } from '../lib/diff-code-palette';
import { diffThemeName } from '../lib/diff-worker-pool';
import { markWritten, WRITTEN_CSS } from '../lib/diff-here';
import type { Preferences } from '../lib/types';
import { ConflictBranches, proposalOffer } from './ConflictCard';
import { DiffFileHeader } from './DiffFileHeader';

type Preview = ReturnType<typeof conflictPreviews>[number];

/** Excerpts have no file-relative numbering. Keep the resolver's line marks alongside the preview highlight. */
function ResultCode({
  name,
  preview,
  written,
  theme,
}: {
  name: string;
  preview: Preview;
  written?: readonly number[];
  theme: ReturnType<typeof diffThemeName>;
}) {
  const { contents, range } = preview;
  const file = useMemo(() => ({ name, contents }), [name, contents]);
  const options = useMemo(() => {
    const marks = new Set(range && written?.map((offset) => range.start + offset));
    return {
      theme,
      themeType: 'dark' as const,
      overflow: 'wrap' as const,
      disableFileHeader: true,
      disableLineNumbers: true,
      unsafeCSS:
        WRITTEN_CSS +
        `
        [data-line][data-selected-line] { background-color: var(--diffs-bg-addition, #20332a); }
      `,
      onPostRender: (node: HTMLElement) => markWritten(node, marks),
    };
  }, [theme, range, written]);
  return (
    <>
      {!range && <p className="conflict-side-empty">No lines in this version of the conflict.</p>}
      {contents && <File className="conflict-snippet" file={file} options={options} selectedLines={range} />}
    </>
  );
}

/** Each decision stays beside its own result, even when a file contains several conflicts. */
export function ConflictResultView({
  name,
  model,
  proposals,
  labels,
  preferences,
  actions,
  card,
  editing,
  verdict,
  picks,
  written,
}: {
  name: string;
  model: ConflictModel;
  proposals?: readonly (ConflictProposal | null)[];
  labels: ConflictLabels;
  preferences?: Preferences | null;
  actions: ReactNode;
  card: (index: number) => ReactNode;
  editing?: number;
  verdict?: Verdict;
  picks?: BlockPicks;
  written: ReadonlyMap<number, readonly number[]>;
}) {
  const theme = diffThemeName(preferences?.codeTheme);
  useLayoutEffect(() => applyCodePalette(theme), [theme]);
  const previews = useMemo(() => conflictPreviews(model, proposals), [model, proposals]);
  return (
    <section
      className="commit-stream-file conflict-diff-file conflict-results"
      aria-label={name}
      data-code-theme={theme}
    >
      <DiffFileHeader
        path={name}
        status="modified"
        actions={actions}
        stats={`${previews.length} ${previews.length === 1 ? 'conflict' : 'conflicts'}`}
      />
      {previews.map((preview) => {
        const { block, index } = preview;
        const choice = model.choices[index];
        const proposal = proposals?.[index];
        const editingHere = editing === index;
        const check =
          choice === 'proposal' &&
          picks?.[index] !== 'proposal' &&
          (proposal?.source === 'model' || !blockVerdict(verdict, index)?.merged);
        const deciding = !choice || check || (choice === 'edit' && editOpen(model.edits?.[index]));
        const heading =
          preview.preview === 'pr'
            ? 'PR preview'
            : preview.preview === 'proposal' || check
              ? 'Proposed result'
              : deciding
                ? 'Unresolved edit'
                : 'Result';
        return (
          <section
            className="conflict-result-pair"
            key={index}
            aria-label={`Conflict ${index + 1} of ${previews.length}`}
          >
            <div className="conflict-preview">
              {editingHere ? (
                card(index)
              ) : (
                <>
                  <header>
                    <GitMerge size={14} aria-hidden="true" />
                    <strong>{heading}</strong>
                    {preview.preview === 'proposal' && proposal && <span>{proposalOffer(proposal)}</span>}
                    {preview.preview === 'pr' && <span>Choose a resolution</span>}
                    <span className="conflict-preview-position">
                      {index + 1} / {previews.length}
                    </span>
                  </header>
                  <ResultCode name={name} theme={theme} preview={preview} written={written.get(index)} />
                </>
              )}
            </div>
            <div className="conflict-inspector">
              {(editingHere || !deciding) && <ConflictBranches name={name} labels={labels} block={block} />}
              {!editingHere && card(index)}
            </div>
          </section>
        );
      })}
    </section>
  );
}
