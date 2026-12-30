/**
 * The wait of a press on the show page for what Play goes on from: the
 * lookup of the listing, and the resume row read again after it
 * ($lib/detail/resume-join); for Play and Change, the page's first read
 * of the row too, wrapped the same way around that. Split from the join for the
 * per-file complexity bar.
 */

/** `join` with the lookup its refresh follows: out while either is.
 *  When the lookup answers it has the refresh sent, so waiting for both
 *  ends once the row read after that answer is in. */
export function withLookup(
	join: { refreshing: () => boolean; settled: () => Promise<void> },
	lookupOut: () => boolean
): { refreshing: () => boolean; settled: () => Promise<void> } {
	return {
		refreshing: () => lookupOut() || join.refreshing(),
		// With no refresh out, only the lookup can end the wait, and its
		// answer is read off the page: `settledWithin` asks again each slice.
		settled: () => (join.refreshing() ? join.settled() : new Promise<void>(() => {}))
	};
}
