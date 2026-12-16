/**
 * The openings of a link session's picker ($lib/history/link-session):
 * an opening that waits for where the row's Continue goes opens only
 * if no later opening or arrival came meanwhile and its offer is still
 * the session's (a link landing takes it away). Split from the session
 * for the per-file complexity bar.
 */

import type { LinkOffer } from './link-offer';

export class Openings {
	#latest = 0;

	/** A new opening, or an arrival: every opening before it is
	 *  overtaken. */
	next(): number {
		this.#latest += 1;
		return this.#latest;
	}

	/** Whether the opening `opening`, made on `offer`, still stands, the
	 *  session's offer being `now`. */
	stands(opening: number, offer: LinkOffer, now: LinkOffer | null): boolean {
		return opening === this.#latest && now === offer;
	}
}
