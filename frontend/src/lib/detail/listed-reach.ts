/**
 * How far Kitsu's list takes the show page's grid, by what was read of it,
 * the count beside it and what is out ($lib/detail/episode-pager).
 */

import { listedEpisodes } from './listed-episodes';
import { wholeNumbers, type ReadList } from './listed-rows';

/** What the pager knows of a show. */
export interface PagerList extends ReadList {
	/** How far the grid draws episodes the list may lack: the source's
	 *  count, or the announced one. Null when neither is known. */
	cap: number | null;
	/** The last episode known to be out, null for a show that is over. */
	out: number | null;
	/** The episode whose tile stands for episode `n`: `n` itself, unless a
	 *  file holds it with the ones before it. */
	tileOf?: (n: number) => number;
}

/** The page of the grid that holds episode `n`'s tile. */
export const pageOf = ({ pageSize, tileOf }: PagerList, n: number) =>
	Math.ceil((tileOf?.(n) ?? n) / pageSize);

/** Whether the list ends on the grid's first page as far as that page
 *  says, with nothing counting it. */
export const short = ({ read, cap }: PagerList) =>
	!cap && listedEpisodes({ rows: read.get(1) ?? null, cap }) !== null;

/** The last episode that may take the grid on: past a count, or past a
 *  first page with a gap in it, only one that is out. */
export function lastOut(list: PagerList): number {
	const { cap, out } = list;
	return out !== null && (cap || short(list)) ? Math.max(cap ?? 0, out) : Infinity;
}

/** The last episode listed that takes the grid on, 0 for none. A list
 *  without episode 1 that holds no more than the count is numbered on
 *  from an earlier season: its episodes are the ones the count draws from
 *  1. */
export function lastListedOut(list: PagerList): number {
	const all = wholeNumbers([...list.read.values()].flat());
	const starts = wholeNumbers(list.read.get(1) ?? [])[0] ?? 1;
	if (starts > 1 && Math.max(...all) - starts < (list.cap ?? 0)) return 0;
	return Math.max(0, ...all.filter((n) => n <= lastOut(list)));
}
