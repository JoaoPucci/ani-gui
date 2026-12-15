/**
 * The place the change-show picker holds the player's spot at
 * ($lib/play/playing-spot): the one it opened at, while it is open on
 * the play it opened in. A play is told by its show, episode and
 * session: a step to another episode is another, and so is a new play
 * of the same episode (a Reload, a recovery).
 */

import type { Place } from './file-place';

/** What the picker holds the spot at. */
export interface PickerHold {
	/** Whether the picker is open. */
	open: boolean;
	/** The place it opened at. */
	place: Place | null;
	/** The play on screen when it opened. */
	openedIn: string | null;
	/** The play on screen now. */
	play: string;
}

/** The place the picker holds the spot at: the one it opened at, while
 *  it is open on the play it opened in. A move of the player under it
 *  leaves the spot to the play on screen; the picker itself keeps the
 *  place it opened at. */
export function pickerHeld(h: PickerHold): Place | null {
	return h.open && h.openedIn === h.play ? h.place : null;
}
