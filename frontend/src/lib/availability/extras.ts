/**
 * The extra episodes a page shows from an availability answer.
 *
 * An extra plays only through hianime. While hianime is down — its
 * breaker tripped and nothing answered through it since, or its
 * rate-limit pause running — the backend marks the answer
 * (`extras_unreachable`) and keeps the extras in it; a tile for one
 * would only fail, so the page shows none, and auto-play, which steps
 * between extras the row names, steps into none. Nothing is dropped
 * from the backend's row: the next answer after hianime answers again
 * shows them. Both pages read
 * answers through `$lib/detail/availability-lookup` and
 * `$lib/detail/cap-gate-probe`, which take the extras from here.
 */

import type { AvailabilityResponse } from '$lib/api';

/** The parts of an availability answer the extras are read from. */
export type ExtrasAnswer = Partial<
	Pick<AvailabilityResponse, 'extra_episodes' | 'extras_unreachable'>
>;

/** The extras `r` carries as the page shows them: none while they
 *  cannot play. */
export function shownExtras(r: ExtrasAnswer): string[] {
	if (r.extras_unreachable === true) return [];
	return r.extra_episodes ?? [];
}
