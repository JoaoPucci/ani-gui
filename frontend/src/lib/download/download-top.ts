/**
 * The last episode a page's download dialog offers, on the show page
 * and in the player.
 */

import type { AiringStatus } from '$lib/api';
import { airedCap } from '$lib/detail/episode-caps';
import { listedEpisodes, type ListedRow } from '$lib/detail/listed-episodes';

/** What the pages know of how far a show's downloads go. */
export interface KnownEpisodes {
	/** The last episode a source plays, null while no check counted it. */
	playable: number | null;
	/** The first page of Kitsu's list, null while it is not read. */
	rows: readonly ListedRow[] | null;
	/** The total Kitsu announces, null when it names none. */
	announced: number | null;
	/** How far the page draws its episodes ($lib/detail/episode-caps). */
	cap: number | null;
	airing: AiringStatus | null;
	/** The episode playing, null on a page that plays none. */
	playing: number | null;
}

/** How far the rows read say the show goes: the last episode numbered no
 *  higher than there are episodes among them, so a stray number raises
 *  nothing. 0 for a list that does not start at episode 1: one that
 *  numbers a season on from the season before says nothing of how far
 *  this one goes. */
function lastListed(rows: readonly ListedRow[] | null): number {
	const numbers = new Set(
		(rows ?? [])
			.map((row) => row.number ?? row.relative_number)
			.filter((n): n is number => n !== null && Number.isInteger(n) && n >= 1)
	);
	if (!numbers.has(1)) return 0;
	return Math.max(...[...numbers].filter((n) => n <= numbers.size));
}

/** The show's count where no check gave one. The announced total, or
 *  the last episode listed when the list has outrun it: what is listed
 *  is there. With none announced, Kitsu's list when that is known to be
 *  whole: it neither may go on ($lib/detail/listed-episodes) nor stops
 *  short of an episode known to exist, one that has aired or the one
 *  playing. A list that holds no episodes counts none: the show has no
 *  count, not a count of 0. */
function kitsuCount({ rows, announced, cap, airing, playing }: KnownEpisodes): number | null {
	if (announced !== null) return Math.max(announced, lastListed(rows));
	const listed = listedEpisodes({ rows, cap }) || null;
	const known = Math.max(airing?.aired ?? 0, Math.floor(playing ?? 0));
	return listed !== null && listed >= known ? listed : null;
}

/** The last episode to offer: the source's count, else Kitsu's. Neither
 *  goes past what has aired, and with neither what has aired is the
 *  count. Kitsu's and what has aired give way to the episode playing,
 *  which is out whatever they say. Null when nothing counts the show. */
export function downloadTop(known: KnownEpisodes): number | null {
	const { playable, airing, playing } = known;
	if (playable !== null) return airedCap(playable, airing);
	const top = airedCap(kitsuCount(known), airing);
	return top === null ? null : Math.max(top, Math.floor(playing ?? 0));
}
