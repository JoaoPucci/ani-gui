/**
 * Which availability filter each search surface runs, by the launch's
 * rollout switch: with it off, the released filters, unchanged; with
 * it on, ones that keep every card where it is and hand the page each
 * show's verdict instead.
 */

import { availabilityBatch, type KitsuAnimeRef } from '$lib/api';
import type { CardVerdicts } from './card-verdicts';
import { filterAvailableCacheOnly } from './filter';
import { filterAvailableInPlace, filterAvailableProgressive } from './progressive';

/** The search page's filter: the search runner's `filter`. */
export function searchPageFilter(
	sourcesOn: boolean,
	verdicts: CardVerdicts
): <T extends KitsuAnimeRef>(
	items: T[],
	mode: 'sub' | 'dub',
	emit: (visible: T[]) => void,
	signal?: AbortSignal
) => Promise<void> {
	if (!sourcesOn) {
		return (items, mode, emit, signal) =>
			filterAvailableProgressive(items, mode, emit, undefined, undefined, signal);
	}
	return (items, mode, emit, signal) =>
		filterAvailableInPlace(
			items,
			mode,
			emit,
			(known) => verdicts.record(mode, known),
			undefined,
			signal
		);
}

/** The search box's live results' filter: what is kept, and no
 *  check. */
export function liveResultsFilter(
	sourcesOn: boolean,
	verdicts: CardVerdicts
): <T extends KitsuAnimeRef>(
	items: T[],
	mode: 'sub' | 'dub',
	signal?: AbortSignal
) => Promise<T[]> {
	if (!sourcesOn) {
		return (items, mode, signal) => filterAvailableCacheOnly(items, mode, { signal });
	}
	return async (items, mode, signal) => {
		if (items.length === 0) return items;
		try {
			const r = await availabilityBatch(
				items.map((i) => i.id),
				mode,
				{ signal }
			);
			verdicts.record(mode, r.cached);
		} catch (e) {
			// The search that asked has moved on: no list for it.
			if (signal?.aborted) throw e;
		}
		return items;
	};
}
