#!/usr/bin/env node
// Checks the built site (dist/) after `astro build`. `npm run build` runs it.
//
// Astro inlines small scripts into the HTML. If such a script has an import(), Vite's preload helper can ship with
// its __VITE_PRELOAD__ placeholder unreplaced, and the script then throws a ReferenceError in the browser. That broke
// the docs search once (src/scripts/docs-search.ts).

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const files = readdirSync(dist, { recursive: true }).filter((file) => /\.(html|js)$/.test(file));
const broken = files.filter((file) => readFileSync(join(dist, file), 'utf8').includes('__VITE_PRELOAD__'));
if (broken.length) {
  console.error(
    `These built files contain __VITE_PRELOAD__, which throws in the browser. Don't use import() in a bundled ` +
      `<script>; load the module from an is:inline script.\n` +
      broken.map((file) => '  ' + relative(process.cwd(), join(dist, file))).join('\n')
  );
  process.exit(1);
}
console.log(`check-dist: ${files.length} built files, no __VITE_PRELOAD__.`);
