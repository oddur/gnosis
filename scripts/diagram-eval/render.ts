import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { MERMAID_RENDERER, type EvalRender, type RenderableDiagram } from './pipeline-adapter';

/** Renders diagrams to PNGs in light and dark. The eval uses one renderer for the pipeline's reviewer and the gallery. */
export interface DiagramRenderer {
  render(diagram: RenderableDiagram, signal?: AbortSignal): Promise<EvalRender>;
  close(): Promise<void>;
}

/**
 * Wraps async work so calls run one at a time, in the order they were made, whatever the callers' concurrency. A call
 * that fails does not stop the ones queued behind it. The eval's scenarios run in parallel but share one renderer.
 */
export function serialize<A extends unknown[], R>(work: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let queue: Promise<unknown> = Promise.resolve();
  return (...args: A) => {
    const run = () => work(...args);
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

/** A renderer whose requests run one at a time: one render window at a time, and each timeout starts when it is sent. */
export const serialRenderer = (renderer: DiagramRenderer): DiagramRenderer => ({
  render: serialize((diagram: RenderableDiagram, signal?: AbortSignal) => renderer.render(diagram, signal)),
  close: () => renderer.close(),
});

const RESPONSE_MARK = '@@diagram-render ';
const REQUEST_TIMEOUT_MS = 120_000;

/** The render page: the app's tokens and fonts, a stage at the code pane's width, and the app's Mermaid renderer. */
function pageHtml(root: string) {
  const css = (file: string) => `<link rel="stylesheet" href="${pathToFileURL(path.join(root, file)).href}">`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${css('src/fonts.css')}${css('src/tokens.css')}<style>
  html,body{margin:0;background:var(--background);color:var(--foreground);font-family:var(--font-sans)}
  #stage{width:720px;box-sizing:border-box;padding:16px;background:var(--background)}
  #stage svg{display:block;max-width:100%;height:auto;margin:0 auto}
  </style></head><body><div id="stage"></div><script src="page.js"></script></body></html>`;
}

/**
 * Starts the offscreen renderer: bundles render-electron.ts and the render page with esbuild, then runs Electron with
 * no visible window. Requests run one at a time (serialize), so parallel scenarios can share it.
 */
export async function startElectronRenderer(root = path.resolve(__dirname, '../..')): Promise<DiagramRenderer> {
  const { build } = await import('esbuild');
  const electron = (await import('electron')).default as unknown as string;
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-diagram-eval-'));
  await build({
    entryPoints: [path.join(root, 'scripts/diagram-eval/render-electron.ts')],
    outfile: path.join(temp, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'error',
  });
  await build({
    stdin: {
      // A namespace import, so a missing export is undefined instead of a build error before the pipeline lands.
      contents: `import * as renderers from './${MERMAID_RENDERER.module}';\nconst render = renderers.${MERMAID_RENDERER.exportName} ?? renderers.${MERMAID_RENDERER.fallbackExportName};\nwindow.__renderMermaid = (chart, dark, kind) => render(chart, dark, kind);`,
      resolveDir: root,
      loader: 'ts',
    },
    outfile: path.join(temp, 'page.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    logLevel: 'error',
  });
  const page = path.join(temp, 'page.html');
  await fs.writeFile(page, pageHtml(root));

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child: ChildProcessWithoutNullStreams = spawn(electron, [path.join(temp, 'main.cjs'), page], {
    env,
    cwd: root,
  });
  const pending = new Map<number, (response: EvalRender) => void>();
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-4000);
  });
  let resolveReady: () => void = () => {};
  let rejectReady: (error: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.startsWith(RESPONSE_MARK)) return;
    const response = JSON.parse(line.slice(RESPONSE_MARK.length)) as EvalRender & { id: number; ready?: boolean };
    if (response.ready) {
      resolveReady();
      return;
    }
    const { id, ...render } = response;
    pending.get(id)?.(render);
    pending.delete(id);
  });
  child.on('exit', (code) => {
    const error = `The diagram renderer exited (${code ?? 'signal'}). ${stderr.trim()}`;
    rejectReady(new Error(error));
    for (const resolve of pending.values()) resolve({ error });
    pending.clear();
  });
  await ready;

  let nextId = 1;
  return {
    render: serialize(async (diagram: RenderableDiagram, signal?: AbortSignal): Promise<EvalRender> => {
      signal?.throwIfAborted();
      const id = nextId++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const response = new Promise<EvalRender>((resolve) => {
        pending.set(id, resolve);
        timer = setTimeout(() => {
          pending.delete(id);
          resolve({ error: 'Rendering timed out' });
        }, REQUEST_TIMEOUT_MS);
      });
      child.stdin.write(
        `${JSON.stringify({ id, kind: diagram.kind, mermaid: diagram.mermaid, svgIllustration: diagram.svgIllustration })}\n`
      );
      try {
        return await response;
      } finally {
        clearTimeout(timer);
      }
    }),
    async close() {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        const timer = setTimeout(() => child.kill(), 10_000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await fs.rm(temp, { recursive: true, force: true });
    },
  };
}
