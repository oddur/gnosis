/**
 * Mermaid's browser bundle as text, for the offscreen diagram renderer (src/diagram-render.ts). Vite emits it as its own
 * chunk of the main process build, loaded on the first diagram, so it never weighs on startup.
 */
let script: Promise<string> | undefined;
export const loadMermaidScript = () =>
  (script ??= import('mermaid/dist/mermaid.min.js?raw').then((module) => module.default));

/**
 * ELK's layouts as a classic script that registers them with the page's `globalThis.mermaid` and sets
 * `globalThis.__gnosisElkRegistered`: built from @mermaid-js/layout-elk by vite.main.config.ts (`elkScriptPlugin`),
 * its own lazy chunk, loaded on the first architecture diagram. The offscreen window has no network, so it is inlined.
 */
let elkScript: Promise<string> | undefined;
export const loadElkScript = () =>
  (elkScript ??= import('virtual:mermaid-elk-script').then((module) => module.default));
