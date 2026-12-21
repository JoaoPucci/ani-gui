/**
 * The Kitsu pages a Continue card reads for the episode it offers
 * ($lib/history/row-ready).
 *
 * The episode is the backend's answer for the row at the card's cap
 * (`POST /api/availability/steps`), the show page's (`resumeCap`): an
 * airing show's card stops at the aired count.
 */

import type { KitsuEpisode } from '$lib/api';
import { EPISODES_KITSU_PAGE_SIZE } from './resolve';

/** The Kitsu episode page holding episode `n`. */
export const pageOf = (n: number): number => Math.max(1, Math.ceil(n / EPISODES_KITSU_PAGE_SIZE));

export interface RowTarget {
	/** The episode the card offers. */
	nextEpisode: number;
	/** The Kitsu page holding it. */
	kitsuPage: number;
	/** Another page to read for the dated floor, or null. A card the
	 *  aired count stops — at it, or replaying past it — may sit at the
	 *  end of its page: the next page holds whether the episode after
	 *  the card's is dated as out — the page the show page reads to show
	 *  it. */
	floorPage: number | null;
	/** The request key the episode and its page make. */
	target: string;
}

/** The pages for `nextEpisode`, the episode a card of `kitsuId` offers
 *  at `cap`: the count it would ask with (`counted`, raised past a gap
 *  and through the episodes held back) stopped at the aired count. */
export function rowTarget(
	kitsuId: string,
	nextEpisode: number,
	caps: { counted: number | null; cap: number | null }
): RowTarget {
	const { counted, cap } = caps;
	const kitsuPage = pageOf(nextEpisode);
	// Stopped by the aired count — at it, or replaying past it.
	const stopped = cap !== null && cap !== counted && nextEpisode >= cap;
	const after = pageOf(nextEpisode + 1);
	const floorPage = stopped && after !== kitsuPage ? after : null;
	return { nextEpisode, kitsuPage, floorPage, target: `${kitsuId}|${kitsuPage}|${nextEpisode}` };
}

/**
 * Reads floor pages (`RowTarget.floorPage`) through `read`, each show's
 * page once while its read is out or has answered — whichever card or
 * fire asked — and again after one that failed.
 */
export function createFloorReads(
	read: (kitsuId: string, page: number) => Promise<void>
): (kitsuId: string, page: number | null) => void {
	const asked = new Set<string>();
	return (kitsuId, page) => {
		if (page === null) return;
		const key = `${kitsuId}|${page}`;
		if (asked.has(key)) return;
		asked.add(key);
		read(kitsuId, page).catch(() => asked.delete(key));
	};
}

/** The episode a card shows for `n` among a page's `eps`: by its
 *  number, else by its number within its season; null when the page
 *  has neither. */
export function pickEpisode(eps: KitsuEpisode[], n: number): KitsuEpisode | null {
	return eps.find((e) => e.number === n) ?? eps.find((e) => e.relative_number === n) ?? null;
}
