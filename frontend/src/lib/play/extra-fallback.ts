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
 * answers ($lib/availability/extras-reach). Nothing in history changes.
 */

/** Whether `episode` is an extra: not a whole episode from 1. */
export function isExtraEpisode(episode: number): boolean {
	return !Number.isInteger(episode) || episode <= 0;
}

/** `episode`, unless it is an extra and extras are hidden: then the
 *  regular episode after it, held to `cap` when one is known. */
export function withoutHiddenExtra(
	episode: number,
	cap: number | null,
	extrasHidden: boolean
): number {
	if (!extrasHidden || !Number.isFinite(episode) || !isExtraEpisode(episode)) return episode;
	// A prologue numbered 0 goes on to 1; a fraction to the whole above it.
	const next = Number.isInteger(episode) ? 1 : Math.max(1, Math.ceil(episode));
	return cap !== null && cap >= 1 ? Math.min(next, cap) : next;
}
