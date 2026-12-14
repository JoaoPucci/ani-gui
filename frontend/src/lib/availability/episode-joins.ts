/**
 * Files that hold several episodes, as an offer of the video sources
 * names them (`joined`), read the way the pages draw them: one tile at
 * the file's first episode, numbered by its first and last, and none
 * for the episodes after its first. With no offer (`null`) nothing is
 * joined, as on the released page.
 */

import type { OfferedEpisodes } from './episode-offer';
import type { OfferJoined } from './offer';

/** `offered` as the copy `copy` of the show is drawn: the joins are the
 *  numbered copy's, so a page playing another copy draws none of them
 *  and keeps the rest. A page naming no copy, or the standard one,
 *  plays the numbered copy. */
export function joinsInCopy(
	offered: OfferedEpisodes | null,
	copy: string | null | undefined
): OfferedEpisodes | null {
	if (offered === null || copy === null || copy === undefined || copy === 'standard')
		return offered;
	return offered.joined.length === 0 ? offered : { ...offered, joined: [] };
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

/** The episode whose tile stands for episode `n`: the first of the file
 *  that holds it, when a file begins before it, else `n` itself. */
export function tileOf(n: number, offered: OfferedEpisodes | null): number {
	if (!insideJoin(n, offered)) return n;
	return offered?.joined.find((join) => join.first < n && n <= join.last)?.first ?? n;
}
