/**
 * Releasing a Continue row once its match lands
 * ($lib/history/continue-watching-loader.ts): its card renders and takes
 * a click from here on. Split from the loader for the per-file
 * complexity bar.
 */

import type { KitsuAnimeRef } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface RowRelease {
	/** The row matched `match`: release its card and queue its probe. */
	matched: (match: KitsuAnimeRef) => void;
	/** The row matched nothing, or its match failed. */
	unmatched: () => void;
	/** The row is released, whichever way. */
	done: () => void;
}

/** Release the row once `match` lands. A release that throws leaves the
 *  row unmatched, as a match that failed does, logged; a second throw
 *  goes on that line. Nothing rejects: Home holds no promise of it. */
export function releaseRow(match: Promise<KitsuAnimeRef | null>, row: RowRelease): void {
	void match
		.then((found) => (found ? row.matched(found) : row.unmatched()), row.unmatched)
		.catch((thrown) =>
			settleOnThrow(
				'continue watching: a row could not be released',
				() => {
					throw thrown;
				},
				row.unmatched
			)
		)
		.finally(row.done);
}
