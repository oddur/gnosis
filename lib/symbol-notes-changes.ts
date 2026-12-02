import { createContext } from 'react';
import { shownSymbolNotes, type SymbolNote } from './symbol-notes';
import type { ReviewGuide } from './types';
import { sourceForPath } from './workbench';

/**
 * Symbol notes for Changes (lib/symbol-notes.ts): the PR's current explanation's note on each changed symbol, by
 * Changes' file. A file's notes are read by its PR, path and head, so an explanation of another head adds none: its
 * lines would not match.
 */
export interface SymbolNotesChanges {
  notesFor: (url: string, path: string, headSha: string) => readonly SymbolNote[] | undefined;
}

export const SymbolNotesContext = createContext<SymbolNotesChanges | undefined>(undefined);

const fileKey = (url: string, path: string) => `${url}\u0000${path}`;

/** The explanation's written notes by Changes' file; undefined when it has none to show. */
export function symbolNotesChanges(review: ReviewGuide | undefined): SymbolNotesChanges | undefined {
  const notes = shownSymbolNotes(review?.symbolNotes);
  if (!review || !notes.length) return undefined;
  const files = new Map<string, { headSha: string; notes: SymbolNote[] }>();
  for (const note of notes) {
    const { member, path } = sourceForPath(review, note.filePath);
    const headSha = member?.headSha ?? review.headSha;
    if (!headSha) continue;
    const key = fileKey(member?.url ?? review.prUrl, path);
    const file = files.get(key) ?? { headSha, notes: [] };
    file.notes.push(note);
    files.set(key, file);
  }
  return {
    notesFor: (url, path, headSha) => {
      const file = files.get(fileKey(url, path));
      return file && file.headSha === headSha ? file.notes : undefined;
    },
  };
}
