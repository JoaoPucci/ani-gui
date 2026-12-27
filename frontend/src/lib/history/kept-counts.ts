/**
 * The source counts the backend has kept for Continue rows, read in one
 * batch. Not read by any page yet.
 */

import type { AvailabilityBatchResponse } from '$lib/api';

/** What is kept for a show: its count (null for a kept miss), or
 *  nothing the check would serve (null). */
export type KeptCount = { count: number | null } | null;

/** The batch read: kept verdicts and counts, asking no site. */
export type KeptBatch = (
	kitsuIds: string[],
	mode: 'sub' | 'dub',
	signal?: AbortSignal
) => Promise<AvailabilityBatchResponse>;

/** A reader of kept counts. */
export function createKeptCounts(
	_batch: KeptBatch,
	_signal?: AbortSignal,
	_schedule: (flush: () => void) => void = (flush) => void setTimeout(flush, 0)
): (kitsuId: string, mode: 'sub' | 'dub') => Promise<KeptCount> {
	void [_batch, _signal, _schedule];
	return () => Promise.resolve(null);
}
