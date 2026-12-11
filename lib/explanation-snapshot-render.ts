import { getResolvedOrResolveTheme, processFile } from '@pierre/diffs';
import { preloadDiffHTML } from '@pierre/diffs/ssr';
import { DIFF_HIGHLIGHTER } from './diff-highlighter';
import { renderDiagramMermaid } from './mermaid';
import { renderD2 } from './d2';
import { DIAGRAM_TOKENS } from './diagram-theme';
import { fileIcon } from './file-icons';
import { codePalette } from './code-palette';
import { DEFAULT_DIFF_APPEARANCE, type DiffAppearance } from './review-diff';
import { reviewDiffRenderOptions, reviewDiffTheme } from '../components/ReviewDiff';
import { CHANGES_CSS } from '../components/ChangesDiff';
import type { GapHunk } from './diff-gaps';
import { noiseImports, type SnapshotDefinitionsInput, type SnapshotDiffInput, type SnapshotRenderers } from './explanation-snapshot-build';
import { inspectionFiles } from './inspection-cache';
import { readDefinitions, readNoise } from './syntax-scope-client';
import { peekFileMoves } from './moved-symbols-store';
import { pathEnabled } from './code-intelligence';
import { currentCodeIntelligence } from './use-syntax-contents';
import { syntaxLanguage, type SyntaxDefinition } from './syntax-scope';
import { fileRevisionKey, type PrFileSide } from './pr-changes';
import { exportSchemaReport } from './schema-report-cache';
import { exportDependencyDiagrams } from './dependency-graph-cache';
import { exportFences } from './fences-cache';
import { publishDiffOutline } from './diff-outlines';
import { isWorktreeUrl } from './local-url';

/**
 * The app's drawing and highlighting for a snapshot (lib/explanation-snapshot-build.ts): diagrams through the same
 * Mermaid and D2 renderers as the Explanation tab, in both themes, and each shown hunk through Pierre's own renderer
 * with the options and CSS ReviewDiff and ChangesDiff use (`reviewDiffRenderOptions`, `CHANGES_CSS`), so an export
 * keeps Changes/Explanation diff parity. The diffs' syntax theme is the explanation's dark code theme, as in the tab,
 * whatever the page's theme.
 */
export function appSnapshotRenderers(appearance: DiffAppearance = DEFAULT_DIFF_APPEARANCE): SnapshotRenderers {
  return {
    // The token table, not the page's computed tokens: the page shows one theme, and both are drawn.
    mermaid: (source, dark, kind) => renderDiagramMermaid(source, dark, kind, DIAGRAM_TOKENS[dark ? 'dark' : 'light']),
    d2: renderD2,
    theme: reviewDiffTheme,
    icon: (path) => {
      const { name, dark } = fileIcon(path);
      return { name, dark };
    },
    palette: async (theme) => codePalette((await getResolvedOrResolveTheme(theme, DIFF_HIGHLIGHTER))),
    diff: (file) => Promise.all(file.hunks.map((hunk, i) => renderHunk(file, hunk, appearance, file.annotations?.[i]))),
    // Each shown hunk of an excerpt, as the section's hunks are, with the excerpt's own appearance.
    definitions: fileDefinitions,
    excerpt: (excerpt) => Promise.all(excerpt.hunks.map((hunk) => renderHunk(excerpt, hunk, excerptAppearance(appearance)))),
    // The schema card's reports, as the tab read them, else read without a model call.
    schema: exportSchemaReport,
    // The dependency graph, as the tab read it, else read now: built from the code, no model call.
    dependencies: (review) => exportDependencyDiagrams(review),
    // Fences' cards, as the tab read them, else read now: history and PRs only, no model call.
    fences: (review) => exportFences(review),
    // The outline's gate, moves and quiet changes, as the tab's diff has them.
    structure: (path) => pathEnabled(currentCodeIntelligence(), path),
    moves: (file) => peekFileMoves(fileRevisionKey(file.url, file.path, file.baseSha, file.headSha))?.marks,
    noise: (file) => {
      const language = syntaxLanguage(file.path);
      if (!language) return Promise.resolve(undefined);
      return readNoise({
        fileKey: fileRevisionKey(file.url, file.path, file.baseSha, file.headSha),
        url: file.url,
        language,
        text: file.afterText,
        hunks: file.hunks,
        priority: 'prefetch',
        // A topic's few hunks, as the tab's diff asks (components/useDiffFileModel.tsx): its patch and old text, so
        // imports compare as such and the tab's comparison is reused.
        whole: false,
        imports: noiseImports(file),
      });
    },
  };
}

/**
 * How the tab's excerpt shows its lines (components/ExplanationExcerpt.tsx): the reader's appearance, wrapped for the
 * narrow prose column, with none of the quiet-change toggles, so every line the text names shows.
 */
export function excerptAppearance(appearance: DiffAppearance): DiffAppearance {
  return { ...appearance, wrap: true, hideWhitespace: false, hideFormatting: false, hideComments: false, hideImports: false };
}

