/**
 * The availability check as the renderer makes it, whichever way the
 * app finds video.
 *
 * The released check answers once. The video sources' check may
 * answer ahead of a source still being read: the answer then carries
 * the reading's ticket in the refill header, as a page read served
 * without a fill does ($lib/refill/refill). A caller that wants to
 * hear of the landing says so with `onRefill`, and the check is made
 * once more when the ticket lands. Nobody polls and nothing is timed.
 *
 * Either way the caller is handed the answer the pages have always
 * read ({@link asAvailability}).
 */

import type { AvailabilityArgs, AvailabilityResponse, VersionKind } from '$lib/api';
import { refetchOnRefill, type RefillWaiter, type Served } from '$lib/refill/refill';
import { asAvailability, type PageAvailability, type ShowOffer } from './offer';

/** What {@link checkOffered} reaches the backend and the renderer's
 *  refill waiter through. */
export interface OfferedCheckDeps {
	/** POST the question; the answer with the tickets it carries. */
	post: (
		args: AvailabilityArgs,
		signal: AbortSignal
	) => Promise<Served<AvailabilityResponse | ShowOffer>>;
	waiter: RefillWaiter;
	/** The kinds of copy the pages have a name for. */
	kinds: readonly VersionKind[];
}

export interface OfferedCheckOptions {
	/** Says the page has gone: nothing is read or said after it. */
	signal: AbortSignal;
	/** Handed the answer read once more after a reading landed. Left
	 *  out, the ticket is let go and nothing more is read. */
	onRefill?: (answer: PageAvailability) => void;
	/** Told once the read once more for `onRefill` is over: read and
	 *  handed on, given up, or never needed. */
	onRefillEnd?: () => void;
}

/** Ask the backend `args`, and read once more for `opts.onRefill`
 *  when the answer went out ahead of a reading that then lands. */
export async function checkOffered(
	args: AvailabilityArgs,
	opts: OfferedCheckOptions,
	deps: OfferedCheckDeps
): Promise<PageAvailability> {
	const served = await deps.post(args, opts.signal);
	const tell = opts.onRefill;
	if (tell) {
		void refetchOnRefill(served, {
			waiter: deps.waiter,
			refetch: () => readAgain(args, opts.signal, deps),
			// A page that cannot take the answer keeps what it has; the read
			// once more is over all the same (refetchOnRefill never rejects).
			apply: (again) => tell(asAvailability(again, deps.kinds)),
			signal: opts.signal
		}).then(() => endQuietly(opts.onRefillEnd));
	} else {
		if (served.refills.length > 0) deps.waiter.letGo(served.refills);
		endQuietly(opts.onRefillEnd);
	}
	return asAvailability(served.data, deps.kinds);
}

/** Tell the page the read once more is over. A page that cannot take
 *  it has nothing more coming: the answer it was given stands, and the
 *  throw is logged, since nobody waits on this to catch it. */
function endQuietly(end: (() => void) | undefined): void {
	try {
		end?.();
	} catch (thrown) {
		console.error('offered-check: the page could not be told the read is over', thrown);
	}
}

/** The read made after a landing. What the reading kept is its
 *  answer, so it does not ask past what is kept: that would start
 *  the reading over. A ticket it carries is let go, since the page
 *  reads once more and no further. */
async function readAgain(
	args: AvailabilityArgs,
	signal: AbortSignal,
	deps: OfferedCheckDeps
): Promise<AvailabilityResponse | ShowOffer> {
	const kept = { ...args };
	delete kept.bypass_cache;
	const again = await deps.post(kept, signal);
	if (again.refills.length > 0) deps.waiter.letGo(again.refills);
	return again.data;
}
