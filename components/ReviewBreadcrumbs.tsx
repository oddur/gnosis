import { WorkspaceIcon } from './WorkspaceIcon';
import { FileTypeIcon } from './FileTypeIcon';
import { SubjectIcon } from './SubjectIcon';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react';
import { Popover } from 'radix-ui';
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
  BreadcrumbEllipsis,
} from './ui/breadcrumb';
import { SearchableSelect } from './SearchableSelect';
import { useReviewTrail, type ReviewCrumb } from '../lib/review-breadcrumbs';
import { registerSettled } from '../lib/test-settled';

function Segment({ crumb, current = false }: { crumb: ReviewCrumb; current?: boolean }) {
  const picker = !!crumb.select && !!crumb.options?.length;
  return (
    <>
      {crumb.navigate ? (
        <BreadcrumbLink render={<button type="button" onClick={crumb.navigate} title={crumb.title ?? crumb.label} />}>
          {crumb.workspaceTab ? <WorkspaceIcon tab={crumb.workspaceTab} /> : crumb.filePath ? <FileTypeIcon filePath={crumb.filePath} /> : crumb.kind ? <SubjectIcon kind={crumb.kind} pr={crumb.pr} /> : null}{crumb.label}
        </BreadcrumbLink>
      ) : !picker ? (
        <BreadcrumbPage title={crumb.title ?? crumb.label} aria-current={current ? 'page' : undefined}>
          {crumb.workspaceTab ? <WorkspaceIcon tab={crumb.workspaceTab} /> : crumb.filePath ? <FileTypeIcon filePath={crumb.filePath} /> : crumb.kind ? <SubjectIcon kind={crumb.kind} pr={crumb.pr} /> : null}{crumb.label}
        </BreadcrumbPage>
      ) : null}
      {picker && (
        <SearchableSelect
          label={crumb.pickerLabel ?? `Choose ${crumb.id}`}
          value={crumb.value ?? ''}
          options={
            crumb.value && !crumb.options?.some((option) => option.value === crumb.value)
              ? [{ value: crumb.value, label: crumb.title ?? crumb.label, kind: crumb.kind, pr: crumb.pr, filePath: crumb.filePath, workspaceTab: crumb.workspaceTab }, ...(crumb.options ?? [])]
              : (crumb.options ?? [])
          }
          onValueChange={(value) => crumb.select?.(value)}
          triggerLabel={crumb.navigate ? '' : crumb.label}
          current={current}
          popupClassName="breadcrumb-options"
          className={crumb.navigate ? 'breadcrumb-picker breadcrumb-chevron' : 'breadcrumb-picker'}
        />
      )}
    </>
  );
}

