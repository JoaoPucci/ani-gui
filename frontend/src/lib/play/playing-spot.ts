/**
 * The episode the player names, and how far into it: the spot playback
 * is at. In a file that holds a later episode too, past where that one
 * begins, the spot is in the later one; before it, and in a file whose
 * split is not known, in the episode the file was opened for. While the
 * change-show picker is open, the place it opened at is the spot.
 */

import type { Place, ServedFile } from './file-place';

/** What the spot is read from. */
export interface SpotReading {
	/** The episode the file on screen was opened for. */
	episode: number;
	/** What that file holds, as its play said. */
	served: ServedFile;
	/** Where playback stands in the file. */
	point: number;
	/** The place the change-show picker holds while it is open. */
	held: Place | null;
}

/** The spot playback is at. */
export function playingSpot(r: SpotReading): Place {
	// Not yet: the file's episode throughout.
	return { episode: r.episode, seconds: r.point };
}
