import { defineConfig, loadEnv, type Plugin } from 'vite';
import path from 'path';
import { builtinModules } from 'module';
import { build } from 'esbuild';

/**
 * `virtual:mermaid-elk-script`: @mermaid-js/layout-elk as one classic script that registers ELK's layouts with the
 * page's `globalThis.mermaid` (src/mermaid-script.ts). The offscreen diagram renderer (src/diagram-render.ts) injects
 * it into a window with no network, so the reviewer sees the layout the reader sees.
 */
function elkScriptPlugin(): Plugin {
  const id = 'virtual:mermaid-elk-script';
  return {
    name: 'gnosis-mermaid-elk-script',
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    async load(source) {
      if (source !== `\0${id}`) return undefined;
      const result = await build({
        stdin: {
          contents:
            "import layouts from '@mermaid-js/layout-elk'; globalThis.mermaid.registerLayoutLoaders(layouts); globalThis.__gnosisElkRegistered = true;",
          resolveDir: __dirname,
        },
        bundle: true,
        format: 'iife',
        minify: true,
        write: false,
        platform: 'browser',
        logLevel: 'error',
      });
      return `export default ${JSON.stringify(result.outputFiles[0].text)};`;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [elkScriptPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    define: {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- loadEnv may return undefined
      __GH_CLIENT_SECRET__: JSON.stringify(env.GH_CLIENT_SECRET ?? ''),
    },
    build: {
      rollupOptions: {
        // node-pty is native: it loads from node_modules at run time, shipped unpacked by forge.config.ts.
        external: ['electron', 'node-pty', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      },
    },
  };
});
