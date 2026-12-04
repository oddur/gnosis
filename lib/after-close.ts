/**
 * A command the palette runs once it has closed and handed focus back (`AppCommand.afterClose`). Radix hands focus
 * back in a timer after the dialog element unmounts, so the timer can be late:
 * - the command belongs to the dialog element it was chosen in, and a hand-back for another element never runs it;
 * - opening the palette again before the command ran drops it (the reader changed their mind), so a late timer runs
 *   nothing, and nothing runs behind an open palette.
 * A failure is reported, since the palette's own error line is gone by then.
 */
export function createAfterClose(report: (message: string) => void) {
  let generation = 0;
  let isOpen = false;
  let pending: { owner: object; generation: number; perform: () => void | Promise<void> } | null = null;
  const attempt = async (perform: () => void | Promise<void>) => {
    try {
      await perform();
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
    }
  };
  return {
    /** The palette opened: a command from an earlier opening never runs. */
    opened() {
      generation++;
      isOpen = true;
      pending = null;
    },
    closed() {
      isOpen = false;
    },
    /** A command chosen in the dialog element `owner`, to run once that element has closed. */
    set(owner: object, perform: () => void | Promise<void>) {
      pending = { owner, generation, perform };
    },
    /** `owner` closed and focus is back. Runs its own command, if it is still current. Resolves once it has finished or failed. */
    async run(owner: object | null) {
      const next = pending;
      if (!next || next.owner !== owner) return;
      pending = null;
      if (next.generation !== generation || isOpen) return;
      await attempt(next.perform);
    },
    /** Runs a command now (there is no dialog element to wait for), reporting a failure the same way. */
    now: attempt,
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
