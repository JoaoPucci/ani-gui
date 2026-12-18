/**
 * A play is recorded only once its player opened on it. Every play the
 * viewer starts in the app's player resolves with the backend asked to
 * write no history (`record_later`), and the page records the watch
 * (mark-watched, and the tracker write) through here, with the
 * navigation that opens the player: a navigation that fails, one a
 * later navigation overtook, one that reached the error page or a play
 * page that threw as it rendered, or one never made because the viewer
 * moved on, records nothing, and the history stays as it was.
 */

/** Opens the player with `open`, and calls `record` once it went
 *  through and the page `landed` on that player. An open that rejects
 *  or throws records nothing; so does one that settled somewhere else —
 *  SvelteKit's `goto` resolves, too, when a later navigation overtook
 *  it. One that never settles records nothing either. Whether the
 *  player opened. */
export async function openThenRecord(
	open: () => unknown,
	landed: () => boolean,
	record: () => void
): Promise<boolean> {
	try {
		await open();
	} catch {
		return false;
	}
	if (!landed()) return false;
	record();
	return true;
}
