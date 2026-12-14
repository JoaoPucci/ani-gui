/**
 * How many tiles a show page's episode list draws while a page of
 * episodes is read, and which episodes it numbers when a read left it
 * nothing to show (`fallbackEpisodeNumbers`).
 *
 * The page's list then draws one tile for each episode on that page:
 * the episodes Kitsu lists, padded with placeholders up to the count
 * the page shows (`displayCap`, `$lib/detail/episode-caps`). With
 * that count known, the placeholder draws one tile for each of those,
 * so for most shows the list ends where the page's ends and what
 * follows it (the watch-order strip, the similar shows) stays where it
 * stood. It does not know of the recaps listed beside the episodes,
 * nor of episodes Kitsu lists past what the provider has, and its
 * tiles are as tall as a tile with a one-line title: the list grows
 * for those. With nothing known yet, it draws a fixed handful.
 */

/** Tiles drawn when the page's count is not known yet. */
export const UNKNOWN_COUNT_TILES = 6;

/** The tiles the placeholder draws for `page` (from 1) of a list of
 *  `count` episodes, `pageSize` to a page. */
export function skeletonTiles(count: number | null, page: number, pageSize: number): number {
	if (count === null || count < 1) return UNKNOWN_COUNT_TILES;
	const left = count - (Math.max(1, page) - 1) * pageSize;
	return Math.min(pageSize, Math.max(1, left));
}

/** The episode numbers the grid's numbered fallback draws for `page`
 *  (from 1) when it has no episodes to show, of a list of `count`
 *  episodes (null or 0 when not known), `pageSize` to a page: the page's
 *  own, up to the count. A page past the count draws none, nor does a
 *  page whose episode numbers are past the safe integers. */
export function fallbackEpisodeNumbers(
	count: number | null,
	page: number,
	pageSize: number
): number[] {
	// 0 is no count, as for the placeholder above.
	const known = count !== null && count >= 1 ? count : Infinity;
	const first = (Math.max(1, page) - 1) * pageSize + 1;
	// Past 2^53, n + 1 === n: a page there has no episodes to number.
	if (!Number.isSafeInteger(first) || !Number.isSafeInteger(first + pageSize - 1)) return [];
	const last = Math.min(first + pageSize - 1, known);
	const out: number[] = [];
	// Counted by tile, never by episode number.
	for (let k = 0; k < pageSize && first + k <= last; k++) out.push(first + k);
	return out;
}
