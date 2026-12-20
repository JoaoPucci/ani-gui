/**
 * What a page does with a cap-gate recheck that did not clear its
 * episode ($lib/detail/cap-gate-probe), shared by the show page and
 * the player. Each page passes in what it owns and stays an adapter.
 *
 * The order is the point. The gate settles a throw from an outcome by
 * saying the recheck failed while the viewer is still on the show,
 * unless the failure was already tried, and otherwise lets the page go
 * without a word — so a failure must tell the viewer before anything
 * that can throw,
 * and a still-short answer must not tell before its write-back, or a
 * throwing write-back would add the failure notice to its own.
 */

/** What the page owns for a recheck's outcome. */
export interface RecheckOutcomePage<R> {
	/** Take the overlay down. */
	letGo(): void;
	/** Say the recheck failed. */
	tellFailed(): void;
	/** Say the episode is still not listed. */
	tellStillGated(): void;
	/** Write the recheck's answer back onto the page. */
	writeBack(refresh: R): void;
}

/** The recheck failed: let go and say so first, then write back what an
 *  unconfirmed answer still settled about the show. */
export function recheckFailed<R>(refresh: R | null, page: RecheckOutcomePage<R>): void {
	page.letGo();
	page.tellFailed();
	if (refresh) page.writeBack(refresh);
}

/** The count is confirmed still short: write it back, let go, then say
 *  the episode is still not listed. */
export function recheckStillGated<R>(refresh: R, page: RecheckOutcomePage<R>): void {
	page.writeBack(refresh);
	page.letGo();
	page.tellStillGated();
}
