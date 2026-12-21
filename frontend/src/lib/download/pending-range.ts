/**
 * What Range does as the episodes a download dialog offers go to be
 * checked again and come back (`countPending`, DownloadConfirm): it lets
 * go of what it holds when the check goes out, and asks for its opening
 * range afresh once the check is in. It asks afresh too for a count that
 * moves with no check out, since the range it holds was the count's
 * before. Only a change of either acts, and only for a dialog that is
 * open and in Range then, on a range the viewer did not type; a change
 * seen elsewhere is remembered all the same, so a later one is read
 * against it. The dialog is the adapter: it hands over how to ask and
 * how to let go, and reports each pending state and count it sees with
 * whether it is open in a Range that is not the viewer's.
 */

export interface PendingRangeActs {
	/** Ask for Range's opening range afresh. */
	ask: () => void;
	/** Drop the opening range still out and empty Range's inputs. */
	letGo: () => void;
}

/** A follower of the pending state, starting from `initial`, and of the
 *  count the range is asked for, starting from the first it is told. */
export function followPending(
	initial: boolean,
	acts: PendingRangeActs
): (pending: boolean, openInRange: boolean, count?: number | null) => void {
	let before = initial;
	let countBefore: number | null | undefined;
	return (pending, openInRange, count) => {
		const turned = pending !== before;
		const moved = countBefore !== undefined && count !== countBefore;
		before = pending;
		countBefore = count;
		if (!openInRange) return;
		if (pending) {
			if (turned) acts.letGo();
		} else if (turned || moved) acts.ask();
	};
}
