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
	/** The place the change-show picker holds while it is open, in the
	 *  file it opened in. */
	held: Place | null;
}

/** The spot playback is at: the place the picker holds while it lies
 *  in the file on screen (a step that landed under the picker leaves it
 *  in another), else where playback stands in that file. */
export function playingSpot(r: SpotReading): Place {
	const holds = holdsOf(r.episode, r.served);
	const held = r.held;
	if (held && (held.episode === r.episode || held.episode === holds?.last)) return held;
	return placeAt(r.episode, r.point, holds);
}

/** What the picker holds the spot at. */
export interface PickerHold {
	/** Whether the picker is open. */
	open: boolean;
	/** The place it opened at. */
	place: Place | null;
	/** The file on screen when it opened. */
	openedIn: string | null;
	/** The file on screen now. */
	file: string;
}

/** The place the picker holds the spot at: the one it opened at, while
 *  it is open on the file it opened in. A move of the player under it
 *  leaves the spot to the file on screen; the picker itself keeps the
 *  place it opened at. */
export function pickerHeld(h: PickerHold): Place | null {
	return h.open && h.openedIn === h.file ? h.place : null;
}

/** The time the start veil says a stream resumes at: the time into the
 *  episode its resume point `point` is in, in the file of `episode`
 *  holding what `served` says; none within that episode's first second,
 *  which the stream opens at rather than resumes at, as with no point. */
export function veilResumeTime(at: {
	episode: number;
	served: ServedFile;
	point: number | null;
}): number | null {
	if (at.point === null) return null;
	const { seconds } = playingSpot({ ...at, point: at.point, held: null });
	// The veil's clock counts whole seconds: under one reads as 0:00.
	return seconds >= 1 ? seconds : null;
}

/** Where playback stands in the file of `episode`, from `point`, read
 *  from the stream of `readIn` (null: none attached yet): the point,
 *  read in that file's own stream; its start otherwise, as across a step
 *  to another episode, where the address names the new file before its
 *  stream is on the element and the playhead is still the last one's. */
export function pointInFile(at: { episode: number; readIn: number | null; point: number }): number {
	return at.readIn === at.episode ? at.point : 0;
}

/** How the stream on screen stands to a move of the viewer's within
 *  it: `live`; `starting`, its resume hold up or its resume seek not yet
 *  landed, where a seek of the viewer's would be held or overridden;
 *  `away`, handed to another player, its engine's loading stopped or,
 *  a stream the element plays from its src, unloaded. */
export type StreamState = 'live' | 'starting' | 'away';

/** How the stream on screen stands, from whether the episode is handed
 *  to another player, whether its resume hold is up, and where it is on
 *  its way to (null: there, or nowhere to go): starting while its resume
 *  is to come, handed off or not. */
export function streamStateOf(s: {
	handedOff: boolean;
	holding: boolean;
	heading: number | null;
}): StreamState {
	// A resume still to come would override a move, wherever the
	// viewer is watching.
	if (s.holding || s.heading !== null) return 'starting';
	return s.handedOff ? 'away' : 'live';
}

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

/** A move to `to` seconds into the file on screen: a seek, while the
 *  stream is live; nothing while it is starting, where the seek would
 *  be lost; and while it is handed to another player, the viewer back
 *  on it, there. */
export type MoveInFile =
	| { kind: 'seek'; to: number }
	| { kind: 'back'; to: number }
	| { kind: 'wait' };

/** What a press on an episode's card does: nothing for the card marked
 *  current; a move within the file on screen to where the episode
 *  begins, for the other episode it holds; a play of it otherwise. */
export type CardPress = { kind: 'playing' } | MoveInFile | { kind: 'play' };

/** What a press on the card of episode `n` does. */
export function cardPress(n: number, at: PressAt): CardPress {
	if (n === at.current || n === at.spot.episode) return { kind: 'playing' };
	const to = seekTo(n, at);
	return to === null ? { kind: 'play' } : moveIn(to, at.stream);
}

/** Where episode `n` begins in the file on screen: none where the file
 *  is not known to hold it. */
function seekTo(n: number, at: PressAt): number | null {
	if (n === at.episode) return 0;
	const holds = holdsOf(at.episode, at.served);
	return holds && n === holds.last ? holds.split : null;
}

/** A move to `to` in the stream on screen, as it stands. */
function moveIn(to: number, stream: StreamState): MoveInFile {
	if (stream === 'starting') return { kind: 'wait' };
	if (stream === 'away') return { kind: 'back', to };
	return { kind: 'seek', to };
}

/** What Previous does within the file on screen: from a spot in the
 *  later episode it holds, a move back to the file's start, its own
 *  episode's; none from its own episode, where Previous steps to the
 *  episode before. */
export function previousPress(at: {
	episode: number;
	spot: Place;
	stream: StreamState;
}): MoveInFile | null {
	return at.spot.episode === at.episode ? null : moveIn(0, at.stream);
}

/** What Next does within the file on screen: from a spot in the file's
 *  own episode, where the later episode it holds is known to begin, a
 *  move to there, naming that episode; none past it, or where nothing
 *  later is known, where Next steps past the file. */
export function nextPress(at: {
	episode: number;
	served: ServedFile;
	spot: Place;
	stream: StreamState;
}): { episode: number; move: MoveInFile } | null {
	if (at.spot.episode !== at.episode) return null;
	const holds = holdsOf(at.episode, at.served);
	return holds ? { episode: holds.last, move: moveIn(holds.split, at.stream) } : null;
}
