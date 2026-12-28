/**
 * Whether Kitsu's list is numbered on from an earlier season, and the
 * rows of it that stand for the episodes of their numbers. Split from
 * $lib/detail/listed-reach, which re-exports it.
 */

import type { ListedRow } from './listed-episodes';
import { wholeNumbers } from './listed-rows';
import type { PagerList } from './listed-reach';
import { EPISODES_KITSU_PAGE_SIZE } from '$lib/history/resolve';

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

/** Whether the rows of `page`, one of Kitsu's pages read alone, stand
 *  for the episodes of their numbers with no count to read them against:
 *  the list seems to start on 1 ({@link numberedOn}), so no count could
 *  tell it numbered on. A page that seems to start later may be numbered
 *  on from an earlier season, and only a count tells. */
export function byNumberWithoutCount<E extends ListedRow>(
	page: number,
	rows: readonly E[],
	kitsuPageSize = EPISODES_KITSU_PAGE_SIZE
): boolean {
	return !numberedOn({ read: new Map([[page, rows]]), cap: 1, kitsuPageSize });
}
