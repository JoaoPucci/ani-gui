/**
 * Where a range download stands: the episode under way, its place in
 * the range, the range's size, and whether the range starts at episode
 * 1. A range from 1 is labelled "Ep 1061 of 1100", where the episode
 * is its place; any other "Ep 812 (313 of 601)". The label's form is
 * picked from it in `episode-label.ts`, for the bar and the dock.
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
	/** The range starts at episode 1, so the episode is its place. */
	startsAtOne: boolean;
}

/** The first and last episode of a `"M-N"` episode argument; null for
 *  one episode. */
export function parseRange(episode: string): { first: number; last: number } | null {
	const match = episode.match(/^(\d+)-(\d+)$/);
	if (!match) return null;
	return { first: Number.parseInt(match[1], 10), last: Number.parseInt(match[2], 10) };
}

/** Null until a range has named the episode it is on.
 *
 *  The place is counted from the range's own start, not from how many
 *  episodes were announced: with the video sources on, a range passes
 *  over an episode the file before already holds without announcing
 *  it. A half-episode sits after the whole one before it, and an
 *  episode outside the range keeps a place inside it. */
export function rangeProgress(item: RangeProgressItem): RangeProgress | null {
	if (!item.rangeTotal || item.currentEp === null) return null;
	const range = parseRange(item.episode);
	if (!range) return null;
	const total = item.rangeTotal;
	const place = Math.floor(item.currentEp) - range.first + 1;
	const position = Math.min(total, Math.max(1, place));
	return { episode: item.currentEp, position, total, startsAtOne: range.first === 1 };
}
