/**
 * The show page's wait, busy, for the history row Play and Change go on
 * from while it is being read, first or again, for at most a bound.
 * Split from the component so what a press does after the wait is
 * tested with the press itself; the page hands in its reads.
 */

/** What the wait reads and acts through. */
export interface RowWaitDeps {
	/** Claims the press for this visit; whether it still holds it. */
	claim: () => () => boolean;
	/** Shows or drops the page's busy look for the wait. */
	waiting: (on: boolean) => void;
	/** Waits for the row, for at most the bound, while `current` holds;
	 *  whether the row is in by then. */
	settled: (current: () => boolean) => Promise<boolean>;
	/** Whether another action owns the page. */
	busy: () => boolean;
	/** Says the press could not go on: the row is still not in. */
	timedOut: () => void;
}

/** Waits for the row, busy; whether the press may go on: the press
 *  still holds the page, no other action owns it, and the row is in. */
export async function rowSettled(deps: RowWaitDeps): Promise<boolean> {
	// The play claims afresh after the wait, too late to notice a
	// navigation away started during it.
	const current = deps.claim();
	deps.waiting(true);
	try {
		await deps.settled(current);
	} finally {
		deps.waiting(false);
	}
	// Another action started meanwhile owns the page now.
	return current() && !deps.busy();
}
