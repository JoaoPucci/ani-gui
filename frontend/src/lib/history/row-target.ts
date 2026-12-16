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

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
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
	/** Another page to read for the dated floor, or null. A card stopped
	 *  at the aired count may sit at the end of its page: the next page
	 *  holds whether the episode after is dated as out — the page the
	 *  show page reads to show it. */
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
	const stopped = cap !== null && cap !== count && nextEpisode === cap;
	const floorPage = stopped && pageOf(cap + 1) !== kitsuPage ? pageOf(cap + 1) : null;
	return { nextEpisode, kitsuPage, floorPage, target: `${match.id}|${kitsuPage}|${nextEpisode}` };
}
