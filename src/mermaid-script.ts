/**
 * Mermaid's browser bundle as text, for the offscreen diagram renderer (src/diagram-render.ts). Vite emits it as its own
 * chunk of the main process build, loaded on the first diagram, so it never weighs on startup.
 */
let script: Promise<string> | undefined;
export const loadMermaidScript = () =>
  (script ??= import('mermaid/dist/mermaid.min.js?raw').then((module) => module.default));
