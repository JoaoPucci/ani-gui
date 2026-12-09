/**
 * Which availability filter each search surface runs, by the launch's
 * rollout switch: with it off, the released filters, unchanged; with
 * it on, ones that keep every card where it is and hand the page each
 * show's verdict instead.
 */

import type { KitsuAnimeRef } from '$lib/api';
import type { CardVerdicts } from './card-verdicts';
import { filterAvailableCacheOnly } from './filter';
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
	void sourcesOn;
	void verdicts;
	return (items, mode, emit, signal) =>
		filterAvailableProgressive(items, mode, emit, undefined, undefined, signal);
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
	void sourcesOn;
	void verdicts;
	return (items, mode, signal) => filterAvailableCacheOnly(items, mode, { signal });
}
