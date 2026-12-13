/**
 * A place saved in a file that holds a later episode too, after the
 * file's end recorded that later episode watched
 * ($lib/play/finished-file): the history then names the later episode,
 * and Continue reads the place kept for the episode it names. So a
 * place in the later episode is kept under it as well as in the file's
 * point, and one in the first episode, or in the file's last minutes,
 * keeps none there.
 */

import { placeAt, type Holds } from './file-place';
import { clearPosition, savePosition, type PositionStorage } from './watch-position';

/** Keep the place `seconds` into the file of `episode`, `duration`
 *  long and holding `holds`, under the later episode it holds. */
export function keepPlaceAfterEnd(
	showId: string,
	episode: number,
	seconds: number,
	duration: number,
	holds: Holds,
	storage?: PositionStorage,
	row: string | null = null
): void {
	const place = placeAt(episode, seconds, holds);
	if (place.episode === episode) {
		clearPosition(showId, holds.last, storage);
		return;
	}
	// The later episode runs to the file's end: a place in the file's
	// last minutes is a finish there too, and keeps nothing.
	savePosition(showId, place.episode, place.seconds, duration - holds.split, storage, row);
}
