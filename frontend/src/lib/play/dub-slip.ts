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
 *  ends the wait: a session the page left says nothing. Nothing holds
 *  the wait: an `onCaught` that throws is logged. */
export function watchDubCheck(
	session: string,
	read: DubCheckRead,
	onCaught: () => void
): () => void {
	const stop = new AbortController();
	void dubCheckFound(session, read, stop.signal)
		.then((found) => {
			if (!stop.signal.aborted && slipAfterCheck(found) === 'caught') onCaught();
		})
		.catch((thrown) => console.error('dub slip: the slip could not be opened', thrown));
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
 *  it is not reliably announced. Empty while hidden. A show of one
 *  video (`single`) is not called an episode. */
export function dubSlipSaid(slip: DubSlip, single = false): string {
	const copy = dubSlipCopy(slip, single);
	if (copy === null) return '';
	return copy.busy && copy.action !== null ? `${copy.text} ${copy.action}` : copy.text;
}

/** The slip once the check of `watched` caught its dub, with `current`
 *  the session on screen and `switching` whether a switch is under way.
 *  A session the page has left, or is leaving, says nothing of the
 *  episode that follows it. A dub "Look for the dub" found and caught
 *  itself is said again; a look under way and the subtitles it ended on
 *  are left as they are. */
export function slipOnCaught(
	slip: DubSlip,
	watched: string,
	current: string,
	switching: boolean
): DubSlip {
	if (switching || watched !== current) return slip;
	return slip === 'hidden' || slip === 'found' ? 'caught' : slip;
}

/** What the page's slip reads as it stands when a check catches its
 *  dub. */
export interface SlipNow {
	slip: DubSlip;
	/** The session on screen. */
	session: string;
	/** Whether a switch is under way. */
	switching: boolean;
}

/** The page's watch on its session's dub check. A session the slip
 *  was opened for is not watched again: asked again after a switch
 *  that did not happen, the catch is not said twice. */
export class CaughtWatch {
	#said = '';

	/** Watches `session`'s check through `read` when `watching`, read once
	 *  as it is asked (the video sources on, a dub play the check may
	 *  check, no switch under way): the returned stop ends the wait, which
	 *  the page calls once any of those changes. A catch sets the slip
	 *  ({@link slipOnCaught}) from the page as it stands then (`now`).
	 *  Nothing is watched for no session, or one the slip was opened
	 *  for. */
	follow(
		session: string,
		watching: () => boolean,
		read: DubCheckRead,
		page: { now: () => SlipNow; set: (slip: DubSlip) => void }
	): (() => void) | undefined {
		if (!watching() || session === '' || session === this.#said) return undefined;
		return watchDubCheck(session, read, () => {
			const { slip, session: current, switching } = page.now();
			const next = slipOnCaught(slip, session, current, switching);
			if (next === 'caught') this.#said = session;
			page.set(next);
		});
	}
}
