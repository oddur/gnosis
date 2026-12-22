import type { ChangedFile, DiffHunk } from './types';

type PreviewFile = (Pick<ChangedFile, 'filename'> | { path: string }) & { patch?: string };

/** A sample of the PR, never a comparison with an earlier review. Keep complete lines and accurate
 * hunk ranges even when only the start fits. Skip binary files and huge generated lines. */
export function triagePreview(files: readonly PreviewFile[]): DiffHunk | undefined {
  for (const file of files) {
    if (!file.patch) continue;
    const prefix = file.patch.slice(0, 4096);
    const [header, ...lines] = prefix.split(/\r?\n/, 12);
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);
    if (!start) continue;
    if (prefix.length < file.patch.length) lines.pop();
    const sample: string[] = [];
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (sample.length === 10 || line.length > 300 || !/^[ +-]/.test(line)) break;
      sample.push(line);
      if (line.startsWith('+')) added++;
      if (line.startsWith('-')) removed++;
    }
    if (!added && !removed) continue;
    const hunkHeader = `@@ -${start[1]},${sample.length - added} +${start[2]},${sample.length - removed} @@`;
    return { filePath: 'path' in file ? file.path : file.filename, hunkHeader, content: sample.join('\n'), language: '', renderedHtml: '' };
  }
}

export interface TriageFile {
  path: string;
  excerpt?: DiffHunk;
}

/** Preserve file order and include files without patches. Never keep the full patch in Triage. */
export function triageFiles(files: readonly PreviewFile[]): TriageFile[] {
  return files.map((file) => ({
    path: 'path' in file ? file.path : file.filename,
    excerpt: triagePreview([file]),
  }));
}

/** Cached Changes can fill gaps, but only for paths in this revision's file list. */
export function withCachedExcerpts(files: readonly TriageFile[], cached: readonly PreviewFile[]): readonly TriageFile[] {
  if (!cached.length || files.every((file) => file.excerpt)) return files;
  const byPath = new Map(cached.map((file) => ['path' in file ? file.path : file.filename, file]));
  return files.map((file) => {
    const held = byPath.get(file.path);
    return file.excerpt || !held ? file : { ...file, excerpt: triagePreview([held]) };
  });
}
