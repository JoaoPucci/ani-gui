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
	/** Says the press could not go on: what it goes on from is still
	 *  not in. */
	timedOut: () => void;
}

/** Waits for the row, busy; whether the press may go on: the press
 *  still holds the page, no other action owns it, and the row is in.
 *  A press still the page's whose row is not in by the bound says so. */
export async function rowSettled(deps: RowWaitDeps): Promise<boolean> {
	// The play claims afresh after the wait, too late to notice a
	// navigation away started during it.
	const current = deps.claim();
	deps.waiting(true);
	let settled: boolean;
	try {
		settled = await deps.settled(current);
	} finally {
		deps.waiting(false);
	}
	// Another action started meanwhile owns the page now; a press left
	// behind, or overtaken, says nothing.
	if (!current() || deps.busy()) return false;
	// Past the bound with it still out, going on would be going on from
	// what is not right yet: before the first read, as for a show never
	// watched, episode 1 for someone part-way; before a read again, from
	// a row not yet put right.
	if (!settled) deps.timedOut();
	return settled;
}
