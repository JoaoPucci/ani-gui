/**
 * How long a page's download dialog waits on the page's check of the
 * show's episodes.
 *
 * The dialog says it is checking while that check is out, and while a
 * source is still being read behind its answer. Neither is sure to end:
 * a request can be answered by nobody, and the wait on a source is one
 * more request. So the wait is the one a page gives a show's check
 * ($lib/availability/check-bound, by $lib/history/checked-rows), from
 * the check's sending until all of it is in. A check that is not sent,
 * held behind others, is waited on from when it was asked. Past the
 * bound the dialog stands as after a check that failed
 * ($lib/download/count-wait `checkStanding`), and what the check brings
 * later is used as it lands.
 *
 * A page's read of Kitsu's list, which counts a show nothing else does,
 * is waited on the same way, with a wait of its own: it is over while no
 * read is out, and reads that follow each other without a pause share
 * one.
 */

import { CheckedRows } from '$lib/history/checked-rows.svelte';

const CHECK = 'check';

export class CheckWait {
	readonly #rows = new CheckedRows();

	/** Whether the check is over, as the lookup says it
	 *  ($lib/detail/availability-lookup `setSettled`): `false` as its
	 *  question is asked, which gives it a wait of its own, `true` once
	 *  it is answered and any source read behind the answer is in. */
	settled(over: boolean): void {
		if (over) return this.#rows.mark(CHECK);
		this.#rows.forget(CHECK);
		this.#rows.pressed(CHECK);
	}

	/** The check's question left for the backend: the wait counts from
	 *  here. */
	sent(): void {
		this.#rows.start(CHECK);
	}

	/** Whether the wait on the check is over with the check still out. */
	get givenUp(): boolean {
		return this.#rows.givenUp(CHECK);
	}

	/** The page has gone: nothing more is given up on. */
	end(): void {
		this.#rows.end();
	}
}
