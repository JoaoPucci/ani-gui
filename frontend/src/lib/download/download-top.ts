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

/** The last episode to offer: the source's count, or where no check
 *  counted the show that of Kitsu's list, when the list is whole
 *  ($lib/detail/listed-episodes), else the announced total. None goes
 *  past what has aired, and with none of them what has aired is the
 *  count. A list that holds no episodes counts none: the show has no
 *  count, not a count of 0. Null when nothing counts the show. */
export function downloadTop(known: KnownEpisodes): number | null {
	const { playable, rows, announced, cap, airing } = known;
	const count = playable ?? (listedEpisodes({ rows, cap }) || announced);
	return airedCap(count, airing);
}
