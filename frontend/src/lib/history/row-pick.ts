/**
 * The episode a Continue card names among a page of Kitsu's list
 * ($lib/history/row-episode), read against the count its page is read
 * against. Split from row-episode for the per-file complexity bar, and
 * re-exported there.
 */

import type { KitsuEpisode } from '$lib/api';
import { pickEpisode, pickInSeason } from './row-target';
import { byNumberWithoutCount, pageByNumber } from '$lib/detail/listed-reach';

/** The episode a card shows for `n` among `eps`, Kitsu's page `page`,
 *  read against `listCap`: a list numbered on from an earlier season
 *  names no episode by the number of a row of it
 *  ($lib/detail/listed-reach `pageByNumber`). With no count, a page that
 *  may be so numbered names none at all
 *  ($lib/detail/listed-reach `byNumberWithoutCount`). */
export function pickOnPage(
	eps: KitsuEpisode[],
	n: number,
	page: number,
	listCap: number | null
): KitsuEpisode | null {
	if (listCap === null && !byNumberWithoutCount(page, eps)) return null;
	return pageByNumber(page, eps, listCap) === eps ? pickEpisode(eps, n) : pickInSeason(eps, n);
}
