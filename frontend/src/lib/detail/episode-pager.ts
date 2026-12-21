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

import { kitsuPagesForUiPage } from './episode-page-fetch';
import { listedEpisodes, type ListedRow } from './listed-episodes';

/** What the pager knows of a show. */
export interface PagerList {
	/** What was read of Kitsu's list, by its own pages. */
	read: ReadonlyMap<number, readonly ListedRow[]>;
	/** How far the grid draws episodes the list may lack: the source's
	 *  count, or the announced one. Null when neither is known. */
	cap: number | null;
	/** The last episode known to be out, null for a show that is over. */
	out: number | null;
	/** Episodes to a page of the grid, and rows to one of Kitsu's. */
	pageSize: number;
	kitsuPageSize: number;
}

/** The whole episodes of `rows`, in order. */
export function wholeNumbers(rows: readonly ListedRow[]): number[] {
	return rows
		.map((row) => row.number ?? row.relative_number ?? 0)
		.filter((n) => Number.isInteger(n) && n >= 1)
		.sort((a, b) => a - b);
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

/** Whether the list was read where page `page`'s episodes are, and holds
 *  none of them. */
function nothingOn({ read, pageSize, kitsuPageSize }: PagerList, page: number): boolean {
	const rows = kitsuPagesForUiPage(page, pageSize, kitsuPageSize).map((p) => read.get(p));
	const isOn = (n: number) => Math.ceil(n / pageSize) === page;
	return rows.every((r) => r !== undefined && !wholeNumbers(r).some(isOn));
}

/** The last episode listed before page `page` and the first one after
 *  it, when the list goes over that page with nothing on it. Read from
 *  pages of the list that follow each other: what lies between others
 *  is not known. */
function around({ read, pageSize }: PagerList, page: number): [number, number] | null {
	const [first, last] = [(page - 1) * pageSize + 1, page * pageSize];
	for (const [at, rows] of read) {
		const run = wholeNumbers([...rows, ...(read.get(at + 1) ?? [])]);
		const after = run.findIndex((n) => n >= first);
		if (after > 0 && run[after] > last) return [run[after - 1], run[after]];
	}
	return null;
}

/** The page `step` (1 or -1) goes to from page `from`: the next one with
 *  an episode on it. */
function turn(list: PagerList, from: number, step: 1 | -1): number {
	const to = from + step;
	const counted = Math.ceil((list.cap ?? 0) / list.pageSize);
	const gap = to > counted ? around(list, to) : null;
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

/** The rows read that belong on page `page` and are not in `rows`. The
 *  list is cut in pages by its rows, not their numbers, so one that
 *  leaves out an episode has later ones a page earlier than the grid
 *  looks. */
export function rowsMissed<E extends ListedRow>(
	read: ReadonlyMap<number, readonly E[]>,
	rows: readonly E[],
	page: number,
	pageSize: number
): E[] {
	const numberOf = (row: E) => row.number ?? row.relative_number ?? -1;
	const [first, last] = [(page - 1) * pageSize + 1, page * pageSize];
	const missed = new Map<number, E>();
	for (const row of [...read.values()].flat()) missed.set(numberOf(row), row);
	for (const row of rows) missed.delete(numberOf(row));
	return [...missed].filter(([n]) => n >= first && n <= last).map(([, row]) => row);
}
