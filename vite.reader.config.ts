import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import fs from 'node:fs';
import { readerTemplate } from './lib/explanation-export-html';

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

const offline: Plugin = {
  name: 'explanation-reader-offline',
  enforce: 'pre',
  resolveId(id) {
    if (NOT_IN_READER.includes(id)) return `\0reader-absent:${id}`;
    return null;
  },
  load(id) {
    if (!id.startsWith('\0reader-absent:')) return null;
    const name = id.slice('\0reader-absent:'.length);
    return `const absent = () => { throw new Error(${JSON.stringify(`${name} is not part of the exported reader.`)}); };
export default new Proxy({}, { get: absent });
export const D2 = absent;`;
  },
  // The app's stylesheet without its font files, which would be requests from the file: the reader uses the system's
  // fonts. Tailwind reads @imports itself, so the app's sheet is inlined here, before it.
  transform(code, id) {
    if (!id.replace(/\\/g, '/').split('?')[0].endsWith('/src/explanation-reader.css')) return null;
    const app = fs.readFileSync(path.resolve(__dirname, 'src/globals.css'), 'utf8').replace(/@import\s+'\.\/(?:code-)?fonts\.css';/g, '');
    return code.replace("@import './globals.css';", app);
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
  plugins: [offline, react(), tailwindcss(), template],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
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
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
