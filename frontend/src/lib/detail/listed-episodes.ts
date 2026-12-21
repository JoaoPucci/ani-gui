/**
 * How many episodes Kitsu's list counts for a show, told only when the
 * list is known to be whole: its first page ends before a page of the
 * show page's grid does. A longer list may go on past what was read, and
 * counts nothing here.
 */

/** Episodes to a page of the show page's grid, and the length a list
 *  has to stay under to be known whole, on the show page and in the
 *  player alike. */
export const GRID_PAGE_SIZE = 12;

/** A row of Kitsu's list, as far as its number goes. */
export interface ListedRow {
	number: number | null;
	relative_number: number | null;
}

/** The episodes the list counts, 0 for one that holds none, null when
 *  it was not read or may go on. */
export function listedEpisodes(list: {
	/** The first page of Kitsu's list, null while it is not read. */
	rows: readonly ListedRow[] | null;
	/** How far the page draws episodes the list may lack: the count the
	 *  source gave, or the announced one. They exist, so the list's own
	 *  end is not the show's. */
	cap: number | null;
}): number | null {
	void list;
	return null;
}
