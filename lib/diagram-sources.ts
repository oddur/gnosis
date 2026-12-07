import { createContext } from 'react';
import type { D2Render } from './d2';
import type { MermaidKind } from './mermaid-diagram';

/**
 * Where the explanation's diagram components get their drawings. The app leaves it empty: Mermaid and D2 render in the
 * renderer (lib/mermaid.ts, lib/d2.ts). The exported reader (src/explanation-reader.tsx) fills it from the snapshot's
 * pre-rendered SVGs, so the same components draw with no renderer and no network (lib/explanation-snapshot.ts).
 */
export interface DiagramSources {
  /** A Mermaid diagram's SVG for a theme. */
  mermaid?: (source: string, dark: boolean, kind: MermaidKind) => Promise<string>;
  /** A D2 diagram's frames for a theme. */
  d2?: (source: string, dark: boolean) => Promise<D2Render>;
}

export const DiagramSourceContext = createContext<DiagramSources>({});
