import { app, BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { buildSvgIllustrationDocument } from '../../lib/svg-illustration-document';
import type { SvgIllustration } from '../../lib/svg-illustration';
import { protectExplainerFrames, validateSvgIllustrationInBrowser } from '../../src/explainer-validation';

/**
 * The diagram eval's offscreen renderer: an Electron main process, bundled and started by render.ts. It reads one JSON
 * request per line on stdin and answers each on stdout with a line that starts with RESPONSE_MARK. Nothing is shown:
 * every window is hidden, and pages may load only the render page's own files.
 *
 *   Mermaid       the app's renderer (pipeline-adapter.ts MERMAID_RENDERER) on a page with the app's tokens and fonts,
 *                 in light and dark, at the code pane's width.
 *   Illustration  the app's own checks (validateSvgIllustrationInBrowser: sanitize, render, layout lint, contact
 *                 sheets), then its first frame in light and dark through the app's illustration document.
 */
export const RESPONSE_MARK = '@@diagram-render ';
const [pagePath] = process.argv.slice(-1);
/** The width of the section's code column the diagram sits above. */
const PANE_WIDTH = 720;
const MAX_HEIGHT = 2400;

interface Request {
  id: number;
  kind: 'sequence' | 'architecture' | 'illustration';
  mermaid?: string;
  svgIllustration?: SvgIllustration;
}
type Image = { mediaType: 'image/png'; base64: string };

const png = (image: Electron.NativeImage): Image => ({
  mediaType: 'image/png',
  base64: image.toPNG().toString('base64'),
});

function hiddenWindow(width: number, height: number) {
  const window = new BrowserWindow({
    show: false,
    width,
    height,
    webPreferences: {
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: `diagram-eval-${randomUUID()}`,
    },
  });
  protectExplainerFrames(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !/^(data|about|file):/.test(details.url) })
  );
  return window;
}

let mermaidWindow: BrowserWindow | undefined;

async function renderMermaid(
  chart: string,
  kind: Request['kind']
): Promise<{ light?: Image; dark?: Image; error?: string }> {
  if (!mermaidWindow || mermaidWindow.isDestroyed()) {
    mermaidWindow = hiddenWindow(PANE_WIDTH, 600);
    await mermaidWindow.loadFile(pagePath);
  }
  const window = mermaidWindow;
  const result: { light?: Image; dark?: Image } = {};
  for (const dark of [false, true]) {
    const size = (await window.webContents.executeJavaScript(`(async () => {
      document.documentElement.classList.toggle('dark', ${dark});
      const stage = document.getElementById('stage');
      stage.replaceChildren();
      try {
        stage.innerHTML = await window.__renderMermaid(${JSON.stringify(chart)}, ${dark}, ${JSON.stringify(kind)});
      } catch (error) {
        return { error: String((error && error.message) || error) };
      }
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = stage.getBoundingClientRect();
      return { width: Math.ceil(box.width), height: Math.ceil(box.height) };
    })()`)) as { width?: number; height?: number; error?: string };
    if (size.error || !size.width || !size.height) return { error: size.error ?? 'Mermaid rendered nothing' };
    const height = Math.min(MAX_HEIGHT, size.height);
    window.setContentSize(PANE_WIDTH, height);
    await window.webContents.executeJavaScript(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
    );
    result[dark ? 'dark' : 'light'] = png(
      await window.webContents.capturePage({ x: 0, y: 0, width: PANE_WIDTH, height })
    );
  }
  return result;
}

/** The illustration's first frame at the pane width, in one theme, through the app's illustration document. */
async function illustrationStill(illustration: SvgIllustration, dark: boolean): Promise<Image> {
  const token = randomUUID().replace(/-/g, '');
  const window = hiddenWindow(PANE_WIDTH, 600);
  try {
    await window.loadURL('data:text/html,<html><body style="margin:0"></body></html>');
    const html = buildSvgIllustrationDocument(illustration, token, dark ? 'dark' : 'light');
    const height = (await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style = 'display:block;width:${PANE_WIDTH}px;height:400px;border:0';
      addEventListener('message', (event) => {
        if (event.source !== frame.contentWindow || event.data?.token !== ${JSON.stringify(token)}) return;
        if (event.data.event === 'error') reject(new Error(event.data.message));
        if (event.data.event === 'ready') {
          const height = Math.ceil(${PANE_WIDTH} * event.data.height / event.data.width);
          frame.style.height = height + 'px';
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(height)));
        }
      });
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`)) as number;
    const clamped = Math.min(MAX_HEIGHT, height);
    window.setContentSize(PANE_WIDTH, clamped);
    await window.webContents.executeJavaScript(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
    );
    return png(await window.webContents.capturePage({ x: 0, y: 0, width: PANE_WIDTH, height: clamped }));
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

async function renderIllustration(illustration: SvgIllustration) {
  let sheets: Image[] = [];
  let lintIssues: string[] = [];
  try {
    sheets = (await validateSvgIllustrationInBrowser(illustration)).images as Image[];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lint = /^SVG illustration validation: (.*)$/s.exec(message);
    if (!lint) return { error: message };
    lintIssues = lint[1].split('; ').filter(Boolean);
  }
  try {
    return {
      light: await illustrationStill(illustration, false),
      dark: await illustrationStill(illustration, true),
      sheets,
      lintIssues,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), lintIssues };
  }
}

async function handle(request: Request) {
  try {
    if (request.kind === 'illustration') {
      if (!request.svgIllustration) return { error: 'No SVG illustration' };
      return await renderIllustration(request.svgIllustration);
    }
    if (!request.mermaid) return { error: 'No Mermaid source' };
    return await renderMermaid(request.mermaid, request.kind);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

app.dock?.hide();
void app.whenReady().then(() => {
  const lines = readline.createInterface({ input: process.stdin });
  let queue = Promise.resolve();
  lines.on('line', (line) => {
    if (!line.trim()) return;
    const request = JSON.parse(line) as Request;
    queue = queue.then(async () => {
      const response = await handle(request);
      process.stdout.write(`${RESPONSE_MARK}${JSON.stringify({ id: request.id, ...response })}\n`);
    });
  });
  lines.on('close', () => void queue.then(() => app.exit(0)));
  process.stdout.write(`${RESPONSE_MARK}${JSON.stringify({ id: 0, ready: true })}\n`);
});
app.on('window-all-closed', () => {
  // Windows come and go between requests; the process ends when stdin closes.
});
