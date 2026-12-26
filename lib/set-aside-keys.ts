/**
 * The folder that lockfiles and generated files go into when Lockfiles and generated files is on (lib/noise-switches.ts):
 * a top-level folder of the file tree that always comes last, so the files the reviewer reads come first.
 */
export const SET_ASIDE_FOLDER = 'Lockfiles and generated';
export const isSetAside = (key: string) => key.startsWith(`${SET_ASIDE_FOLDER}/`);

/**
 * A key that moved into or out of the set-aside folder, from the keys there are now: the selected file keeps its
 * selection when Lockfiles and generated files moves it. Undefined when the key is still there, or went.
 */
export function movedKey(key: string | undefined, keys: readonly string[]): string | undefined {
  if (!key || keys.includes(key)) return undefined;
  const other = isSetAside(key) ? key.slice(SET_ASIDE_FOLDER.length + 1) : `${SET_ASIDE_FOLDER}/${key}`;
  return keys.includes(other) ? other : undefined;
}
