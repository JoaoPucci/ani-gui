/**
 * The source counts the backend kept for Home's Continue rows, read in
 * one batch per audio (`POST /api/availability/batch`), asking no site.
 *
 * Home's load reads a row's kept count beside the row's check
 * ($lib/history/continue-watching-loader `readKept`). With the switch
 * off a row whose count is kept is checked from it at once, its check
 * taken out of the queue or ended, instead of waiting behind the checks
 * of rows the site is slow to answer. With it on the check also says
 * whether the episode plays now, so what was kept is held until the
 * row's wait is given up ($lib/history/kept-lands). The batch serves what
 * the check would serve from what is kept, by the same rules (a row of
 * a provider the backend walks, a miss its provider can stand behind, a
 * count present: backend/src/commands/availability.rs `batch_cached`
 * beside `cache_hit_is_usable`), so a row checked from it names the
 * episode its check would have.
 *
 * Reads asked in one turn go in one batch: each row's read is asked as
 * its match lands, and the strip's matches land a few at a time.
 */

import type { AvailabilityBatchResponse } from '$lib/api';

/** What is kept for a show: its count (null for a kept miss, the show
 *  not on the site), or nothing the check would serve (null). */
export type KeptCount = { count: number | null } | null;

/** The batch read: kept verdicts and counts, asking no site. */
export type KeptBatch = (
	kitsuIds: string[],
	mode: 'sub' | 'dub',
	signal?: AbortSignal
) => Promise<AvailabilityBatchResponse>;

type Waiter = { id: string; done: (kept: KeptCount) => void };

/** What `answer` keeps for `id`. A positive row with no count is one
 *  the check reads again, and so is nothing. */
function keptFor(answer: AvailabilityBatchResponse | null, id: string): KeptCount {
	const counts = answer?.playable_episode_counts;
	const count = counts && Object.hasOwn(counts, id) ? counts[id] : undefined;
	if (typeof count === 'number') return { count };
	const cached = answer?.cached;
	return cached && Object.hasOwn(cached, id) && cached[id] === false ? { count: null } : null;
}

/** A reader of kept counts, batching the reads asked in one turn
 *  (`schedule` runs the flush). A batch that fails reads as nothing
 *  kept: each of its rows is checked as before. `signal` ends the
 *  batches, the page's. */
export function createKeptCounts(
	batch: KeptBatch,
	signal?: AbortSignal,
	schedule: (flush: () => void) => void = (flush) => void setTimeout(flush, 0)
): (kitsuId: string, mode: 'sub' | 'dub') => Promise<KeptCount> {
	const waiting: Record<'sub' | 'dub', Waiter[]> = { sub: [], dub: [] };
	let scheduled = false;

	const ask = async (mode: 'sub' | 'dub', waiters: Waiter[]) => {
		const ids = [...new Set(waiters.map((w) => w.id))];
		// A batch that throws as it is called fails as one that rejects.
		const got: unknown = await Promise.resolve()
			.then(() => batch(ids, mode, signal))
			.catch(() => null);
		const answer =
			got !== null && typeof got === 'object' ? (got as AvailabilityBatchResponse) : null;
		for (const w of waiters) w.done(keptFor(answer, w.id));
	};

	const flush = () => {
		scheduled = false;
		for (const mode of ['sub', 'dub'] as const) {
			const waiters = waiting[mode].splice(0);
			if (waiters.length > 0) void ask(mode, waiters);
		}
	};

	return (kitsuId, mode) =>
		new Promise<KeptCount>((done) => {
			waiting[mode].push({ id: kitsuId, done });
			if (scheduled) return;
			scheduled = true;
			schedule(flush);
		});
}
