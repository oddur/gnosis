import { useProviderStatus } from './useProviderStatus';
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowLeft, BookOpen, Eye, ChevronDown, ChevronRight, Folder, Search, X } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Button } from './ui/button';
import { LoadingState } from './LoadingState';
import { SearchableSelect } from './SearchableSelect';
import { FileTypeIcon } from './FileTypeIcon';
import { DiffStats } from './DiffStats';
import { ExplanationFileRules, ExplanationPreferencesFields } from './ExplanationPreferencesFields';
import {
  EXPLANATION_STYLES,
  explanationExclusion,
  explanationModel,
  explanationPreviewRequest,
  toggleFileOverrides,
  type ExplanationFile,
  type ExplanationPreviewRequest,
  type ExplanationOptions,
  type ExplanationSetup,
  type ExplanationSetupUpdate,
} from '../lib/explanation-options';
import { fileExtension } from '../lib/file-kinds';
import { modelLabel, PROVIDERS } from '../lib/models';
import { effortLabels } from '../lib/effort';
import type { GenerateReviewRequest } from '../lib/types';
import { shapeChoiceChanges } from '../lib/explanation-shape';
import { changeSummary, defaultedText, regenerateChanges, setupSubmitLabel } from '../lib/explanation-regenerate';

const ExplanationFilePreview = lazy(() => import('./ExplanationFilePreview'));

/**
 * How the setup opens for an explanation that exists; each reads Regenerate and says what changes
 * (lib/explanation-regenerate.ts). `shape`: "Change" on its shape line, with Shape focused. `settings`: "Regenerate
 * with different settings…", on the explanation's own settings. `regenerate`: an out-of-date notice's Regenerate,
 * following the repository's new choices.
 */
export type ExplanationSetupFocus = 'shape' | 'settings' | 'regenerate';
/**
 * How a start asks for the setup: a setup focus, or `update`, the stale banner's Refresh, which opens it as a plain
 * start and keeps the sections whose code did not change (lib/explanation-reuse.ts).
 */
export type ExplanationStartFocus = ExplanationSetupFocus | 'update';

