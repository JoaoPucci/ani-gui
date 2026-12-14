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
	return spans.some((span) => span.from <= n && n <= span.to);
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
	if (!beyondPlayable(n, count)) return false;
	return offered === null || !inSpans(Math.floor(n), offered.alsoPlayable);
}

/** The last episode that plays: the count, or the end of a run past a
 *  gap when that goes further. `null` while the count is not known. */
export function playableTop(count: number | null, offered: OfferedEpisodes | null): number | null {
	if (count === null) return null;
	return (offered?.alsoPlayable ?? []).reduce((top, span) => Math.max(top, span.to), count);
}

/** The last episode a Continue card may name: as far as episodes play,
 *  and on through every one held back, so the episode the viewer's
 *  history leads to is named while it cannot be played right now (an
 *  episode just aired that no source carries yet, a hole). `null`
 *  while the count is not known. */
export function heldTop(count: number | null, offered: OfferedEpisodes | null): number | null {
	const top = playableTop(count, offered);
	if (top === null) return null;
	return (offered?.withheld ?? []).reduce((end, span) => Math.max(end, span.to), top);
}

/** The file that holds several episodes and begins at episode `n`;
 *  `null` when none does. */
export function joinStartingAt(n: number, offered: OfferedEpisodes | null): OfferJoined | null {
	return offered?.joined.find((join) => join.first === n) ?? null;
}

/** Whether episode `n` is held inside a file that begins before it:
 *  its tile is the file's, and it draws none of its own. */
export function insideJoin(n: number, offered: OfferedEpisodes | null): boolean {
	if (!Number.isInteger(n)) return false;
	return (offered?.joined ?? []).some((join) => join.first < n && n <= join.last);
}

/** `episodes` less those inside a file that begins before them. */
export function withoutJoinedTails<T>(
	episodes: readonly T[],
	numberOf: (episode: T) => number | null,
	offered: OfferedEpisodes | null
): T[] {
	if (offered === null || offered.joined.length === 0) return [...episodes];
	return episodes.filter((episode) => {
		const n = numberOf(episode);
		return n === null || !insideJoin(n, offered);
	});
}

/** How a file that holds several episodes is numbered on its tile:
 *  its first and last episode. */
export function joinedRange(join: OfferJoined): string {
	return `${join.first}–${join.last}`;
}

/** A file's length in whole minutes, at least one. */
export function joinedMinutes(join: OfferJoined): number {
	return Math.max(1, Math.round(join.secs / 60));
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
	if (offered === null || !Number.isFinite(episode) || episode <= 0) return false;
	if (Number.isInteger(episode)) return inSpans(episode, offered.withheld);
	return !extras.some((tag) => Number(tag) === episode);
}
