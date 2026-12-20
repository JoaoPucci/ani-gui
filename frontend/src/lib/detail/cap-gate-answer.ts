/**
 * What a recheck's answer ($lib/detail/cap-gate-probe) settles: which
 * parts of it a route may write, and which outcome the route is told.
 * Split from the probe for the per-file complexity bar.
 */

import { beyondPlayable } from './episode-caps';
import type { CapGateAnswer, CapGateProbeDeps, CapGateRefresh } from './cap-gate-probe';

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
		versions: answer.approximate ? null : answer.versions
	};
}

/** Tell the route what `answer` settled for `episode`, asked in the
 *  context `asked`. */
export function judgeAnswer(
	deps: CapGateProbeDeps,
	episode: number,
	asked: string,
	answer: CapGateAnswer | null
): void {
	if (deps.currentContext() !== asked) return deps.onSuperseded(episode);
	if (answer == null) return deps.onFailed(episode, null);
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
	if (answer.approximate || refresh.count == null) {
		return deps.onFailed(episode, refresh);
	}
	// `beyondPlayable` decides the rest, rather than a
	// fresh comparison: the rule that dimmed the tile has
	// to be the rule that un-dims it, half-episode
	// floor-compare included.
	//
	// The refresh goes back either way. A confirmed count
	// SHORTER than what the page is showing is news:
	// The provider pulls episodes and corrects metadata, and
	// until the strip hears about it every tile between
	// the two caps stays enabled on a number that is no
	// longer true.
	if (beyondPlayable(episode, refresh.count)) {
		return deps.onStillGated(episode, refresh);
	}
	deps.onCleared(episode, refresh.count, refresh);
}
