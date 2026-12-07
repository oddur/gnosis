import { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { DIAGRAM_TOKENS, markBandNotes, mermaidConfig, prepareMermaid, type DiagramTokens } from '../lib/diagram-theme';
import { preferredDirection, REVIEW_COLUMN_WIDTH, svgNaturalSize, topToBottomSource } from '../lib/diagram-direction';
import type { MermaidKind } from '../lib/mermaid-diagram';
import type { MermaidRender } from '../lib/diagram-pipeline';
import type { GenerationImage } from '../lib/provider';
import { protectExplainerFrames } from './explainer-validation';

export { validateSvgIllustrationInBrowser } from './explainer-validation';

/** Largest rendered diagram before it counts as too big to read in the code column. */
const MAX_WIDTH = 1500;
const MAX_HEIGHT = 1700;

export interface MermaidRenderOptions {
  /** Mermaid's browser bundle (mermaid/dist/mermaid.min.js). The app loads it lazily (src/mermaid-script.ts). */
  script: string | (() => Promise<string>);
  /**
   * ELK's layouts as a classic script that registers them with `globalThis.mermaid` (src/mermaid-script.ts), so an
   * architecture diagram is laid out as the reader lays it out. Unset, or failing to load: dagre.
   */
  elkScript?: string | (() => Promise<string>);
  /** Light only, or light and dark. Light and dark by default. */
  themes?: ('light' | 'dark')[];
  signal?: AbortSignal;
}

/**
 * Mermaid's parser and renderer in an isolated offscreen window (no preload, Node, network or app session), with the
 * app's theme and role classes (lib/diagram-theme.ts), so the reviewer sees what the reader will. Returns the parse
 * errors and size problems as issues, and a PNG per theme. Exported for the diagram eval (docs/diagrams.md).
 */
export async function renderMermaidInBrowser(source: string, kind: MermaidKind, options: MermaidRenderOptions): Promise<MermaidRender> {
  options.signal?.throwIfAborted();
  const script = typeof options.script === 'string' ? options.script : await options.script();
  const token = randomUUID();
  const window = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: `diagram-${token}` },
  });
  protectExplainerFrames(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !details.url.startsWith('data:') && !details.url.startsWith('about:') })
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      (async (): Promise<MermaidRender> => {
        await window.loadURL('data:text/html,<html><head><meta charset="utf-8"></head><body style="margin:0"></body></html>');
        await window.webContents.executeJavaScript(`${script}\n;void 0`);
        // ELK for architecture diagrams, as the reader uses it (lib/diagram-theme.ts withLayoutFallback); dagre if it fails.
        let elk = false;
        if (kind === 'architecture' && options.elkScript) {
          try {
            const elkScript = typeof options.elkScript === 'string' ? options.elkScript : await options.elkScript();
            elk = (await window.webContents.executeJavaScript(`${elkScript}\n;!!globalThis.__gnosisElkRegistered`)) === true;
          } catch (error) {
            console.warn('[diagrams] ELK layout unavailable offscreen; using dagre:', error);
          }
        }
        const issues: string[] = [];
        const images: GenerationImage[] = [];
        let parsed = true;
        // Draws a prepared source with the theme (ELK first when it loaded, as the reader does); the SVG or an error.
        const draw = async (prepared: string, tokens: DiagramTokens, dark: boolean, id: string) =>
          (await window.webContents.executeJavaScript(`(async () => {
            const mermaid = globalThis.mermaid;
            if (!mermaid) return { error: 'Mermaid did not load' };
            let svg;
            if (${elk ? 'true' : 'false'}) {
              try {
                mermaid.initialize(${JSON.stringify(mermaidConfig(tokens, dark, 'elk'))});
                svg = (await mermaid.render('e${token.slice(0, 8)}${id}', ${JSON.stringify(prepared)})).svg;
              } catch { svg = undefined; }
            }
            mermaid.initialize(${JSON.stringify(mermaidConfig(tokens, dark))});
            if (!svg) {
              try { svg = (await mermaid.render('d${token.slice(0, 8)}${id}', ${JSON.stringify(prepared)})).svg; }
              catch (error) { return { error: String(error && error.message || error).slice(0, 600) }; }
            }
            return { svg };
          })()`)) as { svg?: string; error?: string };
        // Inline, a diagram too wide for the code column is drawn top to bottom (lib/diagram-direction.ts): the reviewer
        // sees the drawing the reader sees at a typical column width. Decided once, on the first theme.
        const turned = kind === 'architecture' ? topToBottomSource(source) : undefined;
        let topToBottom: boolean | undefined;
        for (const theme of options.themes ?? ['light', 'dark']) {
          options.signal?.throwIfAborted();
          const dark = theme === 'dark';
          const tokens = DIAGRAM_TOKENS[theme];
          const parse = (await window.webContents.executeJavaScript(`(async () => {
            const mermaid = globalThis.mermaid;
            if (!mermaid) return { error: 'Mermaid did not load' };
            mermaid.initialize(${JSON.stringify(mermaidConfig(tokens, dark))});
            try { await mermaid.parse(${JSON.stringify(source)}); return {}; }
            catch (error) { return { error: String(error && error.message || error).slice(0, 600) }; }
          })()`)) as { error?: string };
          let drawn: { svg?: string; error?: string } = parse.error ? parse : await draw(prepareMermaid(topToBottom && turned ? turned : source, kind, tokens, dark), tokens, dark, theme);
          if (!drawn.error && drawn.svg && turned && topToBottom === undefined) {
            topToBottom = false;
            const size = svgNaturalSize(drawn.svg);
            if (size && preferredDirection(size, REVIEW_COLUMN_WIDTH) === 'TB') {
              const vertical = await draw(prepareMermaid(turned, kind, tokens, dark), tokens, dark, `${theme}tb`);
              const verticalSize = vertical.svg ? svgNaturalSize(vertical.svg) : undefined;
              if (verticalSize && preferredDirection(size, REVIEW_COLUMN_WIDTH, verticalSize) === 'TB') {
                topToBottom = true;
                drawn = vertical;
              }
            }
          }
          const result = (
            drawn.error
              ? drawn
              : await window.webContents.executeJavaScript(`(async () => {
            document.body.style.background = ${JSON.stringify(tokens.card)};
            document.body.innerHTML = '<div id="host" style="display:inline-block;padding:16px">' + ${JSON.stringify(drawn.svg ?? '')} + '</div>';
            (${markBandNotes.toString()})(document.querySelector('#host svg'));
            await document.fonts.ready;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const host = document.getElementById('host').getBoundingClientRect();
            const clipped = [...document.querySelectorAll('foreignObject')].filter((object) => {
              const inner = object.firstElementChild;
              return inner && (inner.scrollWidth > object.getBoundingClientRect().width + 2 || inner.scrollHeight > object.getBoundingClientRect().height + 2);
            }).map((object) => object.textContent.trim().slice(0, 40));
            return { width: Math.ceil(host.width), height: Math.ceil(host.height), clipped };
          })()`)
          ) as { error?: string; width?: number; height?: number; clipped?: string[] };
          if (result.error) {
            parsed = false;
            issues.push(`Mermaid could not parse it: ${result.error}`);
            break;
          }
          const width = result.width ?? 0;
          const height = result.height ?? 0;
          if (theme === 'light') {
            if (width > MAX_WIDTH) issues.push(`Too wide to read beside the code (${width}px). Use fewer nodes, or flowchart TB.`);
            if (height > MAX_HEIGHT) issues.push(`Too tall to read beside the code (${height}px). Use fewer nodes or messages.`);
            for (const label of result.clipped ?? []) issues.push(`A label does not fit its box: "${label}". Shorten it.`);
          }
          window.setContentSize(Math.max(200, Math.min(width, MAX_WIDTH)), Math.max(120, Math.min(height, MAX_HEIGHT)));
          await window.webContents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          const png = (await window.webContents.capturePage()).toPNG();
          images.push({ mediaType: 'image/png', base64: png.toString('base64') });
        }
        return { issues, parsed, images: issues.length ? [] : images };
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Mermaid rendering timed out')), 30000);
        abort = () => reject(new Error('Diagram generation cancelled'));
        options.signal?.addEventListener('abort', abort, { once: true });
        if (options.signal?.aborted) abort();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) options.signal?.removeEventListener('abort', abort);
    if (!window.isDestroyed()) window.destroy();
  }
}
