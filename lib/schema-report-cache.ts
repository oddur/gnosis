import { useEffect, useState } from 'react';
import type { SchemaReport, SchemaReportRequest } from './schema-diff';
import { schemaRequestKey } from './schema-card-groups';

/**
 * The schema diff reports the renderer has read (src/schema-diff-service.ts answers them), shared by Changes and the
 * Explanation so both show the same cards from one read. Keyed by the request: its revisions are immutable SHAs.
 */
const cached = new Map<string, SchemaReport>();
const pending = new Map<string, Promise<SchemaReport>>();
const LIMIT = 16;

export { schemaRequestKey };

export const peekSchemaReport = (request: SchemaReportRequest) => cached.get(schemaRequestKey(request));

export function clearSchemaReports() {
  cached.clear();
  pending.clear();
  exportPending.clear();
  consented.clear();
}

/**
 * Requests whose reader agreed to model calls (a non-Postgres migration's "Read with …"): asked again with
 * `allowModel`. Model calls are never made for a file the reader has not asked about.
 */
const consented = new Set<string>();
const consentListeners = new Set<() => void>();
let consentVersion = 0;
/** Reads a request again: after a pause or a failed model read (`retryable`). */
export function retrySchemaReport(request: SchemaReportRequest) {
  const key = schemaRequestKey(request);
  cached.delete(key);
  pending.delete(key);
  consentVersion++;
  for (const listener of consentListeners) listener();
}

export function readSchemaWithModel(request: SchemaReportRequest) {
  const key = schemaRequestKey(request);
  consented.add(key);
  cached.delete(key);
  pending.delete(key);
  consentVersion++;
  for (const listener of consentListeners) listener();
}

export function loadSchemaReport(request: SchemaReportRequest): Promise<SchemaReport> {
  const key = schemaRequestKey(request);
  const value = cached.get(key);
  if (value) return Promise.resolve(value);
  const existing = pending.get(key);
  if (existing) return existing;
  const work = window.electronAPI
    .schemaReport(consented.has(key) ? { ...request, allowModel: true } : request)
    .then((report) => {
      // A pause or failed read passes: asked again next time, never kept.
      if (report.files.some((file) => file.retryable)) return report;
      cached.set(key, report);
      while (cached.size > LIMIT) {
        const oldest = cached.keys().next().value;
        if (oldest === undefined) break;
        cached.delete(oldest);
      }
      return report;
    })
    .finally(() => {
      if (pending.get(key) === work) pending.delete(key);
    });
  pending.set(key, work);
  return work;
}

/**
 * The report an export takes (lib/explanation-snapshot-render.ts): the one the tab has read, else a read that makes no
 * model call, whatever the reader agreed to before: a model's reading comes only from its cache. Export reads are kept
 * apart from the tab's (`pending`), in both directions.
 */
export function exportSchemaReport(request: SchemaReportRequest, budgetMs = EXPORT_READ_BUDGET_MS): Promise<SchemaReport> {
  const key = schemaRequestKey(request);
  const value = cached.get(key);
  if (value) return Promise.resolve(value);
  // An export's own read, shared only with other exports: never with the tab's reads, which may call a model.
  const existing = exportPending.get(key);
  if (existing) return existing;
  const work = window.electronAPI.schemaReport({ ...request, allowModel: false });
  exportPending.set(key, work);
  const forget = () => {
    if (exportPending.get(key) === work) exportPending.delete(key);
  };
  // A read that outlasts the export's budget is let go: a hung read never holds up a later export.
  const timer = setTimeout(forget, budgetMs);
  void work.then(forget, forget).finally(() => clearTimeout(timer));
  return work;
}
/** How long an export's read is shared before a later export asks again (lib/explanation-snapshot-build.ts's budget). */
export const EXPORT_READ_BUDGET_MS = 15_000;
const exportPending = new Map<string, Promise<SchemaReport>>();

export type SchemaReportState =
  | { status: 'loading' }
  | { status: 'ready'; report: SchemaReport }
  | { status: 'error'; message: string };

/** The report for a request; unset request means nothing to load. `attempt` retries after an error. */
export function useSchemaReport(request: SchemaReportRequest | undefined, attempt = 0): SchemaReportState | undefined {
  const key = request ? schemaRequestKey(request) : '';
  const [state, setState] = useState<{ key: string; value: SchemaReportState }>();
  const [version, setVersion] = useState(consentVersion);
  useEffect(() => {
    const listener = () => setVersion(consentVersion);
    consentListeners.add(listener);
    return () => {
      consentListeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    if (!request) return;
    const saved = cached.get(key);
    if (saved) {
      setState({ key, value: { status: 'ready', report: saved } });
      return;
    }
    let cancelled = false;
    setState({ key, value: { status: 'loading' } });
    loadSchemaReport(request).then(
      (report) => !cancelled && setState({ key, value: { status: 'ready', report } }),
      (error: unknown) =>
        !cancelled &&
        setState({
          key,
          value: {
            status: 'error',
            message: (error instanceof Error ? error.message : String(error)).replace(
              /^Error invoking remote method '[^']+': (?:Error: )?/,
              ''
            ),
          },
        })
    );
    return () => {
      cancelled = true;
    };
    // The key stands for the request.
  }, [key, attempt, version]);
  if (!request) return undefined;
  const saved = cached.get(key);
  if (saved) return { status: 'ready', report: saved };
  return state?.key === key ? state.value : { status: 'loading' };
}

/** The app-wide Diff | Schema choice for migration files in Changes. Schema by default. */
const VIEW_KEY = 'gnosis-schema-view:v1';
const viewListeners = new Set<() => void>();
const readView = (): 'diff' | 'schema' => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(VIEW_KEY) === 'diff' ? 'diff' : 'schema';
  } catch {
    return 'schema';
  }
};
let view: 'diff' | 'schema' | undefined;
export function useSchemaView() {
  const [, rerender] = useState(0);
  useEffect(() => {
    const listener = () => rerender((n) => n + 1);
    viewListeners.add(listener);
    return () => {
      viewListeners.delete(listener);
    };
  }, []);
  view ??= readView();
  return [
    view,
    (next: 'diff' | 'schema') => {
      view = next;
      try {
        if (next === 'diff') localStorage.setItem(VIEW_KEY, 'diff');
        else localStorage.removeItem(VIEW_KEY);
      } catch {
        // Storage unavailable: the choice lasts for this session.
      }
      for (const listener of viewListeners) listener();
    },
  ] as const;
}
