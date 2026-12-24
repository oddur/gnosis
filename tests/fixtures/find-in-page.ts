import type { PrChangeFile, PrFileContents } from '../../lib/pr-changes';

/**
 * Synthetic files for the `--find-in-page` suite, added to the workbench fixture's Changes with `?find-in-page`.
 *
 * `src/find/a-probe.ts` comes first in the stream and holds `zebraquartz` three times, in string literals inside its
 * diff's shadow root, where no outline or symbol list repeats it.
 * Forty files of filler follow, each tall enough that the stream mounts only the files near its view. The last,
 * `zz/far-target.ts`, holds `farAwayNeedle` once: it is not mounted until the find mounts it.
 */
const added = (lines: string[]) => `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`;
const contents = new Map<string, string>();
function file(path: string, lines: string[]): PrChangeFile {
  contents.set(path, `${lines.join('\n')}\n`);
  return { path, status: 'added', additions: lines.length, deletions: 0, changeId: `${path}-v1`, patch: added(lines) };
}
const filler = (n: number) => Array.from({ length: 40 }, (_, k) => `export const filler${n}x${k} = ${k};`);

export const findFiles: PrChangeFile[] = [
  file('src/find/a-probe.ts', [
    "export const first = 'zebraquartz one';",
    'export const other = 1;',
    "export const second = 'zebraquartz two';",
    'export const more = 2;',
    "export const third = 'zebraquartz three';",
  ]),
  ...Array.from({ length: 40 }, (_, n) => file(`src/find/module-${String(n).padStart(2, '0')}.ts`, filler(n))),
  file('zz/far-target.ts', [...filler(99).slice(0, 20), 'export const farAwayNeedle = 42;', ...filler(98).slice(0, 20)]),
];

/** The after side of each file, as its patch adds it. */
export function findContents(path: string): PrFileContents | undefined {
  const after = contents.get(path);
  return after === undefined ? undefined : { before: { kind: 'absent' }, after: { kind: 'text', content: after } };
}
