// ?ro-trace: explains a "ResizeObserver loop completed with undelivered notifications" error that only CI shows. Every
// ResizeObserver is tagged with where it was created; each callback is recorded with the frame it ran in and the sizes it
// was given. When the loop error fires, the callbacks of this frame and the last, and the current sizes of every
// element they observe, are printed as a console error, so the suite's error list carries them.
if (new URLSearchParams(location.search).has('ro-trace')) {
  const Native = window.ResizeObserver;
  let frame = 0;
  const tick = () => {
    frame++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const describe = (element: Element) => {
    const name = element.tagName.toLowerCase();
    const id = element.id ? `#${element.id}` : '';
    const classes =
      typeof element.className === 'string' ? element.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return `${name}${id}${classes ? `.${classes}` : ''}`;
  };
  const size = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return `${Math.round(rect.width * 10) / 10}x${Math.round(rect.height * 10) / 10}`;
  };
  const observers = new Set<{ tag: string; targets: Set<Element> }>();
  const calls: { frame: number; tag: string; entries: string[] }[] = [];
  class TracedResizeObserver extends Native {
    constructor(callback: ResizeObserverCallback) {
      // Where it was made: the first frames outside this file and node_modules.
      const tag =
        (new Error().stack ?? '')
          .split('\n')
          .slice(1)
          .filter((line) => !line.includes('resize-observer-trace') && !line.includes('node_modules'))
          .slice(0, 3)
          .map((line) =>
            line
              .trim()
              .replace(/^at /, '')
              .replace(/https?:\/\/[^/]+\//, '')
              .replace(/\?[^:)]*/, '')
          )
          .join(' < ') || 'unknown';
      const record = { tag, targets: new Set<Element>() };
      observers.add(record);
      super((entries, observer) => {
        calls.push({
          frame,
          tag,
          entries: entries.map(
            (entry) =>
              `${describe(entry.target)} ${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`
          ),
        });
        if (calls.length > 200) calls.splice(0, calls.length - 200);
        callback(entries, observer);
      });
      const observe = this.observe.bind(this);
      const unobserve = this.unobserve.bind(this);
      const disconnect = this.disconnect.bind(this);
      this.observe = (target, options) => {
        record.targets.add(target);
        observe(target, options);
      };
      this.unobserve = (target) => {
        record.targets.delete(target);
        unobserve(target);
      };
      this.disconnect = () => {
        record.targets.clear();
        observers.delete(record);
        disconnect();
      };
    }
  }
  window.ResizeObserver = TracedResizeObserver;
  window.addEventListener('error', (event) => {
    if (!event.message.includes('ResizeObserver loop')) return;
    const recent = calls.filter((call) => call.frame >= frame - 1);
    const watched = [...observers]
      .filter((observer) => observer.targets.size)
      .map((observer) => ({
        tag: observer.tag,
        targets: [...observer.targets].map(
          (target) => `${describe(target)} ${target.isConnected ? size(target) : 'detached'}`
        ),
      }));
    console.error(
      `ResizeObserver loop trace at frame ${frame}: ${JSON.stringify({ callbacks: recent, observers: watched })}`
    );
  });
}
