/**
 * What the download dialog waits on before it names what it would
 * download: a check of the episodes it offers, Range's own question, or
 * a count for All. The show page and the player say whether the show's
 * count can still move (`countAwaited`); while none is known the dialog
 * says it is checking, and it waits only where it needs the count.
 */

/** Whether the count the show page's dialog goes by can still move: the
 *  show's answer is not all in, or nothing counts the show yet and
 *  Kitsu's list is being read, for the first time or again after it
 *  failed. The list can only lower a count that is known, and a turn of
 *  the grid away from its first page brings none. */
export function countStillOut(page: {
	/** The show's answer is all in, any source read behind it included. */
	settled: boolean;
	/** The count known, null when nothing counts the show. */
	count: number | null;
	/** Kitsu's list: whether a read of it landed, whether the last one
	 *  failed, and whether one is out. */
	list: { landed: boolean; failed: boolean; loading: boolean };
}): boolean {
	const { settled, count, list } = page;
	if (!settled) return true;
	return count === null && (!list.landed || (list.failed && list.loading));
}

/** Whether the dialog names nothing yet in the mode it is in: the
 *  episodes it offers are being checked again, Range's opening range is
 *  out, or All has no count and one can still come. "This episode" waits
 *  on nothing. */
export function namesNothingYet(dialog: {
	mode: 'this' | 'all' | 'range';
	countPending: boolean;
	countAwaited: boolean;
	rangeAsking: boolean;
	maxEpisode: number | null;
}): boolean {
	const { mode, countPending, countAwaited, rangeAsking, maxEpisode } = dialog;
	if (mode === 'this') return false;
	if (countPending) return true;
	return mode === 'range' ? rangeAsking : countAwaited && !maxEpisode;
}
