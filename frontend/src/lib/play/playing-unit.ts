/**
 * The episodes the video playing holds, as its play said
 * ($lib/play/play-url-covers). With the video sources on, a play can say
 * its file goes on past the episode it was opened for (`covers`): the
 * player plays that video as one unit, named "Episodes 1–2" wherever
 * playback is in it, and steps from it to the episodes either side. A
 * play that said nothing of its file, or that its file holds its
 * episode alone, plays that episode.
 */

/** The first and last episode the video playing holds; the same one
 *  for a video of one episode. */
export interface PlayingUnit {
	first: number;
	last: number;
}

/** The unit a play of `episode` plays, its file going to `covers` as
 *  its play said (null: it said nothing). */
export function playingUnit(episode: number, covers: number | null): PlayingUnit {
	return { first: episode, last: covers !== null && covers > episode ? covers : episode };
}

/** The unit's episodes as the pages write a joined file's ("1–2"), or
 *  null for a video of one episode, which is named as before. */
export function unitRange(unit: PlayingUnit): string | null {
	return unit.last > unit.first ? `${unit.first}–${unit.last}` : null;
}

/** Whether episode `n` is one the unit's video holds: its own, and
 *  the whole episodes after it up to its last. An extra a source lists
 *  between them (1.5 beside a file of 1 and 2) plays on its own, as
 *  $lib/availability/episode-joins keeps it apart from a file's tail. */
export function unitHolds(unit: PlayingUnit, n: number): boolean {
	if (n === unit.first) return true;
	return Number.isInteger(n) && n > unit.first && n <= unit.last;
}

/** Whether a press on the strip's card for episode `n` switches: not
 *  when `n` is the episode playing, the card standing for it (`tile`, a
 *  joined file's first), or one the video playing holds as well. */
export function pickSwitches(n: number, episode: number, tile: number, unit: PlayingUnit): boolean {
	return n !== episode && n !== tile && !unitHolds(unit, n);
}
