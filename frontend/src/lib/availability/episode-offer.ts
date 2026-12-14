/**
 * What an offer of the video sources says of a show's episodes beyond
 * its count, read the way the pages draw them.
 *
 * The count is the end of the run that plays from episode 1. Past it
 * an offer can say three more things: runs that play past a gap
 * (`alsoPlayable`), runs that exist and cannot be played now, whatever
 * the reason (`withheld`), and files that hold several episodes
 * (`joined`). The released answer says none of them, and a page with
 * none of them draws exactly as the released page does: every helper
 * here falls back to the count alone when it is handed `null`.
 */

import { beyondPlayable } from '$lib/detail/episode-caps';
import type { OfferJoined, OfferSpan } from './offer';

/** What an offer says of the episodes beyond its count. */
export interface OfferedEpisodes {
	/** Runs that play past a gap in the run from episode 1. */
	alsoPlayable: readonly OfferSpan[];
	/** Runs that exist and cannot be played now, for any reason. */
	withheld: readonly OfferSpan[];
	/** Files that hold several episodes, each once. */
	joined: readonly OfferJoined[];
}

/** Whether whole episode `n` lies in one of `spans`. */
export function inSpans(n: number, spans: readonly OfferSpan[]): boolean {
	void n;
	void spans;
	return false;
}

/**
 * Whether episode `n` is drawn as one that cannot be played right now:
 * past the count, as `beyondPlayable` has it, and not in a run the
 * offer says plays past a gap. With no offer, the count alone decides,
 * as on the released page.
 */
export function beyondOffered(
	n: number,
	count: number | null,
	offered: OfferedEpisodes | null
): boolean {
	void offered;
	return beyondPlayable(n, count);
}

/** The last episode that plays: the count, or the end of a run past a
 *  gap when that goes further. `null` while the count is not known. */
export function playableTop(count: number | null, offered: OfferedEpisodes | null): number | null {
	void offered;
	return count;
}

/** The file that holds several episodes and begins at episode `n`;
 *  `null` when none does. */
export function joinStartingAt(n: number, offered: OfferedEpisodes | null): OfferJoined | null {
	void n;
	void offered;
	return null;
}

/** Whether episode `n` is held inside a file that begins before it:
 *  its tile is the file's, and it draws none of its own. */
export function insideJoin(n: number, offered: OfferedEpisodes | null): boolean {
	void n;
	void offered;
	return false;
}

/** `episodes` less those inside a file that begins before them. */
export function withoutJoinedTails<T>(
	episodes: readonly T[],
	numberOf: (episode: T) => number | null,
	offered: OfferedEpisodes | null
): T[] {
	void numberOf;
	void offered;
	return [...episodes];
}

/** How a file that holds several episodes is numbered on its tile:
 *  its first and last episode. */
export function joinedRange(join: OfferJoined): string {
	void join;
	return '';
}

/** A file's length in whole minutes, at least one. */
export function joinedMinutes(join: OfferJoined): number {
	void join;
	return 0;
}

/**
 * Whether `episode`, the one a card would play, cannot be played right
 * now by what the offer says: a whole episode in a withheld run, or an
 * extra the offer no longer lists among `extras`. Anything the offer
 * does not say is not held: what is not known is never drawn as not
 * playable.
 */
export function heldEpisode(
	episode: number,
	offered: OfferedEpisodes | null,
	extras: readonly string[]
): boolean {
	void episode;
	void offered;
	void extras;
	return false;
}
