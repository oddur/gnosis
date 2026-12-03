declare global {
  interface Window {
    __countRenders?: boolean;
    __renderCounts?: Record<string, number>;
    /** Why counted components rendered: `Component.prop` for each prop whose value changed, with how often. */
    __renderCauses?: Record<string, number>;
  }
}

/** Counts renders by component name for the browser performance checks. Does nothing unless enabled. */
export function countRender(name: string) {
  if (!window.__countRenders) return;
  const counts = (window.__renderCounts ??= {});
  counts[name] = (counts[name] ?? 0) + 1;
}

/** Notes which props made `name` render (lib/stable-props.ts changedProps), next to its count. */
export function countRenderCause(name: string, keys: readonly string[]) {
  if (!window.__countRenders || !keys.length) return;
  const causes = (window.__renderCauses ??= {});
  for (const key of keys) causes[`${name}.${key}`] = (causes[`${name}.${key}`] ?? 0) + 1;
}
