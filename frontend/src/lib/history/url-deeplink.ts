/**
 * Pure helpers for the `/anime/[id]` page's URL deep-link effects.
 * The detail page opens on the episode page a `?page=N` names (no
 * link in the app builds one now; a bookmarked or pasted URL can
 * carry it); this module owns the parsing, the decision rules and what
 * a settled fetch leaves behind, so the `$effect` blocks in the
 * component become thin glue.
 *
 * Companion to `lib/history/nav-depth.ts` — same extraction pattern.
 */

/** Coerce a `?page=` query param into a 1-based UI page of
 *  `pageSize` episodes. Falls back to `1` for missing / non-numeric /
 *  non-positive values, and for a page whose episode numbers are not
 *  safe integers: past 2^53, n + 1 === n, and counting through the
 *  page's episodes would never end. */
export function parsePageParam(searchParams: URLSearchParams, pageSize = 1): number {
	const raw = searchParams.get('page') ?? '';
	const n = parseInt(raw, 10);
	if (!Number.isSafeInteger(n) || n < 1) return 1;
	return Number.isSafeInteger(n * pageSize) ? n : 1;
}

/** What the page-driving `$effect` should do given current state +
 *  the URL-derived target page. */
export type EpisodeFetchAction = 'fetch-initial' | 'fetch' | 'noop';

export function decideEpisodeFetchAction(opts: {
	episodes: readonly unknown[] | null;
	episodesPage: number;
	episodesLoading: boolean;
	targetPage: number;
}): EpisodeFetchAction {
	// First: the effect re-runs on the loading flag its own fetch sets,
	// and the first fetch asked for again then would go out twice.
	if (opts.episodesLoading) return 'noop';
	if (opts.episodes === null) return 'fetch-initial';
	if (opts.targetPage === opts.episodesPage) return 'noop';
	return 'fetch';
}

/** What a page fetch that settled leaves the grid showing: the page it
 *  asked for, answered or not, with the rows it was answered. The show
 *  page passes `answeredRows`' rows, which on a failure are the part
 *  Kitsu did answer; `null` stands for a read that answered nothing.
 *  The grid pads the page's playable episodes around them as
 *  placeholders, under the note when Kitsu failed.
 *
 *  A failure lands on its page too. The page-driving effect re-runs
 *  whenever a fetch settles, and asks again for any page the URL names
 *  that the grid is not on: a failure that left the grid on the page
 *  before would be asked for again on every failure, for as long as
 *  the page stays open. Asking again is the viewer's — the note's Try
 *  again, or coming back to the page from another. */
export function settleEpisodeFetch<T>(
	wantPage: number,
	answer: readonly T[] | null
): { page: number; rows: T[] } {
	return { page: wantPage, rows: answer ? answer.slice() : [] };
}

/** The rows of a UI page read from several Kitsu pages, in page
 *  order, and whether any of them failed, with the first failure's
 *  reason. A page that failed drops only its own rows: the grid shows
 *  the others' under the note, and pads the rest. `failed` is its own
 *  flag because a reason can be null (the API client rejects an error
 *  answer with no body with `null`). */
export function answeredRows<T>(results: readonly PromiseSettledResult<T[]>[]): {
	rows: T[];
	failed: boolean;
	reason: unknown;
} {
	const rows: T[] = [];
	let failed = false;
	let reason: unknown = undefined;
	for (const r of results) {
		if (r.status === 'fulfilled') rows.push(...r.value);
		else if (!failed) {
			failed = true;
			reason = r.reason;
		}
	}
	return { rows, failed, reason };
}
