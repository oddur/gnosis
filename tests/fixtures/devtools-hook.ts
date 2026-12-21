/**
 * `?no-devtools-hook`: React runs as if no DevTools were installed. Vite's React plugin installs a DevTools hook for
 * Fast Refresh before any module runs, and React's development build, when it finds one, keeps every fiber that
 * scheduled an update in its root's pendingUpdatersLaneMap until that lane renders; one a suspended render puts back
 * can stay there for good, holding a closed tab's whole tree. The leak checks (renderer-heap, interaction-perf) load
 * the fixture with this flag, so what they measure is what the app keeps, not what the hook keeps.
 *
 * The workbench fixture imports this module first, so it runs before react-dom reads the hook. Fast Refresh is off
 * for that page, which no test uses.
 */
declare global {
  interface Window {
    __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown;
  }
}

if (new URLSearchParams(location.search).has('no-devtools-hook')) delete window.__REACT_DEVTOOLS_GLOBAL_HOOK__;

export {};
