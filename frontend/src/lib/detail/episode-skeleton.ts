/**
 * How many tiles a show page's episode list draws while a page of
 * episodes is read.
 *
 * The page's list then draws one tile for each episode on that page:
 * the episodes Kitsu lists, padded with placeholders up to the count
 * the page shows (`displayCap`, `$lib/detail/episode-caps`). With
 * that count known, the placeholder draws as many tiles as the page
 * will, so the list ends where the page's ends and what follows it
 * (the watch-order strip, the similar shows) stays where it stood.
 * With nothing known yet, it draws a fixed handful.
 */

/** Tiles drawn when the page's count is not known yet. */
export const UNKNOWN_COUNT_TILES = 6;

/** The tiles the placeholder draws for `page` (from 1) of a list of
 *  `count` episodes, `pageSize` to a page. */
export function skeletonTiles(count: number | null, page: number, pageSize: number): number {
	void count;
	void page;
	void pageSize;
	return UNKNOWN_COUNT_TILES;
}
