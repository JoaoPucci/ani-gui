/**
 * The availability check as the renderer makes it, whichever way the
 * app finds video.
 */

import type { AvailabilityArgs, AvailabilityResponse, VersionKind } from '$lib/api';
import type { RefillWaiter, Served } from '$lib/refill/refill';
import type { ShowOffer } from './offer';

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
	signal: AbortSignal;
	onRefill?: (answer: AvailabilityResponse) => void;
}

export async function checkOffered(
	args: AvailabilityArgs,
	opts: OfferedCheckOptions,
	deps: OfferedCheckDeps
): Promise<AvailabilityResponse> {
	const served = await deps.post(args, opts.signal);
	return served.data as AvailabilityResponse;
}
