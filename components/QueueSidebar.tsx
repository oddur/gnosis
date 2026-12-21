import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import type { WorkspaceTarget } from '../lib/workspace-tabs';
import {
  cloneElement,
  type ReactElement,
  type ComponentProps,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent,
} from 'react';
import { useKeyboardShortcuts } from '../lib/use-keyboard-shortcuts';
import { Popover } from 'radix-ui';
import { Bookmark, ChevronRight, Laptop, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import {
  SIDEBAR_LAYOUT_KEY,
  localWorkShown,
  parseSidebarLayout,
  serializeSidebarLayout,
  sidebarCollapsed,
  sidebarMode,
  withSectionToggled,
  withSidebarCollapsed,
  withSubjectReset,
  type SidebarLayout,
  type SidebarPage,
  type SidebarSection,
} from '../lib/sidebar-layout';
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from './ui/tooltip';
import { TitlebarPortal } from './AppTitlebar';
import { isMac } from '../lib/platform';

function restore(): SidebarLayout {
  try {
    return parseSidebarLayout(localStorage.getItem(SIDEBAR_LAYOUT_KEY));
  } catch {
    return parseSidebarLayout(null);
  }
}
function Group({
  name,
  label,
  open,
  current,
  toggle,
  action,
  children,
}: {
  name: SidebarSection;
  label: string;
  open: boolean;
  current?: string;
  toggle: () => void;
  /** A control at the end of the heading, such as Local work's Refresh. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={`sidebar-group sidebar-group-${name}`}>
      <div className="sidebar-group-heading">
        <button className="sidebar-group-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
          <span>{label}</span>
          <ChevronRight size={12} aria-hidden="true" />
          {!open && current && (
            <span className="sidebar-current" title={current}>
              {current}
            </span>
          )}
        </button>
        {action}
      </div>
      <div id={id} className="sidebar-group-items" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/** The same destination label is available on hover and keyboard focus. */
export function SidebarDestination({
  children,
  destination,
}: {
  children: ReactElement<ComponentProps<'button'>>;
  destination?: WorkspaceTarget;
}) {
  const tabs = useWorkspaceNavigation();
  const label = children.props['aria-label'];
  const detail = children.props.title;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {cloneElement(children, {
          title: undefined,
          onClick: (event) => {
            if (destination && tabs && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              tabs.open(destination, !event.shiftKey, typeof label === 'string' ? label : undefined);
            } else children.props.onClick?.(event);
          },
          onAuxClick: (event) => {
            if (event.button === 1 && destination && tabs) {
              event.preventDefault();
              tabs.open(destination, true, typeof label === 'string' ? label : undefined);
            } else children.props.onAuxClick?.(event);
          },
        })}
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="sidebar-destination-tooltip">
        <strong>{label}</strong>
        {detail && detail !== label && <span>{detail}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/** Outside the overlay's own element, what belongs to it: the toggle, and the menus and pickers it opens. */
const OVERLAY_KEEPERS =
  '.app-titlebar-sidebar-toggle, [data-radix-popper-content-wrapper], [role="menu"], [role="dialog"], [role="alertdialog"], .sidebar-popup';

/** The visible destination in `root` to focus: the current one, else the first. */
function focusDestination(
  root: HTMLElement | null | undefined,
  selector = '[data-sidebar-destination], .saved-view-link'
) {
  const shown = [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])].filter((element) =>
    element.checkVisibility()
  );
  // Local work with every repository collapsed has no destination: its first heading takes the keyboard.
  const fallback = shown.length
    ? undefined
    : [...(root?.querySelectorAll<HTMLElement>('.local-work-repo-heading') ?? [])].find((element) =>
        element.checkVisibility()
      );
  (shown.find((element) => element.getAttribute('aria-current') === 'page') ?? shown.at(0) ?? fallback)?.focus({
    preventScroll: true,
  });
}

/**
 * The workspace sidebar is part of the app frame, on queue pages and on subject pages alike (lib/sidebar-layout.ts).
 * Navigation layout is local UI state; opening or folding it never reloads the queue.
 */
export function QueueSidebar({
  page,
  reviews,
  local,
  localAction,
  localCurrent,
  onLocalOpenChange,
  views,
  tools,
  currentReview,
  currentView,
  currentTool,
}: {
  /** A queue page (lists, the Overview, tools) or a subject page (a PR, stack, worktree or saved review). */
  page: SidebarPage;
  reviews: ReactNode;
  /** Local work (docs/local-work.md), under Reviews. The rail lists it in a picker. */
  local?: ReactNode;
  localAction?: ReactNode;
  /** A worktree is the page on screen: the rail's Local work is the current destination. */
  localCurrent?: boolean;
  /** Whether the Local work list is on screen (lib/sidebar-layout.ts localWorkShown). Its status poll runs only then. */
  onLocalOpenChange?: (shown: boolean) => void;
  views?: ReactNode;
  tools: ReactNode;
  currentReview?: string;
  currentView?: string;
  currentTool?: string;
}) {
  const [layout, setLayout] = useState(restore);
  const latestLayout = useRef(layout);
  latestLayout.current = layout;
  const latestPage = useRef(page);
  latestPage.current = page;
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 850px)').matches);
  const toggle = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const mac = isMac();
  const shortcut = mac ? '⌘\\' : 'Ctrl+\\';
  const toggleFromKeyboard = (event: KeyboardEvent) => {
    if (event.repeat) return;
    if (sidebar.current?.contains(document.activeElement)) toggle.current?.focus();
    toggleSidebar();
  };
  useKeyboardShortcuts(
    {
      [mac ? 'cmd+\\' : 'ctrl+\\']: toggleFromKeyboard,
      s: event => {
        if (page !== 'queue' || !sidebar.current?.closest('.workbench-frame')?.querySelector('.queue-density')?.checkVisibility()) return false;
        toggleFromKeyboard(event);
      },
    },
    { scope: sidebar }
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [localOpen, setLocalOpen] = useState(false);
  const mode = sidebarMode(layout, page, narrow);
  const collapsed = mode === 'rail';
  const overlay = mode === 'overlay';
  const motion = useRef<{ animations: Animation[]; frame: number; pending: boolean | null }>({
    animations: [],
    frame: 0,
    pending: null,
  });
  function cancelMotion() {
    motion.current.animations.forEach((animation) => animation.cancel());
    cancelAnimationFrame(motion.current.frame);
    motion.current.animations = [];
    motion.current.pending = null;
  }
  useEffect(() => {
    cancelMotion();
    return cancelMotion;
  }, [narrow, page]);
  // An expanded subject sidebar lasts only while the reader stays on subject pages; it is never saved.
  if (page !== 'subject' && !layout.subjectCollapsed) setLayout(withSubjectReset(layout));
  useEffect(() => {
    const query = window.matchMedia('(max-width: 850px)');
    const update = () => {
      setNarrow(query.matches);
      setMobileOpen(false);
      setViewsOpen(false);
      setLocalOpen(false);
    };
    // A hidden workspace tab misses resizes; apply the current width when it is shown.
    setNarrow(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  function save(next: SidebarLayout) {
    latestLayout.current = next;
    setLayout(next);
    try {
      localStorage.setItem(SIDEBAR_LAYOUT_KEY, serializeSidebarLayout(next));
    } catch {
      /* Optional layout preference. */
    }
  }
  /** Over a subject page the expanded sidebar floats; this folds it back to the rail. */
  function closeOverlay() {
    cancelMotion();
    save(withSidebarCollapsed(latestLayout.current, 'subject', true));
  }
  function toggleSidebar() {
    if (narrow) {
      setMobileOpen((value) => !value);
      return;
    }
    const current = latestPage.current;
    const next = !(motion.current.pending ?? sidebarCollapsed(latestLayout.current, current));
    const nav = sidebar.current;
    const width = nav?.getBoundingClientRect().width ?? 232;
    cancelMotion();
    const apply = () => save(withSidebarCollapsed(latestLayout.current, current, next));
    // Opened over a subject, the panel takes focus, so the keyboard and Escape work in it at once.
    const opensOverlay = current === 'subject' && !next;
    const enter = () => {
      enterOverlay.current = opensOverlay;
    };
    // Folding the overlay is instant: animating its width in the page's flow would narrow the page as it went.
    if (!nav || (current === 'subject' && next) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      apply();
      enter();
      return;
    }
    motion.current.pending = next;
    const move = () => {
      motion.current.pending = null;
      apply();
      enter();
      motion.current.animations.push(
        nav.animate(
          [
            { width: `${width}px`, minWidth: `${width}px`, overflow: 'hidden' },
            { width: `${next ? 52 : 232}px`, minWidth: `${next ? 52 : 232}px`, overflow: 'hidden' },
          ],
          { duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
        )
      );
      motion.current.frame = requestAnimationFrame(() => {
        const contents = nav.querySelector('.sidebar-scroll');
        if (contents)
          motion.current.animations.push(
            contents.animate(
              [
                { opacity: 0.35, transform: 'translateX(-6px)' },
                { opacity: 1, transform: 'translateX(0)' },
              ],
              { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
            )
          );
      });
    };
    const contents = nav.querySelector('.sidebar-scroll');
    if (!contents) {
      move();
      return;
    }
    const fade = contents.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: 'forwards' });
    motion.current.animations.push(fade);
    void fade.finished
      .then(() => {
        fade.cancel();
        move();
      })
      .catch(() => {});
  }
  // Focus moves in once the expanded panel has rendered: the rail's buttons it replaces are gone by then.
  const enterOverlay = useRef(false);
  useLayoutEffect(() => {
    if (!overlay || !enterOverlay.current) return;
    enterOverlay.current = false;
    focusDestination(sidebar.current);
  }, [overlay]);
  // The overlay closes when the reader works on the page beside it. Menus and dialogs it opened keep it.
  useEffect(() => {
    if (!overlay) return;
    const pointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || sidebar.current?.contains(target)) return;
      if (target.closest(OVERLAY_KEEPERS)) return;
      closeOverlay();
    };
    document.addEventListener('pointerdown', pointer, true);
    return () => document.removeEventListener('pointerdown', pointer, true);
  }, [overlay]);
  function toggleSection(section: SidebarSection) {
    save(withSectionToggled(latestLayout.current, section));
  }
  /**
   * After a destination is chosen in a picker, the narrow popover or the overlay, they close. This runs as the click
   * bubbles, after the destination's own handler: closed in the capture phase, a real pointer click never reached a
   * Local work row's handler, so the worktree did not open.
   */
  function closeAfterNavigation(event: MouseEvent) {
    if ((event.target as HTMLElement).closest('[data-sidebar-destination], .saved-view-link')) {
      setMobileOpen(false);
      setViewsOpen(false);
      setLocalOpen(false);
      // Choosing a destination closes the overlay; the page it opens has its own layout.
      if (overlay) {
        refocus.current = true;
        closeOverlay();
      }
    }
  }
  // Folding the overlay replaces the chosen button with the rail's; focus follows to the current destination.
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current || overlay) return;
    refocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) focusDestination(sidebar.current);
  }, [overlay]);
  const localShown =
    !!local && localWorkShown(layout, mode, { navigation: mobileOpen, localWork: collapsed && localOpen });
  // A hidden workspace tab runs this cleanup, so its poll stops too.
  useEffect(() => {
    onLocalOpenChange?.(localShown);
    return () => onLocalOpenChange?.(false);
  }, [localShown]);
  const groups = (
    <>
      <Group
        name="reviews"
        label="Reviews"
        open={!layout.closed.includes('reviews')}
        current={currentReview}
        toggle={() => toggleSection('reviews')}
      >
        {reviews}
      </Group>
      {local && (
        <Group
          name="local"
          label="Local work"
          open={!layout.closed.includes('local')}
          toggle={() => toggleSection('local')}
          action={localAction}
        >
          {local}
        </Group>
      )}
      {views && (
        <Group
          name="views"
          label="Saved views"
          open={!layout.closed.includes('views')}
          current={currentView}
          toggle={() => toggleSection('views')}
        >
          {views}
        </Group>
      )}
      <Group
        name="tools"
        label="Tools"
        open={!layout.closed.includes('tools')}
        current={currentTool}
        toggle={() => toggleSection('tools')}
      >
        {tools}
      </Group>
    </>
  );
  /** A rail picker (Saved views, Local work): one named list beside the rail. */
  const picker = ({
    open,
    onOpenChange,
    name,
    className,
    icon,
    active,
    heading,
    focus,
    children,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    name: string;
    className: string;
    icon: ReactNode;
    active: boolean;
    heading?: ReactNode;
    focus: string;
    children: ReactNode;
  }) => (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger
            className={`sidebar-rail-trigger ${className}-trigger${active ? ' active' : ''}`}
            aria-label={name}
            aria-current={active ? 'page' : undefined}
          >
            {icon}
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="right">{name}</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          className={`sidebar-popup ${className}-popup`}
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
          aria-label={name}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            // Focus moves in on the next frame. If the reader has already moved focus, for example to a view's
            // menu button whose menu is open, leave it there: moving it would close that menu.
            const opener = document.activeElement;
            requestAnimationFrame(() => {
              if (document.activeElement !== opener && document.activeElement !== document.body) return;
              focusDestination(document.querySelector<HTMLElement>(`.${className}-popup`), focus);
            });
          }}
          onKeyDownCapture={(event) => {
            if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) {
              event.preventDefault();
              event.stopPropagation();
              onOpenChange(false);
            }
          }}
          onClick={closeAfterNavigation}
        >
          <div className="sidebar-popup-heading">
            <strong>{name}</strong>
            {heading}
          </div>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
  return (
    <TooltipProvider delayDuration={350}>
      {/* Over a subject page the expanded sidebar floats; this slot keeps the rail's width in the page's flow. */}
      <div className="workbench-sidebar-slot" data-mode={mode}>
        <nav
          ref={sidebar}
          className="workbench-sidebar"
          aria-label="Workspace"
          data-collapsed={collapsed}
          data-mode={mode}
          onClick={overlay ? closeAfterNavigation : undefined}
          onBlur={(event) => {
            // Tabbing out of the overlay closes it, so focus never sits under the panel. Its menus and pickers keep it.
            if (!overlay) return;
            const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
            if (!next || event.currentTarget.contains(next)) return;
            if (next.closest(OVERLAY_KEEPERS)) return;
            closeOverlay();
          }}
          onKeyDown={(event) => {
            if (!overlay || event.key !== 'Escape' || event.defaultPrevented) return;
            const target = event.target as Node;
            if (!event.currentTarget.contains(target) && target !== toggle.current) return;
            event.preventDefault();
            event.stopPropagation();
            closeOverlay();
            toggle.current?.focus();
          }}
        >
          <Popover.Root open={mobileOpen} onOpenChange={setMobileOpen} modal>
            {/* The toggle sits in the title bar row, before history and Back/Forward. */}
            <TitlebarPortal>
              <Popover.Anchor asChild>
                <span className="app-titlebar-sidebar-toggle">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        ref={toggle}
                        className="sidebar-toggle app-titlebar-button"
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-expanded={!collapsed || mobileOpen}
                        aria-keyshortcuts={mac ? 'Meta+\\' : 'Control+\\'}
                        onClick={toggleSidebar}
                      >
                        {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
                      </button>
                    </TooltipTrigger>
                    {/* Below the title bar row, clear of the macOS window buttons at its start. */}
                    <TooltipContent side="bottom" sideOffset={10} collisionPadding={8}>
                      {collapsed ? 'Expand sidebar' : 'Collapse sidebar'} <kbd>{shortcut}</kbd>
                    </TooltipContent>
                  </Tooltip>
                </span>
              </Popover.Anchor>
            </TitlebarPortal>
            <Popover.Portal>
              <Popover.Content
                className="sidebar-popup"
                side="bottom"
                align="start"
                sideOffset={8}
                collisionPadding={8}
                aria-label="Workspace navigation"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  toggle.current?.focus();
                }}
                onClick={closeAfterNavigation}
                onKeyDownCapture={(event) => {
                  if (event.key === '\\' && (mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat) setMobileOpen(false);
                    return;
                  }
                  if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) {
                    event.preventDefault();
                    event.stopPropagation();
                    setMobileOpen(false);
                  }
                }}
              >
                <div className="sidebar-popup-heading">
                  <strong>Workspace</strong>
                  <Popover.Close aria-label="Close sidebar">
                    <PanelLeftClose size={16} />
                  </Popover.Close>
                </div>
                {groups}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <div className="sidebar-scroll">
            {collapsed ? (
              <>
                <div className="sidebar-rail-items">{reviews}</div>
                {views &&
                  picker({
                    open: viewsOpen,
                    onOpenChange: setViewsOpen,
                    name: 'Saved views',
                    className: 'sidebar-views',
                    icon: <Bookmark size={16} aria-hidden="true" />,
                    active: !!currentView,
                    focus: '.saved-view-link',
                    children: views,
                  })}
                {local &&
                  picker({
                    open: localOpen,
                    onOpenChange: setLocalOpen,
                    name: 'Local work',
                    className: 'sidebar-local',
                    icon: <Laptop size={16} aria-hidden="true" />,
                    active: !!localCurrent,
                    heading: localAction,
                    focus: '[data-sidebar-destination], .local-work-link',
                    children: local,
                  })}
                <div className="sidebar-rail-items sidebar-rail-tools">{tools}</div>
              </>
            ) : (
              groups
            )}
          </div>
        </nav>
      </div>
    </TooltipProvider>
  );
}
