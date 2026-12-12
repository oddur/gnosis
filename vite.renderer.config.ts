import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

export default defineConfig({
  base: './',
  // Worktrees can share node_modules, but must never replace another renderer's lazy chunks.
  cacheDir: path.resolve(
    __dirname,
    'node_modules/.vite-gnosis',
    createHash('sha256').update(__dirname).digest('hex').slice(0, 16)
  ),
  plugins: [react(), tailwindcss()],
  // Inline workers are classic scripts, so each must be one chunk. web-tree-sitter's Node-only `import('fs/promises')`
  // would otherwise split the syntax worker (#393).
  worker: { rollupOptions: { output: { inlineDynamicImports: true } } },
  optimizeDeps: {
    include: [
      '@base-ui/react/toast',
      '@pierre/diffs',
      '@pierre/diffs/react',
      '@pierre/diffs/edit',
      // Chat's Markdown loads lazily (components/ChatConversation.tsx): found late, it would reload the page.
      '@pierre/words/react',
      '@pierre/words/highlights',
      '@pierre/highlights/themes/loader',
      // The chat's prompt input, trace and citations (components/chat-lazy.tsx) load lazily too.
      '@base-ui/react/menu',
      '@base-ui/react/preview-card',
      '@base-ui/react/collapsible',
      '@base-ui/react/merge-props',
      '@base-ui/react/use-render',
      'shiki',
      'shiki/langs',
      'shiki/themes',
      // The syntax worker's runtime (#393): found late, it would reload the page mid-session.
      'web-tree-sitter',
    ],
    // Never pre-bundle Lucide's name-to-loader map (components/RepositoryAppearance.tsx). Bundled next to
    // 'lucide-react', it makes each of Lucide's ~1,700 icons a chunk of its own, and 'lucide-react' then imports every
    // one of them, so each page load made about 1,700 more module requests. Test fixture loads stalled on them on
    // Windows CI and ran into Chromium's per-process limit on Linux (net::ERR_INSUFFICIENT_RESOURCES). Left out, the
    // map loads from the package and fetches only the icons it shows.
    exclude: ['lucide-react/dynamicIconImports.mjs'],
  },
  build: {
    // The renderer runs only in Electron's own Chromium (Electron 41: Chromium 146), so nothing needs lowering for older
    // browsers. Vite's default target includes es2020, and lowering `x ||= {}` there hits an esbuild minifier bug
    // (evanw/esbuild#4508, fixed in 0.28.2): it dropped xterm.js's `let` in `requestMode`, so the first DECRQM query
    // (nvim asks at startup) threw "i is not defined" and the terminal drew nothing (tests/renderer-build-target.test.ts).
    target: 'chrome146',
    // The main process reads the tree-sitter wasm files from the package (src/main.ts): never inline them.
    assetsInlineLimit: (file) => (file.endsWith('.wasm') ? false : undefined),
    rollupOptions: {
      output: {
        // The tree-sitter runtime and grammars keep their names, so the main process's conflict checks find them in the
        // package (src/main.ts, src/conflict-check-worker.ts). Everything else keeps Vite's hashed names.
        assetFileNames: (asset) =>
          asset.originalFileNames.some((name) =>
            /(^|\/)(src\/assets\/tree-sitter\/[\w-]+|web-tree-sitter\/web-tree-sitter)\.wasm$/.test(name)
          )
            ? 'assets/tree-sitter/[name][extname]'
            : 'assets/[name]-[hash][extname]',
      },
    },
  },
  resolve: {
    alias: [
      // Chat renders no TeX (components/ChatMarkdown.tsx): Words' React and DOM renderers import the bare entry, so
      // point it at the same API without math, whose WebAssembly is about a third smaller.
      { find: /^@pierre\/words$/, replacement: '@pierre/words/no-math' },
      { find: '@', replacement: path.resolve(__dirname, '.') },
    ],
  },
});
