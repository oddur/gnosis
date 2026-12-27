import { isLockfile } from './noise-safety';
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

/**
 * The file a view shows as selected: the selected key, followed into or out of the set-aside folder (`movedKey`), when
 * it is visible; else `preferred`, else the next visible file after it, else the first. One place decides, so a file that
 * moves aside stays selected.
 */
export function selectedEntry<T extends { key: string }>(
  visible: readonly T[],
  entries: readonly T[],
  selected: string | undefined,
  preferred?: () => T | undefined
): { key: string | undefined; entry: T | undefined } {
  const key = movedKey(selected, entries.map((entry) => entry.key)) ?? selected;
  const index = entries.findIndex((entry) => entry.key === key);
  const shown = new Set(visible.map((entry) => entry.key));
  const entry =
    visible.find((item) => item.key === key) ?? preferred?.() ?? entries.slice(index + 1).find((item) => shown.has(item.key)) ?? visible.at(0);
  return { key, entry };
}

/**
 * The set-aside folder's one line: "4 generated · 2 lockfiles", from the keys in it. Empty when it holds none. Each file
 * keeps its own reason, in its row's tag and the Hidden list.
 */
export function setAsideSummary(keys: readonly string[]): string {
  const inside = keys.filter(isSetAside);
  const locks = inside.filter((key) => isLockfile(key)).length;
  const generated = inside.length - locks;
  return [
    ...(generated ? [`${generated.toLocaleString('en-US')} generated`] : []),
    ...(locks ? [`${locks.toLocaleString('en-US')} ${locks === 1 ? 'lockfile' : 'lockfiles'}`] : []),
  ].join(' · ');
}
