/**
 * What a page says of an episode past what plays, a tile clicked to
 * check again. With the video sources off, the released words: the
 * catalogue does not list it yet. With them on, one wording for every
 * such episode, whatever kept it back: it cannot be played right now.
 */

import { m } from '$lib/paraglide/messages';
import { playingUnit, unitRange } from '$lib/play/playing-unit';

/** A held tile's tooltip. */
export function heldTooltip(sourcesOn: boolean): string {
	return sourcesOn ? m.detail_ep_held_tooltip() : m.detail_ep_recheck_idle();
}

/** What an episode not out yet says, on the show page's Watch and the
 *  player's overlay; a show of one video (`single`) is not called an
 *  episode. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- read once the copy tells a film apart
export function unairedNotice(single: boolean): string {
	return m.detail_ep_unaired_tooltip();
}

/** What a check again that found `episode` still held says; `last`
 *  the last episode of the video it starts, when that holds the
 *  episodes after it too (null otherwise). A show of one video
 *  (`single`) is not called an episode. */
export function stillHeldNotice(
	sourcesOn: boolean,
	episode: number,
	last?: number | null,
	single = false
): string {
	if (!sourcesOn) return m.detail_ep_recheck_still_gated();
	if (single) return m.detail_ep_held_still_single();
	const range = unitRange(playingUnit(episode, last ?? null));
	return range
		? m.detail_ep_held_still_range({ range })
		: m.detail_ep_held_still({ episode: String(episode) });
}
