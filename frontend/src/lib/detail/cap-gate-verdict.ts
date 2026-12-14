/**
 * What a fresh answer to a click on a dimmed tile comes to for the
 * episode clicked ($lib/detail/cap-gate-probe): nothing established,
 * still not there, or there now. The controller hands the outcome to
 * the route; this decides which one, and what of the answer the
 * route may write back.
 */

import type { CapGateAnswer, CapGateRefresh } from './cap-gate-probe';
import { beyondOffered } from '$lib/availability/episode-offer';

/** What an answer comes to for the episode clicked. */
export type CapGateVerdict =
	/** Nothing was established about the episode. `refresh` is what
	 *  an answer that did come back established, null with none. */
	| { kind: 'failed'; refresh: CapGateRefresh | null }
	/** The catalogue answered, and the episode is still not in it. */
	| { kind: 'still-gated'; refresh: CapGateRefresh }
	/** The fresh count reaches the episode. */
	| { kind: 'cleared'; count: number; refresh: CapGateRefresh };

/** What `answer` (null when there was none) comes to for `episode`. */
export function verdictFor(episode: number, answer: CapGateAnswer | null): CapGateVerdict {
	if (answer == null) return { kind: 'failed', refresh: null };
	const refresh = refreshFrom(answer);
	// An unconfirmed answer means the per-show fetch did
	// not respond — and that fetch is the thing that would
	// have said whether this episode is there. So it is
	// not a catalogue verdict, however low the search-hit
	// count reads. It still carries what the SEARCH
	// established.
	//
	// The null check is redundant behind `approximate` —
	// nothing else produces a null cap — but it is what
	// narrows the type for the comparisons below, and it
	// keeps the two from drifting apart.
	if (answer.approximate || refresh.count == null) return { kind: 'failed', refresh };
	// An episode held back because the source that had it did not
	// answer was not read for: saying it is still not there would
	// claim the catalogue was.
	if (unreached(episode, answer)) return { kind: 'failed', refresh };
	// `beyondOffered` decides the rest, rather than a
	// fresh comparison: the rule that dimmed the tile has
	// to be the rule that un-dims it, half-episode
	// floor-compare included, and a run an offer says plays
	// past a gap clears it.
	//
	// The refresh goes back either way. A confirmed count
	// SHORTER than what the page is showing is news:
	// The provider pulls episodes and corrects metadata, and
	// until the strip hears about it every tile between
	// the two caps stays enabled on a number that is no
	// longer true.
	if (beyondOffered(episode, refresh.count, refresh.offered ?? null)) {
		return { kind: 'still-gated', refresh };
	}
	return { kind: 'cleared', count: refresh.count, refresh };
}

/** Whether `answer` holds `episode` back because a source that may
 *  have it did not answer. */
function unreached(episode: number, answer: CapGateAnswer): boolean {
	const n = Math.floor(episode);
	return (answer.unreachable ?? []).some((run) => run.from <= n && n <= run.to);
}

/**
 * Which parts of an answer a route may write. Four fields, three
 * different reasons to trust them.
 *
 * The verdict always. It comes from the search, which either found
 * the show or did not; an incomplete search is reported upstream as
 * a failure, so a `false` here was established rather than assumed.
 *
 * The extras whenever the per-show fetch answered. That fetch is
 * what lists them, so `approximate` — which means precisely that it
 * did not answer — is the only thing that makes the empty list a
 * "could not look" rather than a "there are none". A delisted show
 * genuinely has none, and a show whose episodes are all non-integer
 * has a real list alongside a null count. The show's versions are the
 * same fetch's, and go with the extras.
 *
 * The count whenever it is confirmed — including when there is no
 * number. A count that can read one high must not replace a real
 * cap, so an unconfirmed one is withheld. But a CONFIRMED answer
 * without a number is itself a fact: The provider has the show delisted,
 * or its whole episode list is non-integer tags. That is a cap of
 * zero, not an absent cap — null is the routes' word for "unknown",
 * which `beyondPlayable` reads as unbounded.
 */
function refreshFrom(answer: CapGateAnswer): CapGateRefresh {
	return {
		available: answer.available,
		...(answer.refused === true ? { refused: true } : {}),
		count: answer.approximate ? null : (answer.count ?? 0),
		extraEpisodes: answer.approximate ? null : answer.extraEpisodes,
		versions: answer.approximate ? null : answer.versions,
		// The episodes held back go with the count they lie past.
		...(answer.heldUpto !== undefined && !answer.approximate ? { heldUpto: answer.heldUpto } : {}),
		...(answer.offered !== undefined && !answer.approximate ? { offered: answer.offered } : {})
	};
}
