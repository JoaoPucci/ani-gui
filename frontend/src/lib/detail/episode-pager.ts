/**
 * How many pages the show page's episode grid has, and where its arrows
 * go.
 *
 * The count the source gives, or the announced one, ends the grid, and
 * Kitsu's list takes it on: every episode the list holds has a tile, so
 * the pages go to the last one listed in what was read of it. Only an
 * episode that is out does so past a count, as a page of episodes not
 * out yet is one the count keeps away. The pages of Kitsu's list a turn
 * reads, and the one it reads ahead, bring the rest. Nothing more is
 * asked for.
 */

import { listedEpisodes } from './listed-episodes';
import { gapOver, nothingOn, wholeNumbers, type ReadList } from './listed-rows';

/** What the pager knows of a show. */
export interface PagerList extends ReadList {
	/** How far the grid draws episodes the list may lack: the source's
	 *  count, or the announced one. Null when neither is known. */
	cap: number | null;
	/** The last episode known to be out, null for a show that is over. */
	out: number | null;
}

/** The last episode listed that takes the grid on, 0 for none. A list
 *  that starts past the count is numbered on from an earlier season: its
 *  episodes are the ones the count draws from 1. */
export function lastListedOut({ read, cap, out }: PagerList): number {
	const starts = wholeNumbers(read.get(1) ?? [])[0] ?? 1;
	if (cap && starts > cap) return 0;
	const upTo = cap && out !== null ? Math.max(cap, out) : Infinity;
	return Math.max(0, ...wholeNumbers([...read.values()].flat()).filter((n) => n <= upTo));
}

/** The pages the grid has. Null for a list nothing counts, which may go
 *  on past what was read of it. */
export function episodePages(list: PagerList): number | null {
	const { read, cap, pageSize } = list;
	const listed = Math.ceil(lastListedOut(list) / pageSize);
	if (cap) return Math.max(Math.ceil(cap / pageSize), listed);
	const short = listedEpisodes({ rows: read.get(1) ?? null, cap }) !== null;
	return short ? Math.max(1, listed) : null;
}

/** The page `step` (1 or -1) goes to from page `from`: the next one with
 *  an episode on it. */
function turn(list: PagerList, from: number, step: 1 | -1): number {
	const to = from + step;
	const counted = Math.ceil((list.cap ?? 0) / list.pageSize);
	const gap = to > counted ? gapOver(list, to) : null;
	if (gap === null) return to;
	const pageOf = (n: number) => Math.ceil(n / list.pageSize);
	return step === 1 ? pageOf(gap[1]) : Math.max(counted, pageOf(gap[0]));
}

/** The page after `from`, null when there is none. `full`: the grid's
 *  page holds as many episodes as it can, so a list nothing counts goes
 *  on for all that is known, until it was read past there. */
export function pageAfter(list: PagerList, from: number, full: boolean): number | null {
	const pages = episodePages(list);
	const to = turn(list, from, 1);
	if (pages !== null) return to <= pages ? to : null;
	if (lastListedOut(list) > from * list.pageSize) return to;
	return full && !nothingOn(list, to) ? to : null;
}

/** The page before `from`, null for the first. */
export function pageBefore(list: PagerList, from: number): number | null {
	return from <= 1 ? null : Math.max(1, turn(list, from, -1));
}
