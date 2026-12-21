/**
 * What the pages read of Kitsu's list hold for the show page's grid.
 *
 * The list is cut in pages by its rows and the grid by episode numbers,
 * so the two agree only while the list leaves no episode out.
 */

import { kitsuPagesForUiPage } from './episode-page-fetch';
import type { ListedRow } from './listed-episodes';

/** The list as far as it was read. */
export interface ReadList {
	/** Its pages read, by their number. */
	read: ReadonlyMap<number, readonly ListedRow[]>;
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

/** Whether the list was read as far as page `page`'s episodes can stand
 *  in it, and holds none of them in what was read. One not read from its
 *  start may hold them earlier, behind a gap as wide as a page of it. */
export function nothingOn({ read, pageSize, kitsuPageSize }: ReadList, page: number): boolean {
	const isOn = (n: number) => Math.ceil(n / pageSize) === page;
	return (
		kitsuPagesForUiPage(page, pageSize, kitsuPageSize).every((p) => read.has(p)) &&
		!wholeNumbers([...read.values()].flat()).some(isOn)
	);
}

/** The last episode listed before page `page` and the first one after
 *  it, when the list goes over that page with nothing on it. Read from
 *  pages of the list that follow each other: what lies between others
 *  is not known. */
export function gapOver({ read, pageSize }: ReadList, page: number): [number, number] | null {
	const [first, last] = [(page - 1) * pageSize + 1, page * pageSize];
	for (const [at, rows] of read) {
		const run = wholeNumbers([...rows, ...(read.get(at + 1) ?? [])]);
		const after = run.findIndex((n) => n >= first);
		if (after > 0 && run[after] > last) return [run[after - 1], run[after]];
	}
	return null;
}
