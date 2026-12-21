import type { PagingPhase } from './paging';
import type { Search } from './search-core';

/**
 * The settle of a search that threw before its own guard took over
 * (taking its turn, telling the page it is loading): it says the
 * search failed and lets busy go, each on its own so one that throws
 * does not keep the other from running. Past that point the search's
 * guard settles it, and these do nothing. Split from search-core.ts
 * for the per-file complexity bar.
 */
export function unstartedSettle(
	started: () => boolean,
	deps: { onError: (e: unknown) => void; onBusy: (busy: boolean) => void }
): ((thrown: unknown) => void)[] {
	return [
		(e) => {
			if (!started()) deps.onError(e);
		},
		() => {
			if (!started()) deps.onBusy(false);
		}
	];
}

/**
 * The settle of a next page that threw as it started loading (telling
 * the page it loads): a page `s` left loading, while `s` is still the
 * search, says it failed, with its retry. Apart from that, so telling
 * the page of the failure cannot cost it, a search aiming for a card
 * gives up on it: the card cannot be reached past a page that failed.
 */
export function unloadedSettle(
	s: Search,
	state: { search: Search | null; phase: PagingPhase },
	setPhase: (next: PagingPhase) => void,
	reached: (s: Search, found: boolean) => void
): ((thrown: unknown) => void)[] {
	return [
		(error) => {
			if (s === state.search && state.phase.kind === 'loading-more') {
				setPhase({ kind: 'failed', error });
			}
		},
		() => {
			if (s === state.search && state.phase.kind === 'failed' && s.target) reached(s, false);
		}
	];
}
