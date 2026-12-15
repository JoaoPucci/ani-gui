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

/** How the stream on screen stands to a seek within it: `live`;
 *  `starting`, its resume hold up or its resume seek not yet landed,
 *  where a seek of the viewer's would be held or overridden; `away`, let
 *  go of at a handoff, where a seek lands on nothing. */
export type StreamState = 'live' | 'starting' | 'away';

/** Where a press is read: the file of `episode` on screen, holding what
 *  `served` says, playback at `spot`, the strip's card marked current
 *  (`current`, the tile that stands for the spot's episode, which is
 *  the file's first where the strip draws the file as one card), and
 *  how the stream stands. */
export interface PressAt {
	episode: number;
	served: ServedFile;
	spot: Place;
	current: number | null;
	stream: StreamState;
}

/** What a press on an episode's card does: nothing for the card marked
 *  current; a seek within the stream to where the episode begins, for
 *  the other episode the file on screen holds; nothing while the stream
 *  is starting, where that seek would be lost; a play of it otherwise,
 *  and while the stream was let go of at a handoff. */
export type CardPress =
	| { kind: 'playing' }
	| { kind: 'seek'; to: number }
	| { kind: 'wait' }
	| { kind: 'play' };

/** What a press on the card of episode `n` does. */
export function cardPress(n: number, at: PressAt): CardPress {
	if (n === at.current || n === at.spot.episode) return { kind: 'playing' };
	const to = seekTo(n, at);
	if (to === null) return { kind: 'play' };
	if (at.stream === 'starting') return { kind: 'wait' };
	if (at.stream === 'away') return { kind: 'play' };
	return { kind: 'seek', to };
}

/** Where episode `n` begins in the file on screen: none where the file
 *  is not known to hold it. */
function seekTo(n: number, at: PressAt): number | null {
	if (n === at.episode) return 0;
	const holds = holdsOf(at.episode, at.served);
	return holds && n === holds.last ? holds.split : null;
}

/** The episode Previous goes back to within the file on screen: its
 *  own, from a spot in the later episode it holds, while the stream is
 *  live; none elsewhere, where Previous plays the episode before. */
export function previousInFile(at: {
	episode: number;
	spot: Place;
	stream: StreamState;
}): number | null {
	return at.stream === 'live' && at.spot.episode !== at.episode ? at.episode : null;
}

/** What Previous does within the file on screen, as a move: a seek to
 *  the file's start from a spot in the later episode it holds, while
 *  the stream is live; none elsewhere. */
export function previousPress(at: {
	episode: number;
	spot: Place;
	stream: StreamState;
}): { kind: 'seek'; to: number } | null {
	return previousInFile(at) !== null ? { kind: 'seek', to: 0 } : null;
}
