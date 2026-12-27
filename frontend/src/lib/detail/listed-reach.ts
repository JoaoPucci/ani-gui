/**
 * How far Kitsu's list takes the show page's grid, by what was read of it,
 * the count beside it and what is out ($lib/detail/episode-pager).
 */

import { listedEpisodes, type ListedRow } from './listed-episodes';
import { wholeNumbers, type ReadList } from './listed-rows';
import { EPISODES_KITSU_PAGE_SIZE } from '$lib/history/resolve';

/** What the pager knows of a show. */
export interface PagerList extends ReadList {
	/** How far the grid draws episodes the list may lack: the source's
	 *  count, or the announced one. Null when neither is known. */
	cap: number | null;
	/** The last episode known to be out, null for a show that is over. */
	out: number | null;
}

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

/** Whether the list is numbered on from an earlier season: it starts on
 *  the count's last episode or past it, and not on 1. Its episodes are
 *  the ones the count draws from 1, so its numbers are not the grid's.
 *
 *  Where it starts is read off the first page read with a row on it:
 *  its first number, less a full page of Kitsu's for each page before
 *  it. That is exact on Kitsu's first page. On a later one, rows left
 *  out before it (Kitsu's, or ones the app drops for want of a title
 *  and a date) only make the list seem to start later. A list from 1
 *  with none left out at the head of that page seems to start at 1,
 *  whatever its count. */
export function numberedOn({
	read,
	cap,
	kitsuPageSize = EPISODES_KITSU_PAGE_SIZE
}: Pick<PagerList, 'read' | 'cap'> & { kitsuPageSize?: number }): boolean {
	const first = [...read]
		.sort(([a], [b]) => a - b)
		.map(([at, rows]) => [at, wholeNumbers(rows)[0]] as const)
		.find(([, n]) => n !== undefined);
	if (!cap || !first) return false;
	const [at, n] = first;
	const starts = (n ?? 0) - kitsuPageSize * (at - 1);
	return starts > 1 && starts >= cap;
}

/** The pages read whose rows stand for the episodes of their numbers, to
 *  look an episode's row up by its number: none of a list numbered on. */
export function pagesByNumber<E extends ListedRow>(list: {
	read: ReadonlyMap<number, readonly E[]>;
	cap: number | null;
}): Iterable<readonly E[]> {
	return numberedOn(list) ? [] : list.read.values();
}

/** The rows of `page`, one of Kitsu's pages read alone, that stand for
 *  the episodes of their numbers against `cap`: none of a list numbered
 *  on ({@link numberedOn}). */
export function pageByNumber<E extends ListedRow>(
	page: number,
	rows: readonly E[],
	cap: number | null
): readonly E[] {
	return numberedOn({ read: new Map([[page, rows]]), cap }) ? [] : rows;
}

/** The last episode listed that takes the grid on, 0 for none, as for a
 *  list numbered on. */
export function lastListedOut(list: PagerList): number {
	if (numberedOn(list)) return 0;
	const all = wholeNumbers([...list.read.values()].flat());
	return Math.max(0, ...all.filter((n) => n <= lastOut(list)));
}

/** Whether the list was read past its end: a page of it holds nothing,
 *  and none read after it does. A short page is not the end, as the rows
 *  Kitsu gives neither title nor date are left out of it. */
export function readToEnd({ read }: ReadList): boolean {
	const last = Math.max(0, ...[...read].filter(([, rows]) => rows.length > 0).map(([at]) => at));
	return [...read.keys()].some((at) => at > last);
}

/** Whether `rows`, the page of the list that goes to episode `end`, is
 *  every episode of it up to the count and no other, with room left on it.
 *  Any other short page may only lack the rows Kitsu gives neither title nor
 *  date. */
export function endsAtCount(
	{ cap, kitsuPageSize }: PagerList,
	rows: readonly ListedRow[],
	end: number
): boolean {
	const before = end - kitsuPageSize;
	const there = wholeNumbers(rows);
	const all = there.every((n, i) => n === before + 1 + i);
	return !!cap && cap < end && all && there.length === cap - before;
}

/** The last episode the page knows of, by the count or by the list. How
 *  far the list goes is known only as it is read. */
export const lastKnown = (list: PagerList): number => Math.max(list.cap ?? 0, lastListedOut(list));

/** Whether what was read of the list goes over episode `n`, from one no
 *  later to one after it, with nothing unread between. */
export function readPast({ read }: ReadList, n: number): boolean {
	return [...read].some(([at, rows]) => {
		const run = wholeNumbers([...rows, ...(read.get(at + 1) ?? [])]);
		return run.length > 0 && run[0] <= n && run[run.length - 1] > n;
	});
}
