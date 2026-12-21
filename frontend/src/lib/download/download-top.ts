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

/** The show's count where no check gave one: Kitsu's list, when that is
 *  known to be whole, else the announced total. A list is not whole when
 *  it may go on ($lib/detail/listed-episodes), or stops short of an
 *  episode known to exist, one that has aired or the one playing. What it
 *  does list is there all the same, so a total it has outrun gives way to
 *  it. A list that holds no episodes counts none: the show has no count,
 *  not a count of 0. */
function kitsuCount({ rows, announced, cap, airing, playing }: KnownEpisodes): number | null {
	const listed = listedEpisodes({ rows, cap }) || null;
	if (listed === null) return announced;
	const known = Math.max(airing?.aired ?? 0, Math.floor(playing ?? 0));
	if (listed >= known) return listed;
	return announced === null ? null : Math.max(announced, listed);
}

/** The last episode to offer: the source's count, else Kitsu's. Neither
 *  goes past what has aired, and with neither what has aired is the
 *  count. Null when nothing counts the show. */
export function downloadTop(known: KnownEpisodes): number | null {
	return airedCap(known.playable ?? kitsuCount(known), known.airing);
}
