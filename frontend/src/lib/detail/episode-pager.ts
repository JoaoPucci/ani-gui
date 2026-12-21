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

/** The last episode that may take the grid on: past a count, only one
 *  that is out. */
function lastOut({ cap, out }: PagerList): number {
	return cap && out !== null ? Math.max(cap, out) : Infinity;
}

/** The last episode listed that takes the grid on, 0 for none. A list
 *  that starts past the count is numbered on from an earlier season: its
 *  episodes are the ones the count draws from 1. */
export function lastListedOut(list: PagerList): number {
	const { read, cap } = list;
	const starts = wholeNumbers(read.get(1) ?? [])[0] ?? 1;
	if (cap && starts > cap) return 0;
	const all = wholeNumbers([...read.values()].flat());
	return Math.max(0, ...all.filter((n) => n <= lastOut(list)));
}

/** The pages the count draws, 0 while there is none. */
const countedPages = ({ cap, pageSize }: PagerList) => Math.ceil((cap ?? 0) / pageSize);

/** The pages the grid has. Null for a list that may go on past what was
 *  read of it: one nothing counts, or one already past its count. */
export function episodePages(list: PagerList): number | null {
	const { read, cap, pageSize } = list;
	const listed = Math.ceil(lastListedOut(list) / pageSize);
	const counted = countedPages(list);
	if (!cap && listedEpisodes({ rows: read.get(1) ?? null, cap }) === null) return null;
	const goesOn = cap && listed > counted && lastOut(list) > listed * pageSize;
	if (goesOn && !nothingOn(list, listed + 1)) return null;
	return Math.max(1, counted, listed);
}

/** The page `step` (1 or -1) goes to from page `from`: the next one with
 *  an episode on it. */
function turn(list: PagerList, from: number, step: 1 | -1): number {
	const to = from + step;
	const counted = countedPages(list);
	const gap = to > counted ? gapOver(list, to) : null;
	if (gap === null) return to;
	const pageOf = (n: number) => Math.ceil(n / list.pageSize);
	return step === 1 ? pageOf(gap[1]) : Math.max(counted, pageOf(gap[0]));
}

/** The page after `from`, null when there is none. `full`: the grid's
 *  page holds as many episodes as it can, so a list that may go on does
 *  for all that is known, until it was read past there. */
export function pageAfter(list: PagerList, from: number, full: boolean): number | null {
	const to = turn(list, from, 1);
	if (to <= countedPages(list) || lastListedOut(list) > from * list.pageSize) return to;
	return episodePages(list) === null && full && !nothingOn(list, to) ? to : null;
}

/** The page before `from`, null for the first. */
export function pageBefore(list: PagerList, from: number): number | null {
	return from <= 1 ? null : Math.max(1, turn(list, from, -1));
}
