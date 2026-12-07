import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import fs from 'node:fs';
import { readerTemplate } from './lib/explanation-export-html';
import { pruneCss } from './lib/css-prune';

/**
 * The exported explanation's reader (src/explanation-reader.tsx), built once into a page template with one data slot
 * (explanation-reader.html). An export splices a snapshot into it (src/explanation-export.ts). Forge builds it with the
 * main process's files, in development too, so an export always finds it next to main.js.
 *
 * The file opens offline and its CSP allows no network, so nothing in it may load: fonts use the system stack, assets
 * are inlined, and the renderers the reader never runs (Mermaid, D2, tree-sitter) are left out: the snapshot carries
 * their drawings (lib/diagram-sources.ts).
 */
const NOT_IN_READER = ['mermaid', '@mermaid-js/layout-elk', '@d2lang/d2', 'web-tree-sitter'];

/**
 * Rules for screens the exported reader never shows: the queue, PR workspaces, conflicts, chat, settings, briefings,
 * onboarding and the menu bar. A rule goes only when all of its selectors start with one of these (lib/css-prune.ts).
 */
const READER_DROPS =
  /^\.(?:pr|conflict|stack|queue|feedback|workflow|chat|github|workbench|morning|repository|commit|guided|setup|checks?|newspaper|local|global|conversation|triage|settings|activity|briefing|timeline|overview|agent|entity|task|model|sidebar|restack|getting|snooze|quick|saved|merge|recent|update|menubar|onboarding|notification|command|palette|tour|workspace|staged|suggestion|since|label|people|milestone|star|mute|inactivity|lfs|harness|clone|editor|sync|preload|account|titlebar)(?:[-_][\w-]*)?(?![\w-])/;

const offline: Plugin = {
  name: 'explanation-reader-offline',
  enforce: 'pre',
  resolveId(id) {
    if (NOT_IN_READER.includes(id)) return `\0reader-absent:${id}`;
    // The reader's file icons come from the snapshot (lib/file-icon-source.ts), not the whole icon set.
    if (/(?:^|\/)lib\/file-icons(?:\.ts)?$/.test(id)) return '\0reader-file-icons';
    return null;
  },
  load(id) {
    if (id === '\0reader-file-icons')
      return "export function fileIcon() { return { name: 'file', light: '', dark: '' }; }";
    if (!id.startsWith('\0reader-absent:')) return null;
    const name = id.slice('\0reader-absent:'.length);
    return `const absent = () => { throw new Error(${JSON.stringify(`${name} is not part of the exported reader.`)}); };
export default new Proxy({}, { get: absent });
export const D2 = absent;`;
  },
  // The reader's part of the app's stylesheet: no font files, which would be requests from the file (the reader uses
  // the system's fonts); no rules for screens the reader never shows (READER_DROPS); and Tailwind's utilities only for
  // the reader's own files (src/explanation-reader.css). Tailwind reads @imports itself, so the sheet is inlined here.
  transform(code, id) {
    if (!id.replace(/\\/g, '/').split('?')[0].endsWith('/src/explanation-reader.css')) return null;
    const app = fs
      .readFileSync(path.resolve(__dirname, 'src/globals.css'), 'utf8')
      .replace(/@import\s+'\.\/(?:code-)?fonts\.css';/g, '')
      .replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);")
      .replace(/@source\s+"[^"]*";/g, '');
    return code.replace("@import './globals.css';", pruneCss(app, READER_DROPS));
  },
};

/**
 * The page template (lib/explanation-export-html.ts `readerTemplate`): the built stylesheet and script inlined around
 * one data slot. It replaces the two files, so the build leaves one: explanation-reader.html.
 */
const template: Plugin = {
  name: 'explanation-reader-template',
  apply: 'build',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const script = Object.values(bundle).find((file) => file.type === 'chunk' && file.isEntry);
    const css = Object.values(bundle).filter((file) => file.type === 'asset' && file.fileName.endsWith('.css'));
    if (script?.type !== 'chunk') throw new Error('The explanation reader built no script.');
    const styles = css.map((file) => (file.type === 'asset' ? String(file.source) : '')).join('\n');
    // A development JSX call would throw in the file: React's production runtime has no jsxDEV.
    const development = Object.keys(script.modules).filter((id) => /jsx-dev-runtime|react-jsx-dev-runtime|\.development\.js/.test(id));
    if (development.length) throw new Error(`The explanation reader built with development code: ${development.join(', ')}`);
    for (const file of [script, ...css]) Reflect.deleteProperty(bundle, file.fileName);
    this.emitFile({ type: 'asset', fileName: 'explanation-reader.html', source: readerTemplate(script.code, styles) });
  },
};

export default defineConfig({
  base: './',
  cacheDir: path.resolve(
    __dirname,
    'node_modules/.vite-gnosis',
    createHash('sha256').update(`${__dirname}:reader`).digest('hex').slice(0, 16)
  ),
  // Always a production build, whatever the mode or NODE_ENV of the build that runs it (CI's test runs set NODE_ENV):
  // the JSX transform's development calls (jsxDEV) have no runtime in React's production build.
  mode: 'production',
  plugins: [offline, react(), tailwindcss(), template],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  esbuild: { jsxDev: false },
  build: {
    outDir: '.vite/build',
    emptyOutDir: false,
    copyPublicDir: false,
    minify: true,
    cssCodeSplit: false,
    // Everything the page needs is in the two files.
    assetsInlineLimit: () => true,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/explanation-reader.tsx'),
      external: [],
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'explanation-reader.js',
        assetFileNames: 'explanation-reader.[ext]',
      },
    },
  },
  resolve: {
    // Packages' production entries, also when NODE_ENV says otherwise (Vite would pick "development").
    conditions: ['module', 'browser', 'production'],
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
