/**
 * What a page says of an episode past what plays, a tile clicked to
 * check again. With the video sources off, the released words: the
 * catalogue does not list it yet. With them on, one wording for every
 * such episode, whatever kept it back: it cannot be played right now.
 */

import { m } from '$lib/paraglide/messages';

/** A held tile's tooltip. */
export function heldTooltip(sourcesOn: boolean): string {
	return sourcesOn ? m.detail_ep_held_tooltip() : m.detail_ep_recheck_idle();
}

/** What a check again that found `episode` still held says; `last`
 *  the last episode of the video it starts, when that holds the
 *  episodes after it too (null otherwise). */
export function stillHeldNotice(sourcesOn: boolean, episode: number, last?: number | null): string {
	void last;
	return sourcesOn
		? m.detail_ep_held_still({ episode: String(episode) })
		: m.detail_ep_recheck_still_gated();
}
