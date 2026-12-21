/**
 * Which page of Kitsu's list the show page reads next, past the ones a
 * page of its grid reads by itself.
 *
 * The list is cut in pages by its rows, the grid by episode numbers. Two
 * things go unseen for that:
 *
 * - The episode after a count, where the count ends the grid at the end
 *   of a page of the list: no row read says that the list goes on.
 * - Episodes behind a gap wider than a page of the list, on a grid page
 *   opened straight: they are earlier in the list than their numbers say.
 *   The list is in order, so they are looked for by halving.
 *
 * What was read is all this goes by, so each answer moves it on, and
 * `$lib/detail/beyond-reads` asks, one page at a time.
 */

import { kitsuPagesForUiPage } from './episode-page-fetch';
import { episodePages } from './episode-pager';
import type { ListedRow } from './listed-episodes';
import { lastListedOut, lastOut, readPast, type PagerList } from './listed-reach';
import { wholeNumbers, type ReadList } from './listed-rows';

/** The page of the list to read next for page `page` of the grid, null
 *  for none. */
export function pageBeyond(list: PagerList, page: number): number | null {
	return pageBehind(list, page) ?? pageAfterCount(list, page);
}

/** The one after the count, on the grid's last page, unless the list was
 *  seen to end there. */
function pageAfterCount(list: PagerList, page: number): number | null {
	const end = page * list.pageSize;
	const at = end / list.kitsuPageSize;
	const rows = list.read.get(at) ?? [];
	if (!rows.length || list.read.has(at + 1) || episodePages(list) !== page) return null;
	if (endsAtCount(list, rows, end)) return null;
	const out = lastOut(list);
	return out > end && !readPast(list, out) && lastListedOut(list) > 0 ? at + 1 : null;
}

/** Whether `rows`, the page of the list that goes to episode `end`, has all
 *  the count's episodes and stops there, with room left on it. Any other
 *  short page may only lack the rows Kitsu gives neither title nor date. */
function endsAtCount(
	{ cap, kitsuPageSize }: PagerList,
	rows: readonly ListedRow[],
	end: number
): boolean {
	const last = wholeNumbers(rows).at(-1) ?? 0;
	return !!cap && rows.length < kitsuPageSize && last >= cap && last < end;
}

/** One that may hold the page's episodes earlier than their numbers say. */
function pageBehind(list: PagerList, page: number): number | null {
	const { read, pageSize, kitsuPageSize } = list;
	const own = kitsuPagesForUiPage(page, pageSize, kitsuPageSize);
	const first = (page - 1) * pageSize + 1;
	if (!own.every((p) => read.has(p)) || !lacks(list, own[0], first)) return null;
	const pages = readPages(list);
	if (!ascending(pages)) return null;
	const from = pages.findLast(([, numbers]) => numbers[0] <= first)?.[0] ?? 0;
	const [to, after] = pages.find(([at]) => at > from) ?? [0, []];
	// As many episodes are missing before that page as its first is ahead
	// of its place, so the page's own stand no further back than that.
	const ahead = after.length ? after[0] - (to - 1) * kitsuPageSize - 1 : first;
	const least = Math.floor((first - 2 - ahead) / kitsuPageSize) + 1;
	const start = Math.max(from + 1, least);
	return start < to ? Math.floor((start + to) / 2) : null;
}

/** Whether the grid's page may lack episodes: its first page of the list,
 *  `at`, starts past its first episode, and the count does not draw it.
 *  One the count ends on, with none of its own listed, is taken as past
 *  the list's end: a source is often ahead of the list. */
function lacks(list: PagerList, at: number, first: number): boolean {
	const cap = list.cap ?? 0;
	const starts = wholeNumbers(list.read.get(at) ?? [])[0];
	return starts === undefined ? cap < first : starts > first && cap < first + list.pageSize - 1;
}

/** The pages read, in the list's order, with their episodes. */
const readPages = ({ read }: ReadList): [number, number[]][] =>
	[...read]
		.map(([at, rows]): [number, number[]] => [at, wholeNumbers(rows)])
		.sort(([a], [b]) => a - b);

/** Whether each page's episodes come after those of the ones before it. */
function ascending(pages: [number, number[]][]): boolean {
	const all = pages.flatMap(([, numbers]) => numbers);
	return all.every((n, i) => i === 0 || n > all[i - 1]);
}
