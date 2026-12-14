/**
 * What the show page's episode grid says through its polite status
 * region.
 *
 * The note under the grid says a read of the page failed, and reads the
 * same after a Try again that fails again, so on its own it tells a
 * screen reader nothing about the second attempt. The region says the
 * failure, says nothing while a read is out, and so says the failure
 * again whenever another attempt fails: a polite region announces what
 * it comes to say. The search page's paging line works the same way,
 * through its loading text between two failures.
 */

/** The region's word: `'failed'` once a read of the grid's page
 *  failed and no read is out, nothing otherwise. */
export function episodesStatus(state: { loading: boolean; failed: boolean }): 'failed' | null {
	return state.failed && !state.loading ? 'failed' : null;
}
