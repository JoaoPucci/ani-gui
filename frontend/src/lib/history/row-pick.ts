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

/** Whether `ep`, named among `rows` of Kitsu's page `page` read against
 *  `listCap`, is no row for want of a count: with none, the page may be
 *  numbered on and names no row ({@link pickOnPage}). */
export function noRowForWantOfCount(
	ep: KitsuEpisode | null,
	listCap: number | null,
	page: number,
	rows: KitsuEpisode[]
): boolean {
	return ep === null && listCap === null && !byNumberWithoutCount(page, rows);
}

/** Hands the card `entryId` its episode `ep` for `forEpisode`, saying
 *  first whether it is no row for want of a count (`noRow`). */
export function nameEpisode(
	deps: {
		setEpisode: (entryId: string, episode: KitsuEpisode | null, forEpisode: number) => void;
		noRowForWantOfCount?: (entryId: string, noRow: boolean) => void;
	},
	entryId: string,
	ep: KitsuEpisode | null,
	forEpisode: number,
	noRow: boolean
): void {
	deps.noRowForWantOfCount?.(entryId, noRow);
	deps.setEpisode(entryId, ep, forEpisode);
}
