import {
	altTitlesFromKitsu,
	yearFromKitsuRef,
	type AvailabilityArgs,
	type AvailabilityResponse,
	type KitsuAnimeRef
} from '$lib/api';

/**
 * Builds the loader's `fetchAvailability` dep from a low-level
 * `checkAvailability` IPC. The returned function maps a Kitsu match
 * into the `AvailabilityArgs` shape the backend expects — same shape
 * the detail page's mount-time probe uses, so the title-match
 * disambiguation has identical context whether the call originates
 * from home's cache-miss fallback or from /anime/[id]'s mount probe.
 *
 * Curried so the home page can hand a single value to
 * `loadContinueWatchingState` without keeping its own closure: the
 * closure that would otherwise live on +page.svelte (and therefore
 * outside any test surface) becomes a definition in this lib file,
 * exercised by the unit tests below.
 */
export function makeFetchAvailability(
	checkAvailabilityFn: (
		args: AvailabilityArgs,
		opts?: { signal?: AbortSignal; onSent?: () => void }
	) => Promise<AvailabilityResponse>,
	opts?: { background: boolean; bypassCache?: boolean }
): (
	match: KitsuAnimeRef,
	mode: 'sub' | 'dub',
	signal?: AbortSignal,
	/** Told when the check's request is sent. */
	onSent?: () => void
) => Promise<AvailabilityResponse> {
	return (match, mode, signal, onSent) => {
		const args: AvailabilityArgs = {
			title: match.canonical_title,
			mode,
			alt_titles: altTitlesFromKitsu(match),
			episode_count: match.episode_count ?? undefined,
			year: yearFromKitsuRef(match) ?? undefined,
			kitsu_id: match.id,
			subtype: match.subtype ?? undefined,
			status: match.status ?? undefined,
			// Default true: cache fills are opportunistic — the scraper
			// gate paces them and skips them while its breaker is open.
			// A click-time caller passes {background: false} so its
			// user-awaited lookup rides the interactive lane instead of
			// being paced or refused.
			background: opts?.background ?? true
		};
		// A check again past what is kept: a card that cannot be played
		// right now asks whether it is back ($lib/history/continue-held).
		if (opts?.bypassCache === true) args.bypass_cache = true;
		// The caller's page, when it names one; otherwise the probe
		// takes the page it is asked on.
		if (!signal && !onSent) return checkAvailabilityFn(args);
		return checkAvailabilityFn(args, {
			...(signal ? { signal } : {}),
			...(onSent ? { onSent } : {})
		});
	};
}

/**
 * `makeFetchAvailability`'s fetch, handing every answer to `keep` with
 * the show it is about before the caller reads it. Home keeps what each
 * show's check said past its count ($lib/history/continue-held), and a
 * check that skipped the keeping would leave where a card goes reading
 * a book with nothing in it for the show.
 */
export function makeKeptFetchAvailability(
	checkAvailabilityFn: Parameters<typeof makeFetchAvailability>[0],
	keep: (kitsuId: string, answer: AvailabilityResponse) => void,
	opts?: Parameters<typeof makeFetchAvailability>[1]
): ReturnType<typeof makeFetchAvailability> {
	const fetch = makeFetchAvailability(checkAvailabilityFn, opts);
	return async (match, mode, signal, onSent) => {
		const answer = await fetch(match, mode, signal, onSent);
		kept(keep, match.id, answer);
		return answer;
	};
}

/** Hand `answer` to `keep`. Home's callers read a rejected fetch as a
 *  check with no answer, so a keep that throws would drop a count that
 *  came back: it is logged, and the answer still goes to the caller. */
function kept(
	keep: (kitsuId: string, answer: AvailabilityResponse) => void,
	kitsuId: string,
	answer: AvailabilityResponse
): void {
	try {
		keep(kitsuId, answer);
	} catch (thrown) {
		console.error('availability-from-match: an answer could not be kept', thrown);
	}
}

/**
 * A Continue click's cap lookup ($lib/history/start-resume): asked on
 * the interactive lane, answering the count and whether it came from
 * the search hit. Its answer is kept through `keep`, as a background
 * check's is, only when the click asks for it (`keepIt`): a click in
 * another audio than the card's says nothing of the card. `signal`
 * ends its request: the click gave it up.
 */
export function makeInteractiveCount(
	checkAvailabilityFn: Parameters<typeof makeFetchAvailability>[0],
	keep: (kitsuId: string, answer: AvailabilityResponse) => void
): (
	match: KitsuAnimeRef,
	mode: 'sub' | 'dub',
	keepIt: boolean,
	signal?: AbortSignal
) => Promise<{ count: number | null; approximate: boolean }> {
	const kept = makeKeptFetchAvailability(checkAvailabilityFn, keep, { background: false });
	const plain = makeFetchAvailability(checkAvailabilityFn, { background: false });
	return (match, mode, keepIt, signal) =>
		(keepIt ? kept : plain)(match, mode, signal).then((r) => ({
			count: r?.episode_count ?? null,
			approximate: r?.episode_count_approximate === true
		}));
}
