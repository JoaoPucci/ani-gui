/**
 * A play is recorded only once its player opened on it. Every play the
 * viewer starts in the app's player resolves with the backend asked to
 * write no history (`record_later`), and the page records the watch
 * (mark-watched, and the tracker write) through here, with the
 * navigation that opens the player: a navigation that fails, or one
 * never made because the viewer moved on, records nothing, and the
 * history stays as it was.
 */

/** Opens the player with `open`, and calls `record` once it went
 *  through. An open that rejects or throws records nothing. Whether the
 *  player opened. */
export async function openThenRecord(open: () => unknown, record: () => void): Promise<boolean> {
	try {
		await open();
	} catch {
		return false;
	}
	record();
	return true;
}
