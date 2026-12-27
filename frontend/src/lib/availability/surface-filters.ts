/**
 * Which availability filter each search surface runs, by the launch's
 * rollout switch: with it off, the released filters, unchanged; with
 * it on, ones that keep every card where it is and hand the page each
 * show's verdict instead.
 */

import { availabilityBatch, type KitsuAnimeRef } from '$lib/api';
import type { CardVerdicts } from './card-verdicts';
import { filterAvailableCacheOnly } from './filter';
import { filterAvailableInPlace } from './in-place';
import { filterAvailableProgressive } from './progressive';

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
			filterAvailableProgressive(items, emit, undefined, undefined, signal, mode);
	}
	return (items, mode, emit, signal) =>
		filterAvailableInPlace(
			items,
			emit,
			(known) =>
				verdicts.record(
					known,
					items.map((i) => i.id),
					mode
				),
			undefined,
			signal,
			mode
		);
}

/** The search box's live results' filter: what is kept, and no
 *  check. */
export function liveResultsFilter(
	sourcesOn: boolean,
	verdicts: CardVerdicts
): <T extends KitsuAnimeRef>(
	items: T[],
	signal?: AbortSignal,
	mode?: 'sub' | 'dub'
) => Promise<T[]> {
	if (!sourcesOn) {
		return (items, signal, mode = 'sub') => filterAvailableCacheOnly(items, { signal, mode });
	}
	return async (items, signal, mode = 'sub') => {
		if (items.length === 0) return items;
		try {
			const asked = items.map((i) => i.id);
			const r = await availabilityBatch(asked, mode, { signal });
			verdicts.record(r.cached, asked, mode);
		} catch (e) {
			// The search that asked has moved on: no list for it.
			if (signal?.aborted) throw e;
		}
		return items;
	};
}

/** What the search page reads for a search brought back as it was,
 *  its results shown without the search filter: nothing with the
 *  switch off, as the released page; with it on, the results'
 *  verdicts from what is kept, checking none, so a card brought back
 *  carries the verdict it left with. */
export function restoredVerdicts(
	sourcesOn: boolean,
	verdicts: CardVerdicts
):
	| ((hits: KitsuAnimeRef[], mode: 'sub' | 'dub', signal?: AbortSignal) => Promise<void>)
	| undefined {
	if (!sourcesOn) return undefined;
	return async (hits, mode, signal) => {
		if (hits.length === 0) return;
		const asked = hits.map((i) => i.id);
		try {
			const r = await availabilityBatch(asked, mode, { signal });
			// A page that moved on has nobody to mark.
			if (!signal?.aborted) verdicts.record(r.cached, asked, mode);
		} catch {
			// Nothing read: the cards are drawn as any other.
		}
	};
}