/**
 * A file's tree-sitter definitions, as a section's diff gets them (components/ReviewDiff.tsx, lib/use-syntax-contents.ts):
 * its two sides read at the revision the section shows, through the cache Changes reads them into, and parsed in the
 * syntax worker under the same keys, so a file the tab already parsed costs nothing. The old side only when a hunk
 * needs it.
 *
 * The reader is waiting on the export, so the read is not a background one and the parse waits as a file near the view
 * does (lib/syntax-parse-queue.ts), never behind the PR's prefetched files: at the prefetch tier, a large PR's files
 * used to run out the export's budget in the queue, and their hunks were left with the patch's breadcrumbs.
 * What the file defines is published as the tab's diff publishes it once parsed (lib/diff-outlines.ts), so its names
 * link in the export as they do in the tab, whichever files the reader opened before.
 */
async function fileDefinitions(file: SnapshotDefinitionsInput) {
  const contents = await inspectionFiles.read(
    { url: file.url, path: file.path, baseSha: file.baseSha, headSha: file.headSha, ...(file.blobSha ? { expectedBlobSha: file.blobSha } : {}) },
    false
  );
  const key = fileRevisionKey(file.url, file.path, file.baseSha, file.headSha);
  const parse = (side: PrFileSide, path: string, which: 'after' | 'before'): Promise<SyntaxDefinition[] | undefined> => {
    const language = syntaxLanguage(path);
    if (!language || side.kind !== 'text') return Promise.resolve(undefined);
    return readDefinitions({ key: `${key}:${which}`, url: file.url, language, text: side.content, priority: 'near' });
  };
  const [after, before] = await Promise.all([
    parse(contents.after, file.path, 'after'),
    file.before ? parse(contents.before, file.previousPath ?? file.path, 'before') : Promise.resolve(undefined),
  ]);
  // The new side's text too: where it is the code the hunks show, the hunks' gaps end where it does, as the tab's do.
  const afterText = contents.after.kind === 'text' ? contents.after.content : undefined;
  // The old text too, for the quiet changes' imports comparison (it is read with the new side either way).
  const beforeText = contents.before.kind === 'text' ? contents.before.content : undefined;
  // The tab's rule (components/useDiffFileModel.tsx): a worktree's file only with its content hash, and keyed by it.
  const worktree = isWorktreeUrl(file.url);
  if (!worktree || file.blobSha)
    publishDiffOutline(
      file.url,
      file.path,
      file.headSha,
      {
        ...(after && afterText !== undefined ? { after, afterText } : {}),
        ...(before && beforeText !== undefined ? { before, beforeText } : {}),
      },
      worktree ? file.blobSha : undefined
    );
  return {
    ...(after ? { after } : {}),
    ...(before ? { before } : {}),
    ...(afterText !== undefined ? { afterText } : {}),
    ...(beforeText !== undefined ? { beforeText } : {}),
  };
}

/** One shown hunk as a patch of its own, so the reader can put a gap bar between hunks. */
export function hunkPatch(file: Pick<SnapshotDiffInput, 'path' | 'status'>, hunk: GapHunk): string {
  const olds = hunk.rows.filter((row) => row.type !== '+').length;
  const news = hunk.rows.filter((row) => row.type !== '-').length;
  const added = file.status === 'added';
  const deleted = file.status === 'deleted';
  const header = `@@ -${olds ? hunk.oldStart : Math.max(0, hunk.oldStart - 1)},${olds} +${news ? hunk.newStart : Math.max(0, hunk.newStart - 1)},${news} @@`;
  return [
    `diff --git a/${file.path} b/${file.path}`,
    ...(added ? ['new file mode 100644'] : deleted ? ['deleted file mode 100644'] : []),
    `--- ${added ? '/dev/null' : `a/${file.path}`}`,
    `+++ ${deleted ? '/dev/null' : `b/${file.path}`}`,
    header,
    ...hunk.rows.map((row) => row.type + row.text),
    '',
  ].join('\n');
}

/**
 * One hunk through Pierre's renderer, as the tab's diff draws it. Rows an inline explanation goes under are annotated,
 * as ChangesDiff annotates them, so the note sits in the diff's own annotation row.
 */
function renderHunk(
  file: SnapshotDiffInput,
  hunk: GapHunk,
  appearance: DiffAppearance,
  annotations?: readonly { side: 'after' | 'before'; line: number }[]
): Promise<string> {
  const fileDiff = processFile(hunkPatch(file, hunk), { throwOnError: true });
  if (!fileDiff) return Promise.resolve('');
  return preloadDiffHTML({
    fileDiff,
    options: {
      ...reviewDiffRenderOptions({ theme: file.theme, diffStyle: 'unified', appearance }),
      unsafeCSS: CHANGES_CSS,
    },
    ...(annotations?.length
      ? { annotations: annotations.map((at) => ({ side: at.side === 'after' ? ('additions' as const) : ('deletions' as const), lineNumber: at.line, metadata: undefined })) }
      : {}),
  });
}
