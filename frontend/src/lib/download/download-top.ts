/**
 * The last episode a page's download dialog offers, on the show page
 * and in the player.
 */

import type { AiringStatus } from '$lib/api';
import { airedCap } from '$lib/detail/episode-caps';
import { GRID_PAGE_SIZE, listedEpisodes, type ListedRow } from '$lib/detail/listed-episodes';
import { EPISODES_KITSU_PAGE_SIZE } from '$lib/history/resolve';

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
	/** It plays in the other audio than the one downloaded: the show has
	 *  the episode, and the audio downloaded may not. */
	inOther: boolean;
	/** The video sources' rollout switch is on. */
	sourcesOn: boolean;
	/** A read of Kitsu's list is still out and waited on
	 *  ($lib/download/count-wait `listStillOut`). */
	listOut: boolean;
}

/** The whole episodes among the rows. A number past the page of the list
 *  they were read on is left out, since a stray one can stand in it. */
function wholeListed(rows: readonly ListedRow[] | null): number[] {
	return (rows ?? [])
		.map((row) => row.number ?? row.relative_number)
		.filter(
			(n): n is number =>
				n !== null && Number.isInteger(n) && n >= 1 && n <= EPISODES_KITSU_PAGE_SIZE
		);
}

/** The last episode listed, to go beside an announced total. 0 for a list
 *  that does not start at episode 1: one that numbers a season on from the
 *  season before says nothing of how far this one goes. */
function lastListed(listed: readonly number[]): number {
	return listed.includes(1) ? Math.max(...listed) : 0;
}

/** The show's count by what Kitsu says of it. The announced total, or
 *  the last episode on the list's first page when that is further on:
 *  what is listed is there. With none announced, Kitsu's list when that
 *  is taken for whole: it neither may go on ($lib/detail/listed-episodes)
 *  nor stops short of the episode playing. One that holds an episode past
 *  a page of the grid may go on, however few it counts. A list that holds
 *  no episodes counts none: the show has no count, not a count of 0. */
function kitsuCount({ rows, announced, cap, playing }: KnownEpisodes): number | null {
	const listed = wholeListed(rows);
	if (announced !== null) return Math.max(announced, lastListed(listed));
	const counted = listedEpisodes({ rows, cap }) || null;
	if (counted === null || listed.some((n) => n > GRID_PAGE_SIZE)) return null;
	// The list may leave episodes out before its last, the first one too.
	const last = Math.max(counted, ...listed);
	return last >= Math.floor(playing ?? 0) ? last : null;
}

/** The smaller of two counts, either one where the other is unknown. */
function smaller(a: number | null, b: number | null): number | null {
	if (a === null) return b;
	return b === null ? a : Math.min(a, b);
}

/** The last episode to offer. With the video sources on, the count
 *  their check gave, no further than what has aired: it shows they have
 *  the episodes, past Kitsu's count when a season ran long. Otherwise
 *  the smaller of the source's count and Kitsu's, and what has aired
 *  only lowers that: an airing schedule can be a longer entry's than the
 *  season on the page. With neither count, what has aired, where that
 *  is known, once Kitsu's list is read: the list may lower it. Once
 *  anything counts the show, the episode playing in the audio downloaded
 *  raises the count, which it is out whatever they say, though never
 *  past what a source counts in that audio. Null when nothing counts the
 *  show, or only what has aired while the list is still being read. */
export function downloadTop(known: KnownEpisodes): number | null {
	const { playable, airing, playing, inOther, sourcesOn, listOut } = known;
	const counted = sourcesOn && playable !== null ? playable : smaller(playable, kitsuCount(known));
	if (counted === null && listOut) return null;
	const top = airedCap(counted, airing);
	if (top === null || inOther) return top;
	return smaller(playable, Math.max(top, Math.floor(playing ?? 0)));
}
