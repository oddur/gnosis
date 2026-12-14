import { createContext, useCallback, useContext, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { readSessionDraft } from '../lib/session-drafts';
import { ListChecks, MessageCircle, MessagesSquare, MessageSquare, X } from 'lucide-react';

type Panel = 'chat' | 'threads' | 'progress' | 'review';
type Details = { count?: number; blocked?: string; draftId?: string };
type Action = Details & { run: () => void };
type Actions = Partial<Record<Panel, Action>>;

interface Dock {
  // Before the first interaction, allow the reader to restore its session chat.
  panel: Panel | null | undefined;
  select: (next: Panel | null) => void;
  register: (key: Panel, action: Action) => () => void;
  lock: (busy: boolean) => void;
  preserve: RefObject<(() => void) | null>;
}

const DockContext = createContext<Dock | null>(null);
const ActionsContext = createContext<Actions>({});
export const useReviewDock = () => useContext(DockContext);

export function useRequiredDock() {
  const dock = useReviewDock();
  if (!dock) throw new Error('Review panels require a ReviewDockProvider');
  return dock;
}

// The panels keep their existing draft, resize and navigation owners. Only the visible
// panel and its available destinations are shared across the workspace.
export function ReviewDockProvider({ children }: { children: ReactNode }) {
  const [panel, setPanel] = useState<Panel | null>();
  const [actions, setActions] = useState<Actions>({});
  const locked = useRef(false);
  const preserve = useRef<(() => void) | null>(null);
  const select = useCallback((next: Panel | null) => {
    if (locked.current) return;
    preserve.current?.();
    setPanel(next);
  }, []);
  const register = useCallback((key: Panel, action: Action) => {
    setActions((current) => ({ ...current, [key]: action }));
    return () => setActions((current) => current[key] === action ? { ...current, [key]: undefined } : current);
  }, []);
  const dock = useMemo(() => ({
    panel, select, register, preserve, lock: (busy: boolean) => { locked.current = busy; },
  }), [panel, select, register]);
  return (
    <DockContext.Provider value={dock}>
      <ActionsContext.Provider value={actions}>{children}</ActionsContext.Provider>
    </DockContext.Provider>
  );
}

// Take the anchor before any entry point changes the space available to the reader.
export function useDockReader(reader: RefObject<{ preservePosition: () => void } | null>, active = true) {
  const dock = useReviewDock();
  useImperativeHandle(active ? dock?.preserve : null, () => () => reader.current?.preservePosition(), [reader]);
  return dock;
}

// Kept Changes tabs unregister on Activity suspension. The force-mounted Explanation
// tab registers only while active. Updating a callback alone never rerenders the dock.
export function useDockAction(key: Panel, enabled: boolean, run: () => void, { count, blocked, draftId }: Details = {}) {
  const register = useReviewDock()?.register;
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; });
  useLayoutEffect(() => {
    if (enabled && register) return register(key, { run: () => latest.current(), count, blocked, draftId });
  }, [register, key, enabled, count, blocked, draftId]);
}

// Keep the same target when switching panels. Radix passes its ref and dismissal handler through asChild.
export function DockClose({ className = '', ...props }: ComponentProps<'button'> & { 'aria-label': string }) {
  return (
    <button type="button" className={`review-dock-close ${className}`} {...props}>
      <X size={16} aria-hidden="true" />
    </button>
  );
}

const options = [
  ['chat', 'Chat', MessageCircle],
  ['threads', 'Threads', MessagesSquare],
  ['progress', 'Progress', ListChecks],
  ['review', 'Review', MessageSquare],
] as const;

export function DockTabs({ current, fallback, disabled }: { current: Panel; fallback?: ReactNode; disabled?: boolean }) {
  const actions = useContext(ActionsContext);
  if (!actions[current] || !options.some(([key]) => key !== current && actions[key])) return fallback ?? null;
  return (
    <div role="group" aria-label="Review panels" className="review-dock-tabs">
      {options.map(([key, label, Icon]) => {
        const action = actions[key];
        if (!action) return null;
        // Read only on a panel switch. Typing in the composer must not rerender the workspace.
        const draft = key !== current && action.draftId ? readSessionDraft(action.draftId) : undefined;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={key === current}
            data-dock-panel={key}
            title={action.blocked ?? label}
            disabled={disabled || !!action.blocked}
            onClick={() => { if (key !== current) action.run(); }}
          >
            <Icon size={14} aria-hidden="true" />
            {label}
            {!!action.count && <span>{action.count}</span>}
            {typeof draft === 'string' && !!draft.trim() && <i className="dock-draft" role="img" aria-label="Unsent draft" />}
          </button>
        );
      })}
    </div>
  );
}
