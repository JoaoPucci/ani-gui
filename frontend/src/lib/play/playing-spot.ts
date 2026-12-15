/**
 * The episode the player names, and how far into it: the spot playback
 * is at. In a file that holds a later episode too, past where that one
 * begins, the spot is in the later one; before it, and in a file whose
 * split is not known, in the episode the file was opened for. While the
 * change-show picker is open, the place it opened at is the spot.
 */

import { holdsOf, placeAt, type Place, type ServedFile } from './file-place';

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
	if (r.held) return r.held;
	return placeAt(r.episode, r.point, holdsOf(r.episode, r.served));
}

/** What a press on an episode's card does: nothing for the episode
 *  playing; a seek within the stream to where the episode begins, for
 *  the other episode the file on screen holds; a play of it otherwise. */
export type CardPress = { kind: 'playing' } | { kind: 'seek'; to: number } | { kind: 'play' };

/** What a press on the card of episode `n` does, with the file of
 *  `episode` on screen, holding what `served` says, and playback at
 *  `spot`. */
export function cardPress(
	n: number,
	at: { episode: number; served: ServedFile; spot: Place }
): CardPress {
	if (n === at.spot.episode) return { kind: 'playing' };
	if (n === at.episode) return { kind: 'seek', to: 0 };
	const holds = holdsOf(at.episode, at.served);
	if (holds && n === holds.last) return { kind: 'seek', to: holds.split };
	return { kind: 'play' };
}

/** The episode Previous goes back to within the file on screen: its
 *  own, from a spot in the later episode it holds; none elsewhere, where
 *  Previous plays the episode before. */
export function previousInFile(at: { episode: number; spot: Place }): number | null {
	// Not yet: Previous always plays the episode before.
	void at;
	return null;
}
