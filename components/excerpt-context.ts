import { createContext, type ReactNode } from 'react';

/**
 * What draws an ```excerpt fence's code (lib/explanation-excerpts.ts): an Explanation section's narrative provides it
 * (SlideView), with its hunks. Markdown elsewhere has none, and shows the fence as a plain code block.
 */
export const ExcerptContext = createContext<((body: string) => ReactNode) | null>(null);
