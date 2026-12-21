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

/** How many episodes Kitsu's list counts the show by, null when it is
 *  not known to be whole: it may go on ($lib/detail/listed-episodes), or
 *  it stops short of an episode known to exist, one that has aired or
 *  the one playing. A list that holds no episodes counts none: the show
 *  has no count, not a count of 0. */
function listedWhole({ rows, cap, airing, playing }: KnownEpisodes): number | null {
	const listed = listedEpisodes({ rows, cap });
	const reaches = Math.max(airing?.aired ?? 0, Math.floor(playing ?? 0));
	return listed !== null && listed >= Math.max(1, reaches) ? listed : null;
}

/** The last episode to offer: the source's count, or where no check
 *  counted the show that of Kitsu's list, when the list is whole, else
 *  the announced total. None goes past what has aired, and with none of
 *  them what has aired is the count. Null when nothing counts the
 *  show. */
export function downloadTop(known: KnownEpisodes): number | null {
	return airedCap(known.playable ?? listedWhole(known) ?? known.announced, known.airing);
}
