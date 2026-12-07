import { createContext } from 'react';

/** A file type icon as data URLs for each theme (lib/file-icons.ts `fileIcon`). */
export interface FileIcon {
  name: string;
  light: string;
  dark: string;
}

/**
 * Where FileTypeIcon gets a file's icon. The app leaves it empty and reads the bundled icon set; the exported reader
 * fills it from the snapshot, which carries only the icons of its own files, so the reader leaves the set out
 * (vite.reader.config.ts).
 */
export const FileIconContext = createContext<((filePath: string) => FileIcon | undefined) | null>(null);
