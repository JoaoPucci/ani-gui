/**
 * What an offer of the video sources says of a show's episodes beyond
 * its count, read the way the pages draw them.
 *
 * The count is the end of the run that plays from episode 1. Past it
 * an offer can say three more things: runs that play past a gap
 * (`alsoPlayable`), runs that exist and cannot be played now, whatever
 * the reason (`withheld`), and files that hold several episodes
 * (`joined`). The released answer says none of them, and a page with
 * none of them draws exactly as the released page does: every helper
 * here falls back to the count alone when it is handed `null`.
 */

import { beyondPlayable } from '$lib/detail/episode-caps';
import type { OfferJoined, OfferSpan } from './offer';

/** What an offer says of the episodes beyond its count. */
export interface OfferedEpisodes {
	/** Runs that play past a gap in the run from episode 1. */
	alsoPlayable: readonly OfferSpan[];
	/** Runs that exist and cannot be played now, for any reason. */
	withheld: readonly OfferSpan[];
	/** Files that hold several episodes, each once. */
	joined: readonly OfferJoined[];
}

/** Whether whole episode `n` lies in one of `spans`. */
export function inSpans(n: number, spans: readonly OfferSpan[]): boolean {
	return spans.some((span) => span.from <= n && n <= span.to);
}

/**
 * Whether episode `n` is drawn as one that cannot be played right now:
 * past the count, as `beyondPlayable` has it, and not in a run the
 * offer says plays past a gap. With no offer, the count alone decides,
 * as on the released page.
 */
export function beyondOffered(
	n: number,
	count: number | null,
	offered: OfferedEpisodes | null
): boolean {
	if (!beyondPlayable(n, count)) return false;
	return offered === null || !inSpans(Math.floor(n), offered.alsoPlayable);
}

/** The last episode that plays: the count, or the end of a run past a
 *  gap when that goes further. `null` while the count is not known. */
export function playableTop(count: number | null, offered: OfferedEpisodes | null): number | null {
	if (count === null) return null;
	return (offered?.alsoPlayable ?? []).reduce((top, span) => Math.max(top, span.to), count);
}

/** The episode a download opens on for `asked`, within a window that
 *  ends at `top` when that is known (`asked` past it is taken as
 *  `top`): it, when it plays; else the last that plays before it; else
 *  the first that plays past it, inside the window; else the episode
 *  itself. */
export function downloadOpening(
	asked: number,
	count: number | null,
	offered: OfferedEpisodes | null,
	top: number | null = null
): number {
	const end = top !== null && top > 0 ? top : Infinity;
	const episode = Math.min(asked, end);
	if (!beyondOffered(episode, count, offered)) return episode;
	const runs = offered?.alsoPlayable ?? [];
	// Before it: the count, or the end of a run past a gap.
	const before = [count ?? 0, ...runs.map((run) => run.to)].filter((n) => n >= 1 && n < episode);
	if (before.length > 0) return Math.max(...before);
	// Past it: the start of the first run past a gap.
	const after = runs.map((run) => Math.max(run.from, 1)).filter((n) => n > episode && n <= end);
	return after.length > 0 ? Math.min(...after) : episode;
}

/** How far a Continue card or a show page's Play may name, before the
 *  aired count stops it ($lib/detail/episode-caps `resumeCap`): as far
 *  as episodes play, and on through every one held back, so the episode
 *  the viewer's history leads to is named while it cannot be played
 *  right now (an episode just aired that no source carries yet, a
 *  hole). `null` while the count is not known. */
export function heldTop(count: number | null, offered: OfferedEpisodes | null): number | null {
	const top = playableTop(count, offered);
	if (top === null) return null;
	return (offered?.withheld ?? []).reduce((end, span) => Math.max(end, span.to), top);
}

/**
 * Whether `episode`, the one a card would play, cannot be played right
 * now by what the offer says: a whole episode in a withheld run, or an
 * extra the offer no longer lists among `extras`. Anything the offer
 * does not say is not held: what is not known is never drawn as not
 * playable.
 */
export function heldEpisode(
	episode: number,
	offered: OfferedEpisodes | null,
	extras: readonly string[]
): boolean {
	if (offered === null || !Number.isFinite(episode) || episode <= 0) return false;
	if (Number.isInteger(episode)) return inSpans(episode, offered.withheld);
	return !extras.some((tag) => Number(tag) === episode);
}
