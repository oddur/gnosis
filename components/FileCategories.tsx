import { useId, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DiffStats } from './DiffStats';
import { FileTypeIcon } from './FileTypeIcon';
import { categorizeFiles } from '../lib/file-categories';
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
  const snapshot = usePrChangeFiles(member, true);
  const kindOf = useHeldFileKinds(snapshot);
  const summary = useMemo(() => (snapshot ? categorizeFiles(snapshot.files, kindOf) : undefined), [snapshot, kindOf]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const id = useId();
  const count = summary?.files ?? member.changedFileCount;
  return (
    <section className="file-categories" aria-labelledby={`${id}-title`} data-file-categories>
      <h2 id={`${id}-title`}>
        {count === undefined ? 'Files changed' : `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'} changed`}
      </h2>
      {!summary ? (
        <p>Loading the file list…</p>
      ) : (
        <ul className="file-categories-list">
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
                  <span className="file-category-name">{group.label}</span>
                  {group.key === 'generated' && (
                    <span className="file-category-skip" title="Generated files and lockfiles do not need reading">
                      Skip reading
                    </span>
                  )}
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
      {snapshot?.filesTruncated && <p>GitHub listed only part of this PR’s files.</p>}
    </section>
  );
}
