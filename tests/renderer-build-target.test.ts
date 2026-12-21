import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { transformWithEsbuild } from 'vite';
import rendererConfig from '../vite.renderer.config';

/**
 * The renderer's production build target (vite.renderer.config.ts). Minified for Vite's default target, which lowers
 * `x ||= {}`, esbuild 0.25 dropped the `let` in xterm.js's DECRQM handler (evanw/esbuild#4508): the first mode query
 * threw "i is not defined", the rest of that output was lost, and nvim drew nothing in the terminal. Development
 * builds are not minified, so only a packaged app showed it.
 */
const target = (rendererConfig as { build?: { target?: string | string[] } }).build?.target;

void test('the renderer build does not lower logical assignment', async () => {
  assert.ok(target, 'vite.renderer.config.ts sets build.target');
  // esbuild #4508 in its smallest form: minified and lowered, `x` lost its declaration.
  const { code } = await transformWithEsbuild('export function f(){let x;return [x||={},x]}', 'case.js', {
    minify: true,
    target,
    format: 'esm',
  });
  assert.match(code, /\|\|=/, `"${String(target)}" keeps \`||=\` as written`);
});

void test('production-minified xterm.js answers a DECRQM query and draws what follows', async () => {
  // The file Vite bundles for '@xterm/xterm', minified as the production build minifies it.
  const entry = createRequire(import.meta.url).resolve('@xterm/xterm/lib/xterm.mjs');
  const { code } = await transformWithEsbuild(fs.readFileSync(entry, 'utf8'), 'xterm.mjs', {
    minify: true,
    target,
    format: 'esm',
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-xterm-build-'));
  try {
    const file = path.join(dir, 'xterm.min.mjs');
    fs.writeFileSync(file, code);
    const { Terminal } = (await import(pathToFileURL(file).href)) as typeof import('@xterm/xterm');
    const term = new Terminal({ cols: 40, rows: 4, allowProposedApi: true });
    const replies: string[] = [];
    term.onData((data) => replies.push(data));
    // nvim's startup asks for synchronized output (mode 2026) this way.
    await new Promise<void>((resolve) => term.write('\x1b[?2026$pafter the query', resolve));
    assert.deepEqual(replies, ['\x1b[?2026;2$y']);
    assert.equal(term.buffer.active.getLine(0)?.translateToString(true), 'after the query');
    term.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
