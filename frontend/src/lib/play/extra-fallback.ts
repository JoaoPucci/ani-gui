/**
 * The episode an entry point plays when it was going to play an extra
 * that cannot play now.
 *
 * An extra — a recap or OAD numbered between episodes ("12.5"), or a
 * prologue numbered 0 — plays only through hianime. While hianime is
 * down the pages hide extra tiles ($lib/availability/extras), but an
 * entry point that starts a play from history rather than from a tile
 * — a Continue card, the detail page's Continue — would land on the
 * extra and fail on every click. It plays the regular episode after
 * the extra instead, from the start (12.5 → 13), or the last regular
 * one when none follows, and goes back to the extra once hianime
 * answers ($lib/availability/extras-reach). A whole episode past the
 * route's count (13 of a show Kitsu counts 12, an OAD hianime lists
 * after the last) plays only through hianime too, and gives way to the
 * last regular episode the same way. Nothing in history changes.
 */

/** Whether `episode` is an extra: not a whole episode from 1. */
export function isExtraEpisode(episode: number): boolean {
	return !Number.isInteger(episode) || episode <= 0;
}

/** `episode`, unless extras are hidden and it is an extra — then the
 *  regular episode after it, held to `cap` (Continue's) and `routeCount`
 *  where each is known — or
 *  a whole episode past a known `routeCount`, the route's count
 *  ($lib/detail/episode-caps `routeCount`, defaulting to `cap`) — then
 *  the last regular one, `routeCount`. */
export function withoutHiddenExtra(
	episode: number,
	cap: number | null,
	extrasHidden: boolean,
	routeCount: number | null = cap
): number {
	if (!extrasHidden || !Number.isFinite(episode)) return episode;
	if (!isExtraEpisode(episode)) {
		// A whole episode past the route's count plays only through
		// hianime too: the last regular one instead, when it is known.
		return routeCount !== null && routeCount >= 1 && episode > routeCount ? routeCount : episode;
	}
	// A prologue numbered 0 goes on to 1; a fraction to the whole above it.
	const next = Number.isInteger(episode) ? 1 : Math.max(1, Math.ceil(episode));
	// Held to Continue's cap, and to the route's count where it is known:
	// an episode past it plays only through hianime too.
	const held = cap !== null && cap >= 1 ? Math.min(next, cap) : next;
	return routeCount !== null && routeCount >= 1 ? Math.min(held, routeCount) : held;
}

/** The provider's playable count as the pages draw and step through
 *  it: while extras cannot play, held to the route's count, since an
 *  episode the provider lists past it plays only through hianime and
 *  counts as an extra. The tiles past it hide, Next and auto-play stop
 *  at it, and both come back once hianime answers; nothing is dropped
 *  from the row. */
export function playableWhileHidden(
	playable: number | null,
	routeCount: number | null,
	extrasHidden: boolean
): number | null {
	if (!extrasHidden || playable === null || routeCount === null) return playable;
	return Math.min(playable, routeCount);
}
