/**
 * The video the change-show picker names on Home and on the show page:
 * the episode the card offers, and the episodes after it that one file
 * holds, when the show's sources keep such a file beginning there
 * (`joined` in the check's answer, read as the card reads it:
 * $lib/history/continue-held `cardUnitLast`, $lib/availability/
 * episode-joins). Named as one, "episodes 1–2", as the player's picker
 * names the video playing ($lib/play/playing-unit), and its count
 * warning measured against the video's last episode
 * ($lib/history/link-warning `warnsOfCount`).
 */

import { playingUnit, unitRange } from '$lib/play/playing-unit';

/** The picker's video: its episodes as a range, and its last, when it
 *  holds more than one; none otherwise. */
export interface PickerUnit {
	range: string | null;
	last: number | null;
}

/** A video of one episode, or none known. */
export const NO_UNIT: PickerUnit = { range: null, last: null };

/** The video `episode` starts, its file going to `last` as the
 *  surface reads it (null: it holds `episode` alone, or nothing is
 *  known); none while the episode is not known. */
export function pickerUnit(episode: number | undefined, last: number | null): PickerUnit {
	if (episode === undefined) return NO_UNIT;
	const unit = playingUnit(episode, last);
	const range = unitRange(unit);
	return range === null ? NO_UNIT : { range, last: unit.last };
}
