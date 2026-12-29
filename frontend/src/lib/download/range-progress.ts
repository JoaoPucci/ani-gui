/**
 * Where a range download stands: the episode under way, its place in
 * the range, and the range's size. The download bar and the dock both
 * read it from here, so the two cannot disagree.
 *
 * Pure, like `bar-label.ts`: the components pick the message.
 */

/** The fields of a download row this reads. */
export interface RangeProgressItem {
	/** Episode argument as sent to the backend — `"4-6"` for a range. */
	episode: string;
	/** The count of episodes in the range; null for one episode. */
	rangeTotal: number | null;
	/** The episode the last `Playing episode N` line named. */
	currentEp: number | null;
}

export interface RangeProgress {
	/** The episode under way, as the show numbers it. */
	episode: number;
	/** Its place in the range, counted from 1. */
	position: number;
	/** The count of episodes in the range. */
	total: number;
}

/** Null until a range has named the episode it is on. */
export function rangeProgress(item: RangeProgressItem): RangeProgress | null {
	if (!item.rangeTotal || item.currentEp === null) return null;
	return { episode: item.currentEp, position: item.currentEp, total: item.rangeTotal };
}
