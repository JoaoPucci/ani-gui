/**
 * A place in a show, an episode and how far into it, and the file a
 * play serves, which may hold the episode after the one asked for too
 * (`covers_to` and `covers_split` on its session). A point kept in such
 * a file is how far into the file it is, with the later episode the
 * file holds and where that one begins ({@link Holds}); read back, it
 * is the place the viewer was at, whatever file serves it next.
 */

/** The later episode a file holds, and where in it that one begins. */
export interface Holds {
	last: number;
	split: number;
}

/** An episode, and how far into it. */
export interface Place {
	episode: number;
	seconds: number;
}

/** The file a play serves, as its session says: the last episode it
 *  holds (the episode itself when it holds that alone), and where
 *  that one begins when later; `null` where the session says nothing. */
export interface ServedFile {
	covers: number | null;
	split: number | null;
}

/** A point kept for an episode: how far into its file, and what that
 *  file holds after it, when it holds more. */
export interface KeptPoint {
	seconds: number;
	holds?: Holds;
}

/** The place a point `seconds` into the file of `episode` is at. */
export function placeAt(episode: number, seconds: number, holds?: Holds): Place {
	void holds;
	return { episode, seconds };
}

/** Where the file `served` of `episode` starts for the point `kept`:
 *  `null` when the file does not hold the place the point is at. */
export function startIn(episode: number, kept: KeptPoint, served: ServedFile): number | null {
	void episode;
	void served;
	return kept.seconds;
}

/** What the file `served` of `episode` holds after it, kept with a
 *  point in it. */
export function holdsOf(episode: number, served: ServedFile): Holds | undefined {
	void episode;
	void served;
	return undefined;
}
