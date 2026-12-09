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
 *                 sheets), then every frame in light and dark through the app's illustration document, and dark
 *                 contact sheets of them.
 */
export const RESPONSE_MARK = '@@diagram-render ';
const [pagePath] = process.argv.slice(-1);
/** The width of the section's code column the diagram sits above. */
const PANE_WIDTH = 720;
const MAX_HEIGHT = 2400;

interface Request {
  id: number;
  kind: 'sequence' | 'architecture' | 'decision' | 'state' | 'class' | 'illustration';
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

interface FrameStill {
  label: string;
  image: Image;
}

/**
 * Every authored frame of every scenario at the pane width, in one theme, through the app's illustration document: its
 * `capture` command draws the frame and settles its animations, as the app's own contact sheets do.
 */
async function illustrationFrames(illustration: SvgIllustration, dark: boolean): Promise<FrameStill[]> {
  const token = randomUUID().replace(/-/g, '');
  const window = hiddenWindow(PANE_WIDTH, 600);
  try {
    await window.loadURL('data:text/html,<html><body style="margin:0"></body></html>');
    const html = buildSvgIllustrationDocument(illustration, token, dark ? 'dark' : 'light');
    const height = (await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.id = 'illustration';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style = 'display:block;width:${PANE_WIDTH}px;height:400px;border:0';
      addEventListener('message', (event) => {
        if (event.source !== frame.contentWindow || event.data?.token !== ${JSON.stringify(token)}) return;
        if (event.data.event === 'error') reject(new Error(event.data.message));
        if (event.data.event === 'ready') {
          const height = Math.min(${MAX_HEIGHT}, Math.ceil(${PANE_WIDTH} * event.data.height / event.data.width));
          frame.style.height = height + 'px';
          resolve(height);
        }
      });
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`)) as number;
    window.setContentSize(PANE_WIDTH, height);
    const stills: FrameStill[] = [];
    for (const [scenario, value] of illustration.scenarios.entries())
      for (const [index, frame] of value.frames.entries()) {
        await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
          const frame = document.getElementById('illustration');
          const receive = (event) => {
            if (event.source !== frame.contentWindow || event.data?.token !== ${JSON.stringify(token)}) return;
            if (event.data.event === 'captured') { removeEventListener('message', receive); resolve(); }
            if (event.data.event === 'error') { removeEventListener('message', receive); reject(Error(event.data.message)); }
          };
          addEventListener('message', receive);
          frame.contentWindow.postMessage(${JSON.stringify({ type: 'gnosis-illustration-control', token, command: 'capture', scenario, index, transition: false })}, '*');
        })`);
        // The frame settled inside the iframe; one more frame lets the parent composite it before the capture.
        await window.webContents.executeJavaScript(
          'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
        );
        const label =
          illustration.scenarios.length > 1
            ? `Scenario ${scenario + 1}: ${value.title} · Frame ${index + 1}: ${frame.title}`
            : `Frame ${index + 1}: ${frame.title}`;
        stills.push({
          label,
          image: png(await window.webContents.capturePage({ x: 0, y: 0, width: PANE_WIDTH, height })),
        });
      }
    return stills;
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

/** Frames laid out six to a sheet, two columns, each with its label: every frame in one or two images for the judge. */
async function contactSheets(stills: readonly FrameStill[], dark: boolean): Promise<Image[]> {
  const tile = 440;
  const sheets: Image[] = [];
  const window = hiddenWindow(tile * 2, 600);
  try {
    await window.loadURL('data:text/html,<html><body></body></html>');
    for (let offset = 0; offset < stills.length; offset += 6) {
      const page = stills
        .slice(offset, offset + 6)
        .map((still) => ({ label: still.label, src: `data:image/png;base64,${still.image.base64}` }));
      const height = (await window.webContents.executeJavaScript(`(async () => {
        document.body.replaceChildren();
        document.body.style = 'margin:0;display:grid;grid-template-columns:${tile}px ${tile}px;font:13px system-ui;background:${dark ? '#171a20' : '#fff'};color:${dark ? '#e3e7ef' : '#242a35'}';
        for (const tile of ${JSON.stringify(page)}) {
          const cell = document.createElement('div');
          const label = document.createElement('div');
          label.textContent = tile.label;
          label.style = 'padding:8px;min-height:40px;box-sizing:border-box';
          const image = document.createElement('img');
          image.src = tile.src;
          image.style = 'display:block;width:${tile}px';
          cell.append(label, image);
          document.body.append(cell);
          await image.decode();
        }
        return Math.ceil(document.body.getBoundingClientRect().height);
      })()`)) as number;
      const clamped = Math.min(MAX_HEIGHT * 2, height);
      window.setContentSize(tile * 2, clamped);
      await window.webContents.executeJavaScript(
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
      );
      sheets.push(png(await window.webContents.capturePage({ x: 0, y: 0, width: tile * 2, height: clamped })));
    }
    return sheets;
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

/**
 * An illustration: the app's checks and its light contact sheets (key frames and transition midpoints, what the app's
 * reviewer sees), then every key frame in light and dark for the gallery, and dark contact sheets for the judge.
 */
async function renderIllustration(illustration: SvgIllustration) {
  let sheets: Image[] = [];
  let lintIssues: string[] = [];
  try {
    sheets = (await validateSvgIllustrationInBrowser(illustration, undefined, { strictLayout: true }))
      .images;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lint = /^SVG illustration validation: (.*)$/s.exec(message);
    if (!lint) return { error: message };
    lintIssues = lint[1].split('; ').filter(Boolean);
  }
  try {
    const light = await illustrationFrames(illustration, false);
    const dark = await illustrationFrames(illustration, true);
    // A lint failure leaves no app sheets; the judge then gets our own light sheets.
    if (!sheets.length) sheets = await contactSheets(light, false);
    return {
      light: light[0]?.image,
      dark: dark[0]?.image,
      frames: light.map((still, index) => ({ label: still.label, light: still.image, dark: dark[index]?.image })),
      sheets,
      darkSheets: await contactSheets(dark, true),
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
    // A decision diagram is a flowchart, drawn as the app draws architecture flowcharts; state and class diagrams are
    // drawn as themselves (lib/explanation-diagrams.ts mermaidKindOf).
    return await renderMermaid(
      request.mermaid,
      request.kind === 'sequence' || request.kind === 'state' || request.kind === 'class' ? request.kind : 'architecture'
    );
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
