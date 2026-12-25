/**
 * How many pages the show page's episode grid has, and where its arrows
 * go.
 *
 * The count the source gives, or the announced one, ends the grid, and
 * Kitsu's list takes it on: every episode the list holds has a tile, so
 * the pages go to the last one listed in what was read of it. Only an
 * episode that is out does so past a count, as a page of episodes not
 * out yet is one the count keeps away. The pages of Kitsu's list a turn
 * reads, and the one it reads ahead, bring the rest, and
 * $lib/detail/beyond-page says what is read past them.
 */

import {
	lastKnown,
	lastListedOut,
	lastOut,
	readPast,
	readToEnd,
	short,
	type PagerList
} from './listed-reach';
import { gapOver, nothingOn, pageOf } from './listed-rows';

export { lastKnown, lastListedOut, type PagerList };

/** The last page known to have an episode on it. */
export function lastPageKnown(list: PagerList): number {
	return Math.max(1, pageOf(list, list.cap ?? 0), pageOf(list, lastListedOut(list)));
}

/** The pages the grid has. Null for a list that may go on past what was
 *  read of it: one nothing counts, or one already past its count. */
export function episodePages(list: PagerList): number | null {
	const known = lastPageKnown(list);
	const may = list.cap ? known > pageOf(list, list.cap) : !short(list);
	const out = lastOut(list);
	const goesOn = may && out > known * list.pageSize && !readPast(list, out);
	return goesOn && !(list.cap && nothingOn(list, known + 1)) ? null : known;
}

/** The page a jump to page `to` lands on. No further than the last one
 *  known to have an episode, but for a list nothing counts that was not
 *  read to its end, where nothing says how far it goes. */
export function jumpPage(list: PagerList, to: number): number {
	const open = !list.cap && episodePages(list) === null && !readToEnd(list);
	return open ? to : Math.min(to, lastPageKnown(list));
}

/** The page a jump to episode `n` follows it to from page `from`, as more
 *  is known: the episode's own once it is there, or back to the last one
 *  there is. */
export function followPage(list: PagerList, n: number, from: number): number {
	const own = pageOf(list, n);
	const to = jumpPage(list, own);
	return to === own ? to : Math.min(to, from);
}

/** The page `step` (1 or -1) goes to from page `from`: the next one with
 *  an episode on it. */
function turn(list: PagerList, from: number, step: 1 | -1): number {
	const to = from + step;
	const counted = pageOf(list, list.cap ?? 0);
	const gap = to > counted ? gapOver(list, to) : null;
	if (gap === null) return to;
	return step === 1 ? pageOf(list, gap[1]) : Math.max(counted, pageOf(list, gap[0]));
}

/** The page after `from`, null when there is none. `full`: the grid's
 *  page holds as many episodes as it can, so a list that may go on does
 *  for all that is known, until it was read past there. */
export function pageAfter(list: PagerList, from: number, full: boolean): number | null {
	const to = turn(list, from, 1);
	if (from < lastPageKnown(list)) return to;
	return episodePages(list) === null && full && !nothingOn(list, to) ? to : null;
}

/** The page before `from`, null for the first. From past the end, the
 *  last one there is. */
export function pageBefore(list: PagerList, from: number): number | null {
	return from <= 1 ? null : jumpPage(list, Math.max(1, turn(list, from, -1)));
}
