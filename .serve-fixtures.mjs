// Usage (from a Gnosis checkout): node ~/.local/share/gnosis-tools/serve-fixtures.mjs <port>
// Serves the test fixtures the way scripts/test-workbench.mjs does (same Vite config and fixture clock), for screenshots.
import { createServer } from 'vite';
const port = Number(process.argv[2] || 5180);
const offset = String(Date.parse('2026-11-20T12:00:00Z') - Date.now());
function shiftPageClock(offset) {
  const real = Symbol.for('gnosis.fixture-clock.real-date');
  const RealDate = Date[real] ?? Date;
  class ShiftedDate extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  }
  Object.defineProperty(ShiftedDate, real, { value: RealDate });
  Object.defineProperty(ShiftedDate, 'name', { value: 'Date' });
  globalThis.Date = ShiftedDate;
}
const plugin = { name: 'fixture-clock', transformIndexHtml: () => [{ tag: 'script', children: `(${shiftPageClock})(${offset});`, injectTo: 'head-prepend' }] };
const server = await createServer({ configFile: 'vite.renderer.config.ts', plugins: [plugin], server: { host: '127.0.0.1', port, strictPort: true } });
await server.listen();
console.log(`fixtures on http://127.0.0.1:${port}/tests/fixtures/workbench.html`);
