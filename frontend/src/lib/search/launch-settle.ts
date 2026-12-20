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
