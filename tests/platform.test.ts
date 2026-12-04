import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { isMac, rendererPlatform } from '../lib/platform';

const original = {
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
};
const stub = (name: 'window' | 'navigator', value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
afterEach(() => {
  if (original.window) Object.defineProperty(globalThis, 'window', original.window);
  else delete (globalThis as { window?: unknown }).window;
  if (original.navigator) Object.defineProperty(globalThis, 'navigator', original.navigator);
  else delete (globalThis as { navigator?: unknown }).navigator;
});

void test('the platform comes from the preload when the page has it', () => {
  stub('window', { electronAPI: { platform: 'darwin' } });
  stub('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  assert.equal(rendererPlatform(), 'darwin');
  assert.equal(isMac(), true);
});

// A page without the preload API (a fixture page that renders components on their own) used to throw on the first
// read, and a module that read it at load failed to import. It reads the page's navigator instead.
void test('a page without the preload API reads the navigator instead of throwing', () => {
  stub('window', {});
  for (const [agent, platform] of [
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/41.2.1', 'darwin'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/41.2.1', 'win32'],
    ['Mozilla/5.0 (X11; Linux x86_64) Electron/41.2.1', 'linux'],
    ['', ''],
  ] as const) {
    stub('navigator', { userAgent: agent });
    assert.equal(rendererPlatform(), platform, agent);
    assert.equal(isMac(), platform === 'darwin');
  }
});

void test('Node, with no window, is not macOS', () => {
  delete (globalThis as { window?: unknown }).window;
  assert.equal(rendererPlatform(), '');
  assert.equal(isMac(), false);
});
