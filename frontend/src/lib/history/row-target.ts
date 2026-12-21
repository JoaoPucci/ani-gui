/**
 * The episode a Continue card offers, and the Kitsu pages it reads for
 * it ($lib/history/row-ready).
 *
 * The episode is a Continue click's: the row's raw `ep_no` — not
 * resolveHistoryEntry.kitsuEpisode, which normalizes a malformed one
 * (`'abc'`, `'0'`, empty) to 1 and would advance the row to 2 — read
 * through `continueEpisode` (a recap's "7.5" stays 7.5, a missing one
 * collapses to episode 1), against the show page's cap (`resumeCap`):
 * an airing show's card stops at the aired count.
 */

import type { AiringStatus, KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import { resumeCap } from '$lib/detail/episode-caps';
import { continueEpisode } from '$lib/play/next-episode';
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

export function rowTarget(
	epNo: string,
	match: KitsuAnimeRef,
	playableCount: number | null,
	opts: {
		airing: AiringStatus | null;
		leftPartWay?: (kitsuId: string, episode: number) => boolean;
	}
): RowTarget {
	const count = playableCount ?? match.episode_count ?? null;
	const cap = resumeCap(playableCount, match.episode_count ?? null, opts.airing);
	const nextEpisode = continueEpisode(match.id, epNo, cap, opts.leftPartWay);
	const kitsuPage = pageOf(nextEpisode);
	// Stopped by the aired count — at it, or replaying past it.
	const stopped = cap !== null && cap !== count && nextEpisode >= cap;
	const after = pageOf(nextEpisode + 1);
	const floorPage = stopped && after !== kitsuPage ? after : null;
	return { nextEpisode, kitsuPage, floorPage, target: `${match.id}|${kitsuPage}|${nextEpisode}` };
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
