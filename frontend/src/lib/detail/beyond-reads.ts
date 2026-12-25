/**
 * The reads of Kitsu's list a page of the show page's grid makes past its
 * own ($lib/detail/beyond-page says which): one at a time, eight at most
 * each time the page is opened, and none once the viewer is off it. One
 * that fails ends them, and is asked again when the page is opened again.
 */

import { settleOnThrow } from '$lib/settle-on-throw';
import { beginVisit, visitSeries, type Visit } from '$lib/navigation/visit';

/** The most reads one opening of a page makes. */
export const MOST_READS = 8;

export class BeyondReads {
	#visits = visitSeries();
	#visit: Visit = beginVisit();
	#left = 0;
	#busy = false;
	#next: () => number | null;
	#read: (page: number, signal: AbortSignal) => Promise<unknown>;

	/** `next`: the page to read by what was read so far, null for none. */
	constructor(
		next: () => number | null,
		read: (page: number, signal: AbortSignal) => Promise<unknown>
	) {
		this.#next = next;
		this.#read = read;
	}

	/** The grid landed on a page. Its reads start once `before`, the ones
	 *  that warm the pages beside it, are in: they may bring the answer.
	 *  Settles when they are over, and never for ones ended. */
	open(before: Promise<unknown>): Promise<void> {
		this.#left = MOST_READS;
		return this.#run(this.#visits.next(), before);
	}

	/** More is known of the show since: goes on, unless the reads are out,
	 *  spent or over. */
	again(): void {
		if (!this.#busy && this.#left > 0) void this.#run(this.#visit, Promise.resolve());
	}

	/** The viewer turns the page, or leaves. */
	end(): void {
		this.#left = 0;
		this.#visits.end();
	}

	/** The page holds no promise of the reads: a step that throws ends
	 *  them, logged, as one that fails does. */
	async #run(visit: Visit, before: Promise<unknown>): Promise<void> {
		this.#visit = visit;
		this.#busy = true;
		await settleOnThrow(
			'episodes: the reads past a page could not go on',
			() => this.#readOn(visit, before),
			() => (this.#left = 0)
		);
		this.#busy = false;
	}

	async #readOn(visit: Visit, before: Promise<unknown>): Promise<void> {
		await visit.keep(before.catch(() => {}));
		for (let page = this.#next(); page !== null && this.#left > 0; page = this.#next()) {
			this.#left -= 1;
			// Caught outside `keep`: one stopped with its visit is not the next
			// page's failure.
			await visit.keep(this.#read(page, visit.signal)).catch(() => (this.#left = 0));
		}
	}
}
