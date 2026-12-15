/**
 * Whether a seek is the viewer's step over the steps that wait for an
 * answer ($lib/navigation/held): one that leaves the player naming
 * another episode, read from where the seek goes ($lib/play/playing-spot).
 */

import type { Place, ServedFile } from './file-place';
import { playingSpot, pointInFile } from './playing-spot';

/** What a seek is read from. */
export interface SeekReading {
	/** The episode the file on screen was opened for. */
	episode: number;
	/** What that file holds, as its play said. */
	served: ServedFile;
	/** The place the change-show picker holds the spot at, if any. */
	held: Place | null;
	/** The episode whose stream the element's playhead reads. */
	readIn: number | null;
	/** The episode the player named as the seek began. */
	named: number;
	/** Where the seek goes in the element. */
	to: number;
	/** Whether the page made the seek itself. */
	own: boolean;
}

/** Whether the seek `s` leaves the player naming another episode. */
export function seekIsStep(s: SeekReading): boolean {
	if (s.own) return false;
	const point = pointInFile({ episode: s.episode, readIn: s.readIn, point: s.to });
	return (
		playingSpot({ episode: s.episode, served: s.served, held: s.held, point }).episode !== s.named
	);
}
