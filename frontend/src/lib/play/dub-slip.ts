/**
 * Where the player page meets the dub notice ($lib/play/dub-caught):
 * the wait on a session's check, whether the slip is drawn now, and
 * what it says to assistive tech.
 */

import {
	dubCheckFound,
	dubSlipCopy,
	dubSlipShown,
	slipAfterCheck,
	type DubCheckRead,
	type DubSlip
} from './dub-caught';

/** Waits on what the check of `session` found, through `read`, and
 *  calls `onCaught` once when it caught the dub. The returned stop
 *  ends the wait: a session the page left says nothing. */
export function watchDubCheck(
	session: string,
	read: DubCheckRead,
	onCaught: () => void
): () => void {
	const stop = new AbortController();
	void dubCheckFound(session, read, stop.signal).then((found) => {
		if (!stop.signal.aborted && slipAfterCheck(found) === 'caught') onCaught();
	});
	return () => stop.abort();
}

/** Whether the slip is drawn now: shown (`dubSlipShown`), and the
 *  player not in fullscreen. Fullscreen holds only the player, and
 *  nothing is drawn over the picture: the slip waits, and appears
 *  under the player when fullscreen ends. */
export function dubSlipDrawn(slip: DubSlip, guessSlipOpen: boolean, fullscreen: boolean): boolean {
	return dubSlipShown(slip, guessSlipOpen) && !fullscreen;
}

/** What the slip says to assistive tech as it stands: its sentence,
 *  with what its button does while it looks. Said from a region that
 *  is there before the slip is, since a slip created with its words in
 *  it is not reliably announced. Empty while hidden. */
export function dubSlipSaid(slip: DubSlip): string {
	const copy = dubSlipCopy(slip);
	if (copy === null) return '';
	return copy.busy && copy.action !== null ? `${copy.text} ${copy.action}` : copy.text;
}

/** The slip once the check of `watched` caught its dub, with `current`
 *  the session on screen and `switching` whether a switch is under way. */
export function slipOnCaught(
	slip: DubSlip,
	watched: string,
	current: string,
	switching: boolean
): DubSlip {
	void watched;
	void current;
	void switching;
	return slip === 'hidden' ? 'caught' : slip;
}
