// The turns Home's Continue load asks its rows' matches in
// ($lib/history/continue-watching-loader): split from the loader for
// the per-file complexity bar, and tested through it.

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { createProbeLimiter } from '$lib/availability/probe-limiter';

/** How many rows' matches a load asks at once. Each is a read of the
 *  backend's API, on the lane Home's other reads share — the hero's
 *  trending and top-rated among them — which holds six at once: asked
 *  all together, a long strip queued those, and the cards on screen,
 *  behind rows below the fold. Six is about the cards a strip shows. */
export const MATCH_TURNS = 6;

/** `resolveMatch`, asked {@link MATCH_TURNS} rows at a time, in the order
 *  the rows are handed to it: the queue is first in, first out. A row
 *  still waiting for its turn when `signal` aborts is not asked, and its
 *  match rejects, as a match the abort cancelled does. */
export function matchInTurns(
	resolveMatch: (entry: HistoryEntry) => Promise<KitsuAnimeRef | null>,
	signal: AbortSignal
): (entry: HistoryEntry) => Promise<KitsuAnimeRef | null> {
	const turns = createProbeLimiter({ max: MATCH_TURNS, backgroundMax: MATCH_TURNS });
	return (entry) => turns.run(() => resolveMatch(entry), { background: false, signal });
}