/** A single-height location trail. Overflow keeps the origin and current content visible. */
export function ReviewBreadcrumbs({ base, scope, compact = false }: { base: ReviewCrumb[]; scope: string; compact?: boolean }) {
  const detail = useReviewTrail(scope);
  const crumbs = [...base, ...detail];
  const container = useRef<HTMLElement>(null);
  const measure = useRef<HTMLOListElement>(null);
  const [overflowing, setCollapsed] = useState(false);
  const collapsed = compact || overflowing;
  const subject = base.find((crumb) => crumb.id === 'subject');
  const [moreOpen, setMoreOpen] = useState(false);
  const count = useRef(crumbs.length);
  const shown = useRef(collapsed);
  useLayoutEffect(() => {
    count.current = crumbs.length;
    shown.current = collapsed;
  });
  // For the browser checks: the trail's collapse matches the crumbs it shows now. The decision waits for a frame after
  // the crumbs change, so for that frame a crumb can be on the trail that then moves into the hierarchy menu.
  useLayoutEffect(
    () =>
      registerSettled('review-breadcrumbs', () => {
        const root = container.current,
          natural = measure.current;
        if (compact || !root?.isConnected || !natural || !root.checkVisibility()) return true;
        const available = root.clientWidth,
          needed = natural.scrollWidth;
        // Within a pixel, rounding decides either way.
        if (Math.abs(needed - available) <= 1) return true;
        const overflows = count.current > 2 && needed > available;
        return overflows === shown.current
          ? true
          : `the trail is ${shown.current ? 'collapsed' : 'in full'}, but its ${count.current} crumbs need ${needed}px of ${available}px`;
      }),
    [compact]
  );
  useLayoutEffect(() => {
    const root = container.current,
      natural = measure.current;
    if (compact || !root || !natural) return;
    // Widths are read once, so the first paint is right. Later widths come from the observer entries (the measuring
    // list is max-content wide) and the decision waits for the next frame, so neither a window resize nor a change of
    // crumbs reads layout here. Reading it as the PR tab changed forced a layout of the whole page in the click (#352).
    let available = root.clientWidth;
    let needed = natural.scrollWidth;
    let frame = 0;
    const check = () => setCollapsed(count.current > 2 && needed > available);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === root) available = Math.round(entry.contentBoxSize[0].inlineSize);
        else needed = Math.round(entry.borderBoxSize[0].inlineSize);
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    });
    observer.observe(root);
    observer.observe(natural);
    check();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [compact]);
  const visible = collapsed ? [crumbs[0], crumbs[crumbs.length - 1]] : crumbs;
  return (
    <Breadcrumb ref={container} aria-label="Review location" className="review-breadcrumbs" data-compact={compact || undefined}>
      <ol ref={measure} className="breadcrumb-measure" aria-hidden="true" inert>
        {crumbs.map((crumb) => (
          <li key={crumb.id}>
            {crumb.workspaceTab ? <WorkspaceIcon tab={crumb.workspaceTab} /> : crumb.filePath ? <FileTypeIcon filePath={crumb.filePath} /> : crumb.kind ? <SubjectIcon kind={crumb.kind} pr={crumb.pr} /> : null}<span>{crumb.label}</span>
            {crumb.select && <ChevronDown size={14} />}
            <ChevronRight size={14} />
          </li>
        ))}
      </ol>
      <BreadcrumbList>
        {visible.map((crumb, index) => (
          <Fragment key={crumb.id}>
            {index > 0 && <BreadcrumbSeparator />}
            {collapsed && index === 1 && (
              <>
                <BreadcrumbItem className="breadcrumb-overflow">
                  <Popover.Root open={moreOpen} onOpenChange={setMoreOpen}>
                    <Popover.Trigger aria-label="Show full review hierarchy" title="Show full review hierarchy">
                      {compact && subject?.kind ? (
                        <><SubjectIcon kind={subject.kind} pr={subject.pr} /><ChevronDown size={12} /></>
                      ) : <BreadcrumbEllipsis />}
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content
                        className="breadcrumb-overflow-menu"
                        data-combobox-container="outside"
                        align="start"
                        sideOffset={6}
                        onInteractOutside={(event) => {
                          if (event.target instanceof Element && event.target.closest('[data-slot="combobox-content"]'))
                            event.preventDefault();
                        }}
                        onEscapeKeyDown={(event) => {
                          if ((event.target as Element).closest('[data-slot="combobox-content"]'))
                            event.preventDefault();
                        }}
                      >
                        <p className="text-sm font-medium">Review location</p>
                        <ol>
                          {crumbs.slice(1, -1).map((hidden) => (
                            <li key={hidden.id}>
                              <Segment
                                crumb={{
                                  ...hidden,
                                  navigate: hidden.navigate
                                    ? () => {
                                        hidden.navigate?.();
                                        setMoreOpen(false);
                                      }
                                    : undefined,
                                  select: hidden.select
                                    ? (value) => {
                                        hidden.select?.(value);
                                        setMoreOpen(false);
                                      }
                                    : undefined,
                                }}
                              />
                            </li>
                          ))}
                        </ol>
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
              </>
            )}
            <BreadcrumbItem data-breadcrumb={crumb.id}>
              {compact && index === 0 ? (
                <button type="button" onClick={crumb.navigate} title={`Back to ${crumb.label}`}>
                  <ArrowLeft size={15} /><span className="sr-only">{crumb.label}</span>
                </button>
              ) : <Segment crumb={crumb} current={index === visible.length - 1} />}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