function FileCheckbox({
  checked,
  mixed,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  mixed?: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!mixed;
  }, [mixed]);
  return (
    <input ref={ref} disabled={disabled} type="checkbox" checked={checked} aria-label={label} onChange={onChange} />
  );
}
function FileTree({
  files,
  options,
  onChange,
  query,
  preview,
  onPreview,
}: {
  files: ExplanationFile[];
  options: ExplanationOptions;
  onChange: (options: ExplanationOptions) => void;
  query: string;
  preview?: ExplanationFile;
  onPreview?: (file: ExplanationFile) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const openByDefault = files.length <= 60;
  const matching = useMemo(
    () => files.filter((file) => file.displayPath.toLowerCase().includes(query.toLowerCase())),
    [files, query]
  );
  const rows = useMemo(() => {
    type Row = { id: string; label: string; depth: number; files: ExplanationFile[]; file?: ExplanationFile };
    const result: Row[] = [];
    const groups = new Map<string, ExplanationFile[]>();
    for (const file of matching) {
      const group = groups.get(file.group) ?? [];
      group.push(file);
      groups.set(file.group, group);
    }
    function walk(groupFiles: ExplanationFile[], group: string, prefix: string, depth: number) {
      const children = new Map<string, ExplanationFile[]>();
      for (const file of groupFiles) {
        const name = file.displayPath.slice(prefix.length).split('/')[0];
        const child = children.get(name) ?? [];
        child.push(file);
        children.set(name, child);
      }
      for (const [name, items] of [...children].sort(([a], [b]) => a.localeCompare(b))) {
        const path = prefix + name,
          folder = items.some((f) => f.displayPath !== path),
          id = JSON.stringify([group, path]);
        result.push({ id, label: name, depth, files: items, file: folder ? undefined : items[0] });
        if (folder && (expanded.has(id) !== openByDefault || query)) walk(items, group, path + '/', depth + 1);
      }
    }
    for (const [group, groupFiles] of groups) {
      result.push({ id: group, label: group, depth: 0, files: groupFiles });
      walk(groupFiles, group, '', 1);
    }
    return result;
  }, [matching, expanded, query, openByDefault]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 34,
    overscan: 10,
  });
  function toggleFiles(items: ExplanationFile[], single: boolean) {
    onChange({ ...options, fileOverrides: toggleFileOverrides(items, options, single) });
  }
  return (
    <div ref={scroll} className="explanation-file-tree" role="group" aria-label="Files to include">
      {!rows.length ? (
        <p className="explanation-file-empty">No files match this path.</p>
      ) : (
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index],
              open = !!query || expanded.has(row.id) !== openByDefault,
              file = row.file,
              included = row.files.filter((f) => !explanationExclusion(f, options)).length;
            return (
              <div
                className="explanation-file-row"
                data-previewing={!!file && preview === file}
                key={row.id}
                style={{
                  position: 'absolute',
                  top: item.start,
                  height: item.size,
                  width: '100%',
                  paddingInlineStart: Math.min(row.depth, 5) * 12 + 4,
                }}
              >
                {!row.file && row.depth > 0 ? (
                  <button
                    type="button"
                    className="explanation-folder-toggle"
                    disabled={!!query}
                    aria-expanded={open}
                    aria-label={`${open ? 'Collapse' : 'Expand'} ${row.label}`}
                    onClick={() =>
                      setExpanded((previous) => {
                        const next = new Set(previous);
                        if (next.has(row.id)) next.delete(row.id);
                        else next.add(row.id);
                        return next;
                      })
                    }
                  >
                    {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                ) : (
                  <span className="explanation-folder-spacer" />
                )}
                <FileCheckbox
                  disabled={file?.unreadable}
                  checked={included === row.files.length}
                  mixed={included > 0 && included < row.files.length}
                  label={`Include ${row.file?.displayPath ?? row.label}`}
                  onChange={() => toggleFiles(row.files, !!row.file)}
                />
                {row.file ? <FileTypeIcon filePath={row.file.displayPath} /> : <Folder size={14} aria-hidden="true" />}
                <button
                  type="button"
                  className={`explanation-file-name${included ? '' : ' excluded'}`}
                  disabled={file?.unreadable}
                  title={row.file?.displayPath ?? row.label}
                  onClick={() => toggleFiles(row.files, !!row.file)}
                >
                  {row.label}
                </button>
                <span
                  className="explanation-file-reason"
                  title={row.file ? explanationExclusion(row.file, options) : undefined}
                >
                  {row.file ? (
                    explanationExclusion(row.file, options) ? (
                      options.fileOverrides[row.file.path] === false ? (
                        'Excluded'
                      ) : row.file.privacy ? (
                        'Privacy'
                      ) : options.fileOverrides[row.file.path] === undefined &&
                        options.hiddenExtensions.includes(fileExtension(row.file.displayPath)) ? (
                        'Extension'
                      ) : options.excludeGenerated && row.file.kinds.generated.value ? (
                        'Generated'
                      ) : (
                        'Test'
                      )
                    ) : options.fileOverrides[row.file.path] === true ? (
                      'Included by you'
                    ) : (
                      <DiffStats additions={row.file.additions} deletions={row.file.deletions} />
                    )
                  ) : (
                    `${included}/${row.files.length}`
                  )}
                </span>
                {onPreview && file && !file.privacy && !file.unreadable && (
                  <button
                    type="button"
                    className="explanation-preview-toggle"
                    aria-label={`Preview diff for ${file.displayPath}`}
                    aria-pressed={preview === file}
                    title="Preview diff"
                    onClick={() => onPreview(file)}
                  >
                    <Eye size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Local work (docs/local-work.md, item 7): untracked files that look like secrets, shown before anything is sent. Each
 * is left out until the reader includes it here or in Choose files.
 */
function PrivacyFiles({
  files,
  options,
  onChange,
}: {
  files: ExplanationFile[];
  options: ExplanationOptions;
  onChange: (options: ExplanationOptions) => void;
}) {
  const flagged = files.filter((file) => file.privacy);
  if (!flagged.length) return null;
  const left = flagged.filter((file) => explanationExclusion(file, options)).length;
  return (
    <section className="explanation-privacy" aria-labelledby="explanation-privacy-title">
      <h3 id="explanation-privacy-title">
        {left === flagged.length
          ? `${flagged.length.toLocaleString()} ${flagged.length === 1 ? 'file' : 'files'} left out for privacy`
          : `${left.toLocaleString()} of ${flagged.length.toLocaleString()} flagged files left out for privacy`}
      </h3>
      <p className="explanation-setup-note">
        Files that look like secrets are not sent to the model or read as context. Include one only if it holds nothing
        private.
      </p>
      <ul>
        {flagged.map((file) => {
          const included = !explanationExclusion(file, options);
          return (
            <li key={file.path}>
              <label>
                <input
                  type="checkbox"
                  checked={included}
                  disabled={file.unreadable}
                  aria-label={`Include ${file.displayPath}`}
                  onChange={() =>
                    onChange({ ...options, fileOverrides: { ...options.fileOverrides, [file.path]: !included } })
                  }
                />
                <FileTypeIcon filePath={file.displayPath} />
                <span className="explanation-privacy-path" title={file.displayPath}>
                  {file.displayPath}
                </span>
              </label>
              <span className="explanation-privacy-reason">{included ? 'Included by you' : file.privacy}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A setup in the dialog. `updated` marks one that GitHub replaced after it showed from saved data. `before`: for an
 * existing explanation, the settings it was written with, which the change summary compares against.
 */
type SetupEntry = ExplanationSetup & { updated?: boolean; before?: ExplanationOptions };
/** Show the loading state only when options take longer than this, so a saved answer never flashes it. */
const LOADING_DELAY_MS = 150;
/** A newer setup keeps the reader's choices: style, filters, and file choices for files that still exist. */
function updatedSetup(entry: SetupEntry, next: ExplanationSetup): SetupEntry {
  const paths = new Set(next.files.map((file) => file.path));
  return {
    ...next,
    options: {
      ...entry.options,
      fileOverrides: Object.fromEntries(
        Object.entries(entry.options.fileOverrides).filter(([path]) => paths.has(path))
      ),
    },
    restored: entry.restored,
    written: entry.written,
    defaulted: entry.defaulted,
    writtenShape: entry.writtenShape,
    before: entry.before,
    updated: true,
  };
}
/**
 * The explanation setup: style, model, filters, files and Remember, then Generate. The dialog wraps it; the empty
 * Explanation tab shows it inline (`inline`), with no Cancel and no heading of its own.
 */
export function ExplanationSetupForm({
  requests,
  onGenerate,
  onDone,
  onCancel,
  onStateChange,
  heading,
  inline = false,
  focus,
}: {
  /** The option to focus once the setup loads; inline, the folded Options open for it. */
  focus?: ExplanationSetupFocus;
  requests: GenerateReviewRequest[];
  onGenerate: (request: GenerateReviewRequest) => Promise<void>;
  /** Every explanation started. */
  onDone?: () => void;
  /** Shows Cancel. `started` is whether any explanation started. */
  onCancel?: (started: boolean) => void;
  onStateChange?: (state: { busy: boolean; started: boolean }) => void;
  /** The dialog's title and description, given the first setup's title once it loads. */
  heading?: (title: string | undefined) => ReactNode;
  inline?: boolean;
}) {
  const [setups, setSetups] = useState<SetupEntry[]>([]);
  const [error, setError] = useState('');
  const [slow, setSlow] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState(0);
  const [remember, setRemember] = useState(false);
  const [useDefaults, setUseDefaults] = useState(requests.length > 1);
  const [common, setCommon] = useState<ExplanationOptions>();
  // Local work lists its files at once: what is sent is the point of the dialog (docs/local-work.md, item 7).
  const local = requests.length === 1 ? requests[0].localWork : undefined;
  // Opened for an existing explanation: Generate reads Regenerate, with a line that says what changes. Local work keeps
  // its Update, which reuses the sections whose code did not change.
  const regenerate = !!focus && requests.length === 1 && !local;
  const previewBack = useRef<HTMLButtonElement>(null);
  const fileSearch = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ file: ExplanationFile; request: ExplanationPreviewRequest }>();
  // Inline, on the empty Explanation tab, the choices fold under Options (#690): one Generate explanation leads, with
  // the repository's defaults. Local work opens them, because choosing the files is the point there.
  const [optionsOpen, setOptionsOpen] = useState(!!local);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(new Set<number>());
  const generating = useRef(false);
  const [completed, setCompleted] = useState(0);
  // Explanations whose model the reader chose here (#573), by index, or "common" for the shared options. Only a choice
  // made here is saved by "Remember"; a model that came from saved data is used but not pinned.
  const [modelChosen, setModelChosen] = useState<Set<number | 'common'>>(new Set());
  // Shape (lib/explanation-shape.ts) belongs to one explanation, so only a single setup offers it.
  const shapeId = useId();
  const focused = useRef(false);
  useEffect(() => {
    const lifetime = new AbortController();
    setError('');
    setSetups([]);
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), LOADING_DELAY_MS);
    // Setups from saved data show at once. GitHub's answer for them arrives later, possibly before the batch ends.
    let loaded = false;
    const result: ExplanationSetup[] = [];
    const early = new Map<string, ExplanationSetupUpdate>();
    function apply({ updateId, setup: next, error: failure }: ExplanationSetupUpdate) {
      const entry = result.find((value) => value.updateId === updateId);
      if (!entry) return;
      if (failure) setError(`${entry.title}: ${failure}`);
      if (next)
        setSetups((previous) =>
          previous.map((value) => (value.updateId === updateId ? updatedSetup(value, next) : value))
        );
    }
    const unsubscribe = window.electronAPI.onExplanationSetupUpdate?.((update) => {
      if (lifetime.signal.aborted) return;
      if (loaded) apply(update);
      else early.set(update.updateId, update);
    });
    void (async () => {
      // At most two inventories at once; all reads use the existing backend caches.
      for (let i = 0; i < requests.length; i += 2) {
        if (lifetime.signal.aborted) return;
        const batch = await Promise.all(
          requests.slice(i, i + 2).map((request) => window.electronAPI.getExplanationSetup(request))
        );
        result.push(...batch);
      }
      if (!lifetime.signal.aborted) {
        clearTimeout(timer);
        loaded = true;
        // An existing explanation: "Regenerate with different settings…" opens on its own settings.
        const entries: SetupEntry[] = result.map((entry) =>
          regenerate
            ? {
                ...entry,
                options: (focus === 'settings' && entry.written) || entry.options,
                before: entry.written ?? entry.options,
              }
            : entry
        );
        result.splice(0, result.length, ...entries);
        setSetups(entries);
        setCommon(result.at(0)?.options);
        early.forEach(apply);
      }
    })().catch((e: unknown) => {
      if (!lifetime.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      lifetime.abort();
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [requests, retry]);
  const setup = setups.at(selected);
  // A revalidation replaces the file objects. Close a stale preview even if the new revision has the same path.
  const activeFile = preview && setup?.files.includes(preview.file) ? preview.file : undefined;
  const previewRequest = activeFile && preview?.request;
  useEffect(() => {
    if (activeFile) previewBack.current?.focus();
  }, [activeFile]);
  function closePreview() {
    setPreview(undefined);
    // On narrow layouts the tree is hidden until the preview closes.
    requestAnimationFrame(() => fileSearch.current?.focus());
  }
  function showPreview(file: ExplanationFile) {
    const request = setup && explanationPreviewRequest(setup, file, requests[selected]?.localWork);
    if (request) setPreview({ file, request });
  }
  const options = setup
    ? requests.length > 1 && !useDefaults && common
      ? { ...common, fileOverrides: setup.options.fileOverrides }
      : setup.options
    : undefined;
  const extensions = useMemo(
    () =>
      [
        ...new Set([
          ...(setup?.files.map((file) => fileExtension(file.displayPath)) ?? []),
          ...(options?.hiddenExtensions ?? []),
        ]),
      ].sort(),
    [setup, options?.hiddenExtensions]
  );
  const resolvedOptions = useCallback(
    (entry: SetupEntry) =>
      requests.length > 1 && !useDefaults && common
        ? { ...common, fileOverrides: entry.options.fileOverrides }
        : entry.options,
    [requests.length, useDefaults, common]
  );
  function change(value: ExplanationOptions) {
    const shared = requests.length > 1 && !useDefaults;
    if (
      options &&
      (value.provider !== options.provider || value.model !== options.model || value.effort !== options.effort)
    )
      setModelChosen((previous) => new Set(previous).add(shared ? 'common' : selected));
    if (shared) setCommon(value);
    setSetups((previous) =>
      previous.map((entry, index) =>
        index === selected
          ? {
              ...entry,
              options:
                requests.length > 1 && !useDefaults ? { ...entry.options, fileOverrides: value.fileOverrides } : value,
            }
          : entry
      )
    );
  }
  const shapeOffered = requests.length === 1;
  // A choice that writes the explanation differently from how it was written makes it out of date: Generate reads
  // Regenerate. The same shape, or Detect on a detected explanation, is no change.
  const shapeChanged =
    shapeOffered && !!setup?.writtenShape && !!options && shapeChoiceChanges(setup.writtenShape, options.shape);
  // "Change" on the shape line: Shape takes focus once the setup shows, after the dialog's own initial focus.
  useEffect(() => {
    if (focus === 'settings' && inline && setup) setOptionsOpen(true);
    if (focus !== 'shape' || focused.current || !setup || !shapeOffered) return;
    focused.current = true;
    if (inline) setOptionsOpen(true);
    const frame = requestAnimationFrame(() => document.getElementById(shapeId)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focus, setup, shapeOffered]);
  const invalid = setups.some((entry, index) => {
    if (started.current.has(index)) return false;
    const value = resolvedOptions(entry);
    return (
      (value.style === 'custom' && !value.customInstructions.trim()) ||
      !entry.files.some((file) => !explanationExclusion(file, value))
    );
  });
  async function generate() {
    if (generating.current || invalid || !setups.length) return;
    generating.current = true;
    setBusy(true);
    // Reported at once, not after a render, so the dialog blocks Escape in the same frame.
    onStateChange?.({ busy: true, started: started.current.size > 0 });
    setError('');
    const failures: string[] = [];
    for (const [index, entry] of setups.entries()) {
      if (started.current.has(index)) continue;
      try {
        const request = requests[index];
        await onGenerate({
          ...request,
          // Local work: generation refuses a worktree that moved since these files were listed.
          ...(request.localWork && entry.localState
            ? { localWork: { ...request.localWork, state: entry.localState } }
            : {}),
          explanationOptions: resolvedOptions(entry),
          rememberExplanationOptions: remember,
          explanationModelChosen:
            request.explanationModelChosen || modelChosen.has(requests.length > 1 && !useDefaults ? 'common' : index),
        });
        started.current.add(index);
        setCompleted(started.current.size);
      } catch (e) {
        failures.push(`${entry.title}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    generating.current = false;
    setBusy(false);
    onStateChange?.({ busy: false, started: started.current.size > 0 });
    if (!failures.length) onDone?.();
    else setError(failures.join('\n'));
  }
  // Check the model selected in this form, which can differ from the workspace default.
  const selectedModel = options && requests.length === 1 ? explanationModel(options, requests[0]) : undefined;
  const tool = selectedModel?.provider;
  const { status, retry: retryTool } = useProviderStatus(tool, !!tool);
  const missingTool = tool && status === 'missing';
  const scope = useMemo(() => {
    const totals = { included: 0, total: 0, additions: 0, deletions: 0, selected: 0 };
    for (const entry of setups) {
      const settings = resolvedOptions(entry);
      for (const file of entry.files) {
        totals.total++;
        if (explanationExclusion(file, settings)) continue;
        totals.included++;
        if (entry === setup) {
          totals.selected++;
          totals.additions += file.additions;
          totals.deletions += file.deletions;
        }
      }
    }
    return totals;
  }, [setups, setup, resolvedOptions]);
  const footer = (
    <div className="explanation-setup-footer">
      {/* Inline, the page already names the repository. */}
      {(!inline || completed > 0) && (
        <span>
          {completed > 0
            ? `${completed} of ${requests.length} started`
            : `${scope.included.toLocaleString()} of ${scope.total.toLocaleString()} files`}
          {!completed &&
            selectedModel &&
            ` · ${modelLabel(selectedModel.provider, selectedModel.model)} · ${effortLabels[selectedModel.effort]}`}
        </span>
      )}
      {onCancel && (
        <Button variant="outline" disabled={busy} onClick={() => onCancel(started.current.size > 0)}>
          Cancel
        </Button>
      )}
      {tool && (missingTool || status === 'failed') && (
        <span role="status">
          {missingTool
            ? `${PROVIDERS[tool].label} was not found. Install it or select another model.`
            : 'Could not check the AI tool.'}{' '}
          <button type="button" className="workbench-help-link" onClick={retryTool}>
            Check again
          </button>
        </span>
      )}
      <Button disabled={busy || invalid || !!missingTool} onClick={() => void generate()}>
        {setupSubmitLabel({ busy, completed, regenerate: regenerate || shapeChanged, local, count: requests.length })}
      </Button>
    </div>
  );
  // What Regenerate changes against the explanation's settings, or that the same settings write a fresh version.
  const summary =
    regenerate && setup?.before && options
      ? changeSummary(
          regenerateChanges({
            before: setup.before,
            after: options,
            writtenShape: setup.writtenShape,
            files: setup.files,
            reviewModel: requests[0],
          })
        )
      : '';
  const summaryLine = summary && (
    <p className="explanation-regenerate-summary" role="status" data-regenerate-summary>
      {summary}
    </p>
  );
  // What Generate explanation will use, in one line under it: the style, the model and effort, the files, and where
  // the work shows. An explanation does not count against the daily briefing limit (Help, "Daily briefing limit").
  const plan = (() => {
    if (!setup || !options) return '';
    const { provider, model, effort } = explanationModel(options, requests[selected] ?? requests[0]);
    const name = modelLabel(provider, model);
    const style = EXPLANATION_STYLES.find((value) => value.value === options.style)?.label ?? options.style;
    const included = scope.selected;
    return `${style} · ${PROVIDERS[provider].label} · ${name}, ${effortLabels[effort].toLowerCase()} effort · ${included.toLocaleString()} of ${setup.files.length.toLocaleString()} files. Runs on your AI tool and shows in Activity; it does not use the daily briefing limit.`;
  })();
  // Inline, the choices sit under one Options disclosure; in the dialog they show as before.
  const Options = inline ? 'details' : Fragment;
  const optionsProps = inline
    ? {
        className: 'explanation-options',
        open: optionsOpen,
        onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => setOptionsOpen(event.currentTarget.open),
        'data-explanation-options': '',
      }
    : {};
  return (
    <>
      {heading?.(setup ? `${setup.repository.replace(/^local:/, '')} · ${setup.title}` : undefined)}
      {!setups.length ? (
        error ? (
          <div role="alert">
            <p>{error}</p>
            <Button onClick={() => setRetry((n) => n + 1)}>Retry loading files</Button>
          </div>
        ) : slow ? (
          <LoadingState title="Preparing explanation options…" description="Reading the changed-file inventory." />
        ) : (
          <div className="explanation-setup-pending" aria-busy="true" />
        )
      ) : (
        <>
          {inline && (
            <div className="explanation-quick-start" data-explanation-quick-start>
              {footer}
              {summaryLine}
              {plan && (
                <p className="explanation-setup-plan" data-explanation-plan>
                  {plan}
                </p>
              )}
            </div>
          )}
          <div className="explanation-setup-body">
            {requests.length > 1 && (
              <div className="explanation-bulk-options">
                <label>
                  <input
                    type="checkbox"
                    checked={useDefaults}
                    disabled={busy || completed > 0}
                    onChange={(event) => setUseDefaults(event.target.checked)}
                  />
                  Use each repository’s saved settings
                </label>
                <SearchableSelect
                  label="Explanation target"
                  value={String(selected)}
                  onValueChange={(value) => {
                    setPreview(undefined);
                    setSelected(Number(value));
                    setQuery('');
                  }}
                  options={setups.map((entry, index) => ({ value: String(index), label: entry.title }))}
                />
              </div>
            )}
            {setup && options && (
              <fieldset disabled={busy || started.current.has(selected)} className="explanation-setup-fields">
                {setup.updated && (
                  <p className="explanation-setup-note explanation-setup-updated" role="status">
                    Updated for the latest push.
                  </p>
                )}
                {setup.restored && (
                  <p className="explanation-setup-note">
                    Using this explanation’s previous choices. New files follow these filters.
                  </p>
                )}
                {regenerate && setup.defaulted && (
                  <p className="explanation-setup-note explanation-setup-defaulted" data-setup-defaulted>
                    {defaultedText(setup.defaulted)}
                  </p>
                )}
                <PrivacyFiles files={setup.files} options={options} onChange={change} />
                <Options {...optionsProps}>
                  {inline && (
                    <summary>
                      <ChevronRight size={14} aria-hidden="true" className="explanation-options-chevron" />
                      Options<span>Style, shape, model, files and what to leave out</span>
                    </summary>
                  )}
                  <div className="explanation-split" data-preview={!!previewRequest}>
                    <section
                      className="explanation-settings"
                      hidden={!!previewRequest}
                      aria-label="Explanation settings"
                    >
                      <fieldset disabled={requests.length > 1 && useDefaults}>
                        <ExplanationPreferencesFields
                          split
                          value={options}
                          focusedSections
                          reviewModel={requests[selected] ?? requests[0]}
                          onChange={(value) =>
                            change({ ...value, fileOverrides: options.fileOverrides, shape: options.shape })
                          }
                          shape={
                            shapeOffered
                              ? {
                                  id: shapeId,
                                  value: options.shape,
                                  onChange: (shape) => {
                                    const next = { ...options };
                                    if (shape) next.shape = shape;
                                    else delete next.shape;
                                    change(next);
                                  },
                                  // Changing it makes the explanation out of date: Generate reads Regenerate.
                                  note: shapeChanged && (
                                    <p role="status" className="explanation-setup-note explanation-shape-outdated">
                                      The explanation was written with another shape. Regenerate to write it with this
                                      one.
                                    </p>
                                  ),
                                }
                              : undefined
                          }
                        />
                      </fieldset>
                      {requests.length > 1 && !useDefaults && (
                        <p className="explanation-setup-note">
                          Style, model and filters apply to all selected explanations. File choices apply to the
                          selected PR or stack.
                        </p>
                      )}
                      <label className="explanation-remember">
                        <input
                          type="checkbox"
                          checked={remember}
                          onChange={(event) => setRemember(event.target.checked)}
                        />
                        Remember for {requests.length > 1 ? 'these repositories' : 'this repository'}
                      </label>
                      {remember && (
                        <p className="explanation-setup-note">
                          Saves the style, model and filters when generation starts. Shape and individual file choices
                          stay with this explanation.
                        </p>
                      )}
                    </section>
                    <section className="explanation-file-picker" aria-label="File selection">
                      <div className="explanation-files-disclosure">
                        Files
                        <span>
                          {scope.selected.toLocaleString()} of {setup.files.length.toLocaleString()} included
                        </span>
                        <DiffStats additions={scope.additions} deletions={scope.deletions} />
                      </div>
                      <ExplanationFileRules
                        compact
                        value={options}
                        disabled={requests.length > 1 && useDefaults}
                        onChange={(value) => change({ ...options, ...value })}
                      />
                      <div className="explanation-file-search">
                        <Search size={15} aria-hidden="true" />
                        <input
                          ref={fileSearch}
                          aria-label="Find explanation files"
                          placeholder="Find a file or folder…"
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                        />
                      </div>
                      <div className="explanation-extension-tags" role="group" aria-label="Hide file extensions">
                        <span>Hide extensions</span>
                        {extensions.map((extension) => (
                          <button
                            type="button"
                            key={extension}
                            aria-pressed={options.hiddenExtensions.includes(extension)}
                            onClick={() =>
                              change({
                                ...options,
                                hiddenExtensions: options.hiddenExtensions.includes(extension)
                                  ? options.hiddenExtensions.filter((e) => e !== extension)
                                  : [...options.hiddenExtensions, extension],
                              })
                            }
                          >
                            {extension || 'No extension'}
                            {options.hiddenExtensions.includes(extension) && <X size={12} aria-hidden="true" />}
                          </button>
                        ))}
                      </div>
                      <FileTree
                        key={selected}
                        files={setup.files}
                        options={options}
                        query={query}
                        onChange={change}
                        preview={activeFile}
                        onPreview={setup.previewSources?.length ? showPreview : undefined}
                      />
                      <div className="explanation-file-actions">
                        <button
                          type="button"
                          onClick={() =>
                            change({
                              ...options,
                              // Files left out for privacy are included one by one, never in bulk.
                              fileOverrides: Object.fromEntries(
                                setup.files.map((file) => [
                                  file.path,
                                  file.privacy || file.unreadable ? options.fileOverrides[file.path] : true,
                                ])
                              ),
                            })
                          }
                        >
                          Include all
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            change({
                              ...options,
                              fileOverrides: Object.fromEntries(setup.files.map((file) => [file.path, false])),
                            })
                          }
                        >
                          Exclude all
                        </button>
                        <button
                          type="button"
                          title="Clear manual choices and keep filters"
                          disabled={!Object.keys(options.fileOverrides).length}
                          onClick={() => change({ ...options, fileOverrides: {} })}
                        >
                          Reset file choices
                        </button>
                      </div>
                      <p className="explanation-setup-note">
                        Explicit file choices override filters. Excluded files may still be consulted as supporting
                        context{setup.files.some((file) => file.privacy) ? ', except files left out for privacy' : ''}.
                      </p>
                    </section>
                    {previewRequest && activeFile && (
                      <section className="explanation-preview" aria-label="Diff preview">
                        <div className="explanation-preview-bar">
                          <button type="button" ref={previewBack} onClick={closePreview}>
                            <ArrowLeft size={14} /> Settings
                          </button>
                          <strong title={activeFile.displayPath}>{activeFile.displayPath}</strong>
                          <label>
                            <input
                              type="checkbox"
                              checked={!explanationExclusion(activeFile, options)}
                              onChange={() =>
                                change({ ...options, fileOverrides: toggleFileOverrides([activeFile], options) })
                              }
                            />
                            Include
                          </label>
                        </div>
                        <Suspense fallback={<p role="status">Loading diff…</p>}>
                          <ExplanationFilePreview key={activeFile.path} request={previewRequest} />
                        </Suspense>
                      </section>
                    )}
                  </div>
                </Options>
                {invalid && (
                  <p role="status" className="explanation-setup-note">
                    Include at least one file per explanation and add instructions for Custom style.
                  </p>
                )}
              </fieldset>
            )}
            {error && (
              <p className="explanation-setup-error" role="alert">
                {error}
              </p>
            )}
          </div>
          {!inline && summaryLine}
          {!inline && footer}
        </>
      )}
    </>
  );
}

export function ExplanationSetupDialog({
  requests,
  onGenerate,
  onClose,
  focus,
}: {
  requests: GenerateReviewRequest[];
  onGenerate: (request: GenerateReviewRequest) => Promise<void>;
  onClose: (started: boolean) => void;
  /** The option to focus when the dialog opens: "Change" on an explanation's shape line focuses Shape. */
  focus?: ExplanationSetupFocus;
}) {
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  const started = useRef(false);
  const local = requests.length === 1 ? requests[0].localWork : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busyNow.current) onClose(started.current);
      }}
    >
      <DialogContent className="explanation-setup-dialog" showCloseButton={!busy}>
        <ExplanationSetupForm
          requests={requests}
          focus={focus}
          onGenerate={onGenerate}
          onDone={() => onClose(true)}
          onCancel={onClose}
          onStateChange={(state) => {
            started.current = state.started;
            busyNow.current = state.busy;
            setBusy(state.busy);
          }}
          heading={(title) => (
            <DialogHeader>
              <DialogTitle>
                <BookOpen size={17} aria-hidden="true" />
                {focus && requests.length === 1 && !local
                  ? 'Regenerate explanation'
                  : local
                    ? local.update
                      ? 'Update explanation'
                      : 'Explain local work'
                    : requests.length > 1
                      ? 'Generate explanations'
                      : 'Generate explanation'}
              </DialogTitle>
              <DialogDescription>{title ?? 'Choose the depth and files for this explanation.'}</DialogDescription>
            </DialogHeader>
          )}
        />
      </DialogContent>
    </Dialog>
  );
}
