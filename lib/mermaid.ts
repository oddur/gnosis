import { mermaidConfig, prepareMermaid, readDiagramTokens, withLayoutFallback, type DiagramTokens } from './diagram-theme';
import { legacyMermaidKind } from './explanation-diagrams';
import { mermaidHazards, type MermaidKind } from './mermaid-diagram';

// Mermaid owns global configuration; serialize theme setup with rendering so
// diagrams rendered together cannot inherit another diagram's theme.
let pending: Promise<void> = Promise.resolve();
let nextId = 0;

/** Loads the Mermaid engine ahead of a diagram, for example when a saved review with diagrams is likely next. */
export const preloadMermaid = () => import('mermaid').then(() => undefined);

function serialized(render: (mermaid: typeof import('mermaid').default) => Promise<string>): Promise<string> {
  const rendered = pending.then(async () => {
    const { default: mermaid } = await import('mermaid');
    return render(mermaid);
  });
  pending = rendered.then(
    () => undefined,
    () => undefined
  );
  return rendered;
}

/** Mermaid in PR descriptions, comments and chat: the author's chart, in Mermaid's own light or dark theme. */
export function renderMermaid(chart: string, dark: boolean): Promise<string> {
  return serialized(async (mermaid) => {
    mermaid.initialize({
      startOnLoad: false,
      theme: dark ? 'dark' : 'default',
      securityLevel: 'strict',
      suppressErrorRendering: true,
      themeVariables: {
        fontSize: '14px',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      },
    });
    const { svg } = await mermaid.render(`gnosis-mermaid-${++nextId}`, chart);
    return svg;
  });
}

// ELK's layouts, registered once with Mermaid (lib/diagram-theme.ts ELK_OPTIONS). False when they can't load: dagre then.
let elkLayouts: Promise<boolean> | undefined;
const loadElk = (mermaid: typeof import('mermaid').default) =>
  (elkLayouts ??= import('@mermaid-js/layout-elk').then(
    (module) => {
      // The package types its loaders against its own copy of Mermaid's types; at runtime they are the same API.
      mermaid.registerLayoutLoaders(module.default as unknown as Parameters<typeof mermaid.registerLayoutLoaders>[0]);
      return true;
    },
    (error: unknown) => {
      console.warn('[diagrams] ELK layout unavailable; using dagre:', error);
      return false;
    }
  ));

/** The document's tokens for the theme (lib/diagram-theme.ts), or the table's outside a document. */
const documentTokens = (dark: boolean): DiagramTokens | undefined =>
  typeof document === 'undefined'
    ? undefined
    : readDiagramTokens(dark, (name) => getComputedStyle(document.documentElement).getPropertyValue(name));

/**
 * An explanation diagram (lib/explanation-diagrams.ts) as the reader shows it: the app's tokens as Mermaid's theme,
 * our role classes, identifiers in the code font, the "new" marker and themed bands. Resolves to SVG markup. The kind
 * is read from the chart when not given. The diagram eval's gallery renders with this too (docs/diagrams.md).
 */
export function renderDiagramMermaid(chart: string, dark: boolean, kind: MermaidKind = legacyMermaidKind(chart), tokens?: DiagramTokens): Promise<string> {
  // Never render a source that could configure Mermaid or make it fetch, whatever path it came by.
  const hazards = mermaidHazards(chart);
  if (hazards.length) return Promise.reject(new Error(`Diagram not drawn: ${hazards.join(' ')}`));
  return serialized(async (mermaid) => {
    const theme = tokens ?? documentTokens(dark) ?? (await import('./diagram-theme')).DIAGRAM_TOKENS[dark ? 'dark' : 'light'];
    const source = prepareMermaid(chart, kind, theme, dark);
    const svg = await withLayoutFallback(kind, () => loadElk(mermaid), async (layout) => {
      mermaid.initialize(mermaidConfig(theme, dark, layout));
      return (await mermaid.render(`gnosis-diagram-${++nextId}`, source)).svg;
    });
    // Only references inside the drawing (markers, clip paths) may load: any other url() goes.
    return svg.replace(/url\(\s*(?!['"]?#)[^)]*\)/gi, 'none');
  });
}
