/**
 * Which availability filter each search surface runs, by the launch's
 * rollout switch: with it off, the released filters, unchanged; with
 * it on, ones that keep every card where it is and hand the page each
 * show's verdict instead. Either way a show's verdict is whether any
 * audio has it ($lib/availability/any-audio): the Settings audio each
 * filter is handed, the audio a play starts in, decides no card's.
 */

import type { KitsuAnimeRef } from '$lib/api';
import { keptAudios, listVerdicts } from './any-audio';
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
		return (items, _mode, emit, signal) =>
			filterAvailableProgressive(items, emit, undefined, undefined, signal);
	}
	return (items, _mode, emit, signal) =>
		filterAvailableInPlace(
			items,
			emit,
			(known) =>
				verdicts.record(
					known,
					items.map((i) => i.id)
				),
			undefined,
			signal
		);
}

/** The search box's live results' filter: what is kept, and no
 *  check. */
export function liveResultsFilter(
	sourcesOn: boolean,
	verdicts: CardVerdicts
): <T extends KitsuAnimeRef>(items: T[], signal?: AbortSignal) => Promise<T[]> {
	if (!sourcesOn) {
		return (items, signal) => filterAvailableCacheOnly(items, { signal });
	}
	return async (items, signal) => {
		if (items.length === 0) return items;
		try {
			const asked = items.map((i) => i.id);
			verdicts.record(listVerdicts(asked, await keptAudios(asked, { signal })), asked);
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
	return async (hits, _mode, signal) => {
		if (hits.length === 0) return;
		const asked = hits.map((i) => i.id);
		try {
			const known = listVerdicts(asked, await keptAudios(asked, { signal }));
			// A page that moved on has nobody to mark.
			if (!signal?.aborted) verdicts.record(known, asked);
		} catch {
			// Nothing read: the cards are drawn as any other.
		}
	};
}
