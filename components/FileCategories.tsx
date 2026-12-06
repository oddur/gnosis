import { useId, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DiffStats } from './DiffStats';
import { FileTypeIcon } from './FileTypeIcon';
import { categorizeFiles, categoryLine } from '../lib/file-categories';
import { publicApiFiles, publicApiTitle } from '../lib/public-api';
import { useHeldFileKinds } from '../lib/use-raw-file-filters';
import { usePrChangeFiles } from '../lib/use-pr-change-files';
import type { PrChangeFile } from '../lib/pr-changes';
import type { ReviewMember } from '../lib/workbench';

/**
 * "N files changed" in the Summary sidebar, by kind of work (lib/file-categories.ts): one row per category with its
 * file count and lines, which opens to its files; a file opens in Changes. Generated files and lockfiles are marked as
 * not needing a read. The list is the one the PR's other tabs already read; nothing here reads GitHub.
 */
export function FileCategories({ member, onOpenFile }: { member: ReviewMember; onOpenFile: (path: string) => void }) {
  const { snapshot, error, retry } = usePrChangeFiles(member, true);
  const kindOf = useHeldFileKinds(snapshot);
  const summary = useMemo(() => (snapshot ? categorizeFiles(snapshot.files, kindOf) : undefined), [snapshot, kindOf]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // Files whose diff shows a public API change (#397): counted from patches, which Summary already has.
  const apiFiles = useMemo(() => (snapshot ? publicApiFiles(snapshot.files) : []), [snapshot]);
  const [apiOpen, setApiOpen] = useState(false);
  // In the narrow strip above the timeline the list folds to one line, so the description stays near the top.
  const [stripOpen, setStripOpen] = useState(false);
  const id = useId();
  // A capped list counts fewer files than the PR has: the heading keeps GitHub's count.
  const count = summary ? (snapshot?.filesTruncated ? Math.max(summary.files, member.changedFileCount ?? 0) : summary.files) : member.changedFileCount;
  const heading = count === undefined ? 'Files changed' : `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'} changed`;
  const mix = summary ? categoryLine(summary) : '';
  return (
    <section className="file-categories" aria-labelledby={`${id}-title`} data-file-categories data-open={stripOpen || undefined}>
      {/* Folded, the line stays short so it shares a row of the strip; the mix is its tooltip. */}
      <button type="button" className="sidebar-strip-toggle" aria-expanded={stripOpen} title={mix || undefined} onClick={() => setStripOpen(!stripOpen)}>
        <ChevronRight size={14} aria-hidden="true" className="file-category-chevron" />
        <span>{heading}</span>
      </button>
      <h2 id={`${id}-title`}>{heading}</h2>
      {!summary ? (
        error ? (
          <p className="file-categories-error" role="alert">
            Could not read the file list: {error}{' '}
            <button type="button" className="file-categories-retry" onClick={retry}>
              Retry
            </button>
          </p>
        ) : (
          <p>Loading the file list…</p>
        )
      ) : (
        <ul className="file-categories-list" data-strip-body>
          {summary.groups.map((group) => {
            const expanded = open.has(group.key);
            const list = `${id}-${group.key}`;
            return (
              <li key={group.key} className="file-category" data-category={group.key}>
                <button
                  type="button"
                  className="file-category-toggle"
                  aria-expanded={expanded}
                  aria-controls={list}
                  onClick={() => setOpen((value) => { const next = new Set(value); if (expanded) next.delete(group.key); else next.add(group.key); return next; })}
                >
                  <ChevronRight size={14} aria-hidden="true" className="file-category-chevron" />
                  <span className="file-category-label">
                    <span className="file-category-name">{group.label}</span>
                    {group.key === 'generated' && (
                      <span className="file-category-skip" title="Generated files and lockfiles do not need reading">
                        Skip reading
                      </span>
                    )}
                  </span>
                  <span className="file-category-count">{group.files.length}</span>
                  <DiffStats additions={group.additions} deletions={group.deletions} />
                </button>
                {expanded && (
                  <ul id={list} className="file-category-files" aria-label={`${group.label} files`}>
                    {group.files.map((file: PrChangeFile) => (
                      <li key={file.path}>
                        <button type="button" className="file-category-file" title={`Open ${file.path} in Changes`} onClick={() => onOpenFile(file.path)}>
                          <FileTypeIcon filePath={file.path} />
                          <span className="file-category-path">{file.path}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {summary && apiFiles.length > 0 && (
        <ul className="file-categories-list file-categories-api" data-strip-body aria-label="Public API">
          {/* Not a `.file-category`: it counts files across the categories, which already partition them. */}
          <li data-public-api-row="">
            <button
              type="button"
              className="file-category-toggle"
              aria-expanded={apiOpen}
              aria-controls={`${id}-public-api`}
              onClick={() => setApiOpen(!apiOpen)}
            >
              <ChevronRight size={14} aria-hidden="true" className="file-category-chevron" />
              <span className="file-category-label">
                <span className="file-category-name">Public API changed</span>
                <span className="file-category-skip" title="Read from each file’s diff. Changes compares both versions of a file when it opens.">
                  Diff only
                </span>
              </span>
              <span className="file-category-count">{apiFiles.length}</span>
            </button>
            {apiOpen && (
              <ul id={`${id}-public-api`} className="file-category-files" aria-label="Files that change public API">
                {apiFiles.map(({ file, api }) => (
                  <li key={file.path}>
                    <button
                      type="button"
                      className="file-category-file"
                      title={`${publicApiTitle(api)}\nOpen ${file.path} in Changes`}
                      onClick={() => onOpenFile(file.path)}
                    >
                      <FileTypeIcon filePath={file.path} />
                      <span className="file-category-path">{file.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        </ul>
      )}
      {snapshot?.filesTruncated && <p>GitHub listed only part of this PR’s files.</p>}
    </section>
  );
}
