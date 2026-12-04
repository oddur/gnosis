import assert from 'node:assert/strict';
import { BrowserWindow } from 'electron';
import { buildExplainerDocument } from '../lib/explainer-document';
import { explainer } from './fixtures/explainer';

export async function testExplainerMotion() {
  const window = new BrowserWindow({
    show: true,
    width: 1100,
    height: 600,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // The interval between polls of a condition, never a wait before a read.
  const poll = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    window.webContents.debugger.attach('1.3');
    const sessions = new Map<string, string>();
    async function reducedMotion(value: string) {
      const params = { features: [{ name: 'prefers-reduced-motion', value }] };
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', params);
      // The opaque-origin iframe has its own Chromium target. Emulating only
      // the parent does not change its media preference.
      const { targetInfos } = (await window.webContents.debugger.sendCommand('Target.getTargets')) as {
        targetInfos: { type: string; targetId: string }[];
      };
      for (const target of targetInfos.filter((t) => t.type === 'iframe')) {
        let session = sessions.get(target.targetId);
        if (!session) {
          const result = (await window.webContents.debugger.sendCommand('Target.attachToTarget', {
            targetId: target.targetId,
            flatten: true,
          })) as { sessionId: string };
          session = result.sessionId;
          sessions.set(target.targetId, session);
        }
        await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', params, session);
      }
    }
    await window.loadURL('data:text/html,<body style="margin:0"></body>');
    await reducedMotion('no-preference');
    const artifact = {
      ...explainer,
      html: '<svg viewBox="0 0 900 320"><g id="drawing"></g></svg>',
      css: 'text {font-size:14px}',
      javascript: `let state = 0, elapsed = 0;
const draw = () => document.getElementById('drawing').innerHTML = state === 2 ? '' :
  '<g data-motion-id="' + (state === 3 ? 'new-item' : 'request-1') + '" transform="translate(' + (state === 1 ? 260 : 40) + ', 80)"><rect width="80" height="40" fill="var(--accent)"/><text y="70">Request</text></g>';
window.explainer = {reset() {state=0;elapsed=0;draw();}, step() {state=Math.min(state+1,3);draw();}, tick(ms) {elapsed+=ms;if(elapsed>=100000){elapsed=0;this.step();}}};`,
    };
    async function load(html: string) {
      await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Motion fixture did not become ready')), 5000);
        document.body.innerHTML = '';
        const frame = document.createElement('iframe'); frame.sandbox='allow-scripts';
        frame.style='width:100vw;height:100vh;border:0';
        const receive = e => {
          if(e.source !== frame.contentWindow || e.data?.token !== 'motion-test') return;
          if(e.data.event === 'ready' || e.data.event === 'error') {
            removeEventListener('message', receive); clearTimeout(timer);
            if(e.data.event === 'error') reject(new Error(e.data.message)); else resolve(true);
          }
        };
        addEventListener('message', receive);
        frame.srcdoc=${JSON.stringify(html)};document.body.append(frame);
      })`);
      const frame = window.webContents.mainFrame.frames.find((f) => f.url === 'about:srcdoc');
      assert.ok(frame);
      await reducedMotion('no-preference');
      await waitUntil(frame, "matchMedia('(prefers-reduced-motion: no-preference)').matches");
      await fitted(frame);
      return frame;
    }
    /**
     * Waits until the explainer has fitted its drawing for the size the iframe has now (lib/explainer-document.ts).
     * 'ready' can come before the frame has its real size: its first fit then runs again a frame later, and a step
     * before that captures the drawing at the old geometry (the transformed-exits flakes on macOS).
     */
    async function fitted(frame: Electron.WebFrameMain) {
      let size = '';
      for (let attempt = 0; attempt < 300; attempt++) {
        size = (await window.webContents.executeJavaScript(
          '(f => f.clientWidth + ":" + f.clientHeight)(document.querySelector("iframe"))'
        )) as string;
        const expected = JSON.stringify(size + ':true');
        if (await frame.executeJavaScript(`document.documentElement.dataset.explainerLayout === ${expected}`)) return;
        await poll(50); // timing-ok: poll
      }
      assert.fail(`The drawing was not fitted to the frame (${size}): ${JSON.stringify(await geometry(frame))}`);
    }
    /** What a geometry check saw: the fit, the frame and drawing sizes, the item, the ghosts and the animations. */
    const geometry = (frame: Electron.WebFrameMain) =>
      frame.executeJavaScript(`(() => {
        const rect = e => e && JSON.stringify(e.getBoundingClientRect().toJSON());
        const ctm = e => { const m = e?.getScreenCTM(); return m && [m.a, m.b, m.c, m.d, m.e, m.f].map(n => Math.round(n * 100) / 100).join(','); };
        const svg = document.querySelector('svg'), drawing = document.getElementById('drawing');
        return {
          layout: document.documentElement.dataset.explainerLayout, size: [innerWidth, innerHeight],
          visibility: document.visibilityState, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
          svg: rect(svg), svgCTM: ctm(svg), drawingCTM: ctm(drawing), drawing: drawing?.innerHTML.slice(0, 200),
          item: rect(document.querySelector('[data-motion-id]')),
          ghosts: [...document.querySelectorAll('svg > [aria-hidden=true]')].map(g => ({transform: g.getAttribute('transform'), child: rect(g.firstElementChild)})),
          animations: document.getAnimations().map(a => [a.playState, a.currentTime])
        };
      })()`);
    const command = async (command: string) => {
      await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Motion command was not acknowledged: ' + ${JSON.stringify(command)})), 5000);
        const frame = document.querySelector('iframe');
        const receive = event => {
          if (event.source !== frame.contentWindow || event.data?.token !== 'motion-test' || event.data.event !== 'state') return;
          removeEventListener('message', receive); clearTimeout(timer); resolve(true);
        };
        addEventListener('message', receive);
        frame.contentWindow.postMessage({type:'gnosis-explainer-control',token:'motion-test',command:${JSON.stringify(command)}},'*');
      })`);
    };
    async function waitUntil(frame: Electron.WebFrameMain, expression: string) {
      for (let attempt = 0; attempt < 300; attempt++) {
        if (await frame.executeJavaScript(expression)) return;
        await poll(50); // timing-ok: poll
      }
      const animations = (await frame.executeJavaScript(
        'JSON.stringify(document.getAnimations().map(a => [a.playState, a.currentTime]))'
      )) as string;
      assert.fail(`Motion did not settle: ${expression}; animations ${animations}`);
    }
    console.log('motion: movement and playback');
    const frame = await load(buildExplainerDocument(artifact, 'motion-test'));
    assert.equal(await frame.executeJavaScript('document.getAnimations().length'), 0, 'opening a diagram starts still');
    const initialX = (await frame.executeJavaScript(
      'document.querySelector("[data-motion-id]").getBoundingClientRect().x'
    )) as number;
    await command('step');
    assert.equal(
      await frame.executeJavaScript('document.getAnimations().length'),
      1,
      'a keyed item moves rather than crossfading the whole scene'
    );
    await frame.executeJavaScript('document.getAnimations()[0].currentTime=150');
    const x = (await frame.executeJavaScript(
      'document.querySelector("[data-motion-id]").getBoundingClientRect().x'
    )) as number;
    assert.ok(x > initialX && x < initialX + 220, 'the item occupies an intermediate position during its transition');
    await command('pause');
    await frame.executeJavaScript('Promise.all(document.getAnimations().map(animation => animation.ready))');
    // A paused animation's clock does not advance: its state says so, without waiting to watch it not move.
    assert.equal(await frame.executeJavaScript('document.getAnimations()[0].playState'), 'paused', 'Pause freezes the transition');
    await command('play');
    await waitUntil(frame, 'document.getAnimations().length === 0');
    await command('pause');
    assert.equal(
      await frame.executeJavaScript('document.getAnimations().length'),
      0,
      'Play resumes and finishes the transition'
    );
    await command('step');
    assert.equal(
      await frame.executeJavaScript('document.querySelectorAll("svg > [aria-hidden=true]").length'),
      1,
      'removed items fade out as noninteractive ghosts'
    );
    assert.equal(
      await frame.executeJavaScript('document.querySelectorAll("[data-motion-id]").length'),
      0,
      'exit ghosts cannot duplicate semantic IDs'
    );
    await waitUntil(frame, 'document.querySelectorAll("svg > [aria-hidden=true]").length === 0');
    assert.equal(
      await frame.executeJavaScript('document.querySelectorAll("svg > [aria-hidden=true]").length'),
      0,
      'exit ghosts are cleaned up'
    );
    await command('step');
    assert.ok(await frame.executeJavaScript('document.getAnimations().length > 0'), 'new items animate in');
    await command('reset');
    assert.equal(await frame.executeJavaScript('document.getAnimations().length'), 0, 'Reset is immediate');
    assert.equal(
      await frame.executeJavaScript('document.querySelector("[data-motion-id]").getAttribute("transform")'),
      'translate(40, 80)'
    );
    await command('step');
    await command('step');
    await command('reset');
    assert.equal(
      await frame.executeJavaScript('document.querySelectorAll("svg > [aria-hidden=true]").length'),
      0,
      'rapid stepping/reset does not leave ghost elements'
    );
    await command('step');
    await command('pause');
    await frame.executeJavaScript('Promise.all(document.getAnimations().map(animation => animation.ready))');
    console.log('motion: reduced motion');
    await reducedMotion('reduce');
    await waitUntil(
      frame,
      "matchMedia('(prefers-reduced-motion: reduce)').matches && document.getAnimations().length === 0"
    );
    assert.equal(
      await frame.executeJavaScript('document.getAnimations().length'),
      0,
      'enabling reduced motion settles an active transition'
    );
    await command('reset');
    await command('step');
    assert.equal(
      await frame.executeJavaScript('document.getAnimations().length'),
      0,
      'reduced motion shows the final state immediately'
    );
    assert.equal(
      await frame.executeJavaScript('document.querySelector("[data-motion-id]").getAttribute("transform")'),
      'translate(260, 80)'
    );
    await reducedMotion('no-preference');
    console.log('motion: saved diagrams');
    const legacy = await load(buildExplainerDocument(explainer, 'motion-test'));
    await command('step');
    assert.ok(
      await legacy.executeJavaScript('document.querySelector("svg").getAnimations().length > 0'),
      'saved unkeyed diagrams get a gentle change transition'
    );
    assert.equal(await legacy.executeJavaScript('document.getElementById("state").textContent'), '2 items waiting');
    console.log('motion: transformed exits');
    for (const transform of ['translate(110 35)', 'scale(1.5 0.75)', 'translate(110 35) scale(1.5 0.75)']) {
      const transformed = await load(
        buildExplainerDocument(
          {
            ...artifact,
            html: `<svg viewBox="0 0 900 320"><g transform="${transform}"><g id="drawing"></g></g></svg>`,
          },
          'motion-test'
        )
      );
      await command('step');
      await transformed.executeJavaScript('document.getAnimations().forEach(animation => animation.finish())');
      const before = (await transformed.executeJavaScript(
        'document.querySelector("[data-motion-id]").getBoundingClientRect().toJSON()'
      )) as { x: number; y: number; width: number; height: number };
      // The ghost fades out over 250 ms and then is removed. Animations started from here on start paused, so the
      // ghost is read at full opacity however long the read takes to arrive.
      await transformed.executeJavaScript(`(() => { const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) { const animation = animate.apply(this, args); animation.pause(); return animation; }; })()`);
      await command('step');
      const ghost = (await transformed.executeJavaScript(
        'document.querySelector("svg > [aria-hidden=true]")?.firstElementChild?.getBoundingClientRect().toJSON() ?? null'
      )) as typeof before | null;
      const seen = async () => JSON.stringify({ before, after: await geometry(transformed) });
      if (!ghost) assert.fail(`exit ghost under ${transform}: the removed item left no ghost: ${await seen()}`);
      for (const dimension of ['x', 'y', 'width', 'height'] as const) {
        if (Math.abs(ghost[dimension] - before[dimension]) >= 0.1)
          assert.fail(`exit ghost preserves ${dimension} under ${transform}: expected ${before[dimension]}, got ${ghost[dimension]}: ${await seen()}`);
      }
    }
  } finally {
    window.destroy();
  }
}
