/**
 * What Range does as the episodes a download dialog offers go to be
 * checked again and come back (`countPending`, DownloadConfirm): it lets
 * go of what it holds when the check goes out, and asks for its opening
 * range afresh once the check is in. Only a change of the pending state
 * acts, and only for a dialog that is open and in Range then, on a range
 * the viewer did not type; a change seen elsewhere is remembered all the
 * same, so a later one is read against it. The dialog is the adapter: it
 * hands over how to ask and how to let go, and reports each pending state
 * it sees with whether it is open in a Range that is not the viewer's.
 */

export interface PendingRangeActs {
	/** Ask for Range's opening range afresh. */
	ask: () => void;
	/** Drop the opening range still out and empty Range's inputs. */
	letGo: () => void;
}

/** A follower of the pending state, starting from `initial`. */
export function followPending(
	initial: boolean,
	acts: PendingRangeActs
): (pending: boolean, openInRange: boolean) => void {
	let before = initial;
	return (pending, openInRange) => {
		if (pending === before) return;
		before = pending;
		if (!openInRange) return;
		if (pending) acts.letGo();
		else acts.ask();
	};
}
