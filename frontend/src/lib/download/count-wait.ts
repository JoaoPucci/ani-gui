/**
 * What the download dialog waits on before it names what it would
 * download: a check of the episodes it offers, Range's own question, or
 * a count for All. The show page and the player say whether the show's
 * count can still move (`countAwaited`); while none is known the dialog
 * says it is checking, and it waits only where it needs the count.
 */

/** Whether the count a page's dialog goes by can still move: the show's
 *  answer is not all in, or nothing counts the show yet and Kitsu's list
 *  is being read, for the first time or again after it failed. The list
 *  is not waited on for a count that is known, and a turn of the
 *  episodes to a later page brings none. */
export function countStillOut(page: {
	/** The show's answer is all in, any source read behind it included, or
	 *  is waited on no more. */
	settled: boolean;
	/** It is all in, and no source has the show in the page's audio: no
	 *  count is to come of it. */
	none: boolean;
	/** The count known, null when nothing counts the show. */
	count: number | null;
	/** Kitsu's list: whether a read of it landed, whether the last one
	 *  failed, whether one is out, and whether the page waits on that one
	 *  no more ($lib/download/check-wait). */
	list: { landed: boolean; failed: boolean; loading: boolean; givenUp: boolean };
}): boolean {
	const { settled, none, count, list } = page;
	if (!settled) return true;
	if (none || count !== null) return false;
	return listStillOut(list);
}

/** Whether a read of Kitsu's list is still out and waited on: the first
 *  one, or one again after the last failed. */
export function listStillOut(list: {
	landed: boolean;
	failed: boolean;
	loading: boolean;
	givenUp: boolean;
}): boolean {
	if (list.givenUp) return false;
	return list.failed ? list.loading : !list.landed;
}

/** Whether the check of the show's episodes came to nothing: it is over
 *  and gave no verdict on the show ($lib/detail/availability-lookup
 *  `setListed`), as one that failed gives none. A check that found the
 *  show and could not count its episodes did come to something. */
export function checkCouldNotTell(check: {
	/** The check is over, any source read behind it included. */
	settled: boolean;
	/** Its verdict on whether the show can be played. */
	listed: boolean | null;
}): boolean {
	return check.settled && check.listed === null;
}

/** What the pages tell their download dialog of the check of the show's
 *  episodes. A check the page gave up waiting on ($lib/download/check-wait)
 *  stands as one that failed. */
export interface CheckStanding {
	/** Its answer is out: the episodes the dialog may offer are not known
	 *  yet. So is a "no" while a source is still being read. */
	out: boolean;
	/** The count can still move: its answer is out, or a source is still
	 *  being read behind it. */
	moving: boolean;
	/** It came to nothing. */
	unchecked: boolean;
	/** It is all in, and no source has the show in the page's audio. */
	none: boolean;
}

/** How the page's check of the show's episodes stands. */
export function checkStanding(check: {
	/** The check answered or failed. */
	answered: boolean;
	/** So did any source read behind its answer. */
	settled: boolean;
	/** The wait on it is over with it still out. */
	givenUp: boolean;
	/** Its verdict on whether the show can be played. */
	listed: boolean | null;
}): CheckStanding {
	return {
		out: !check.givenUp && (!check.answered || (!check.settled && check.listed === false)),
		moving: !check.settled && !check.givenUp,
		unchecked: check.givenUp || checkCouldNotTell(check),
		none: !check.givenUp && check.settled && check.listed === false
	};
}

/** Whether what would count the show could not be read: the check of its
 *  episodes came to nothing, or the first page of Kitsu's list did. */
export function countUnread(reads: {
	/** The check came to nothing ({@link checkStanding}). */
	unchecked: boolean;
	/** Kitsu's list: whether its first page is read, whether the last read
	 *  failed, and whether the page waits on one no more. */
	list: { read: boolean; failed: boolean; givenUp: boolean };
}): boolean {
	const { unchecked, list } = reads;
	return unchecked || (!list.read && (list.failed || list.givenUp));
}

/** Why All is off while no count is known: one can still come
 *  (`checking`), the check that would bring it came to nothing
 *  (`unchecked`), or the show has none (`uncounted`). */
export function allOffReason(dialog: {
	countPending: boolean;
	countAwaited: boolean;
	countUnchecked: boolean;
}): 'checking' | 'unchecked' | 'uncounted' {
	if (dialog.countPending || dialog.countAwaited) return 'checking';
	return dialog.countUnchecked ? 'unchecked' : 'uncounted';
}

/** Whether the dialog names nothing yet in the mode it is in: the
 *  episodes it offers are being checked, Range's opening range is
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
