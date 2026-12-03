/**
 * A command the palette runs once it has closed and handed focus back (`AppCommand.afterClose`). Each command belongs
 * to the dialog element it was chosen in. Radix hands focus back in a timer after that element unmounts, so the palette
 * can open again (a new element) before the timer fires: the late timer then runs its own command, and a later close
 * runs only the command chosen in its own opening. Opening again while the old element is still on its way out (the
 * same element) drops the command left from that opening, so it never runs on a later close. A failure is reported,
 * since the palette's own error line is gone by then.
 */
export function createAfterClose(report: (message: string) => void) {
  const pending = new WeakMap<object, () => void | Promise<void>>();
  return {
    /** A command chosen in the dialog `owner`, to run once it has closed. */
    set(owner: object, perform: () => void | Promise<void>) {
      pending.set(owner, perform);
    },
    /** The palette opened in `owner`: a command chosen in an earlier opening of the same element is dropped. */
    clear(owner: object) {
      pending.delete(owner);
    },
    /** `owner` closed and focus is back. Runs its command only. Resolves once that has finished or failed. */
    async run(owner: object | null) {
      if (!owner) return;
      const next = pending.get(owner);
      pending.delete(owner);
      if (!next) return;
      try {
        await next();
      } catch (error) {
        report(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/**
 * How the palette runs a chosen command: at once through `run`, or, for `afterClose` commands, once the palette has
 * closed. Either way nothing starts while an earlier action is still running.
 */
export function commandRunner(input: {
  busy: () => boolean;
  run: (perform: () => void | Promise<void>) => void;
  /** Keeps a command for after the close (`createAfterClose().set`, bound to the open dialog). */
  afterClose: { set: (perform: () => void | Promise<void>) => void };
  close: () => void;
}) {
  return (command: { perform: () => void | Promise<void>; afterClose?: boolean }) => {
    if (input.busy()) return;
    if (!command.afterClose) {
      input.run(command.perform);
      return;
    }
    input.afterClose.set(command.perform);
    input.close();
  };
}

/**
 * Whether a closed palette may hand focus back to its opener. Radix calls the close hand-back in a timer after the
 * dialog has unmounted, so the reader may already have moved on: clicked another control, or opened a picker that
 * focused its search field. Focus is handed back only while nothing holds it (it fell to the page with the dialog),
 * never taken from where it went since.
 */
export function focusUnclaimed(doc: { activeElement: Element | null; body: Element | null }) {
  return !doc.activeElement || doc.activeElement === doc.body;
}
