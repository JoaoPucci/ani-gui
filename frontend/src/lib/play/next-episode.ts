import { nextEpisode, parseHistoryEpisode } from './episode-number';
import { withoutHiddenExtra } from './extra-fallback';

/**
 * Pick the episode the player should jump to when the user clicks
 * "Continue" — same rules across the home Continue Watching card and
 * the detail-page CTA so the two surfaces don't disagree on what
 * Continue means.
 *
 * Rules, in evaluation order:
 *
 *   1. No history (null) or unparsable / non-positive lastWatched → 1.
 *      (A recap before episode 1, 0.5, is an episode: it goes on to 1.)
 *      Detail page's "Play episode 1" branch. Home cards never hit
 *      this in practice (the card only renders for entries with
 *      history), but the helper has to answer to both call sites.
 *   2. next = the episode after lastWatched (a fractional extra goes
 *      on to the whole episode above it: 7.5 → 8).
 *   3. If a cap is known and next would exceed it → lastWatched
 *      (Replay branch). Single-video shows (movies, finished 1-ep
 *      OVAs) fall through here naturally: lastWatched=1, cap=1 →
 *      next=2 > 1, return 1. No separate isSingleVideo argument.
 *   4. Otherwise → next.
 *
 * Cap unknown (`episode_count` missing on the Kitsu ref): skip the
 * fence and advance. Kitsu omits episode_count for some ONA / upcoming
 * shows; without a cap we can't guard overshoot, but the surrounding
 * availability filter already drops streams that aren't resolvable,
 * and a phantom "episode 100" click would surface via the lazy click
 * path the same way an out-of-range manual navigation would.
 */
export function pickNextEpisode(lastWatched: number | null, episodeCap: number | null): number {
	if (lastWatched === null || !Number.isFinite(lastWatched) || lastWatched <= 0) return 1;
	const next = nextEpisode(lastWatched);
	if (episodeCap !== null && next > episodeCap) return lastWatched;
	return next;
}

/**
 * The episode a Continue click plays: the last watched one again when
 * it was left part-way — its position is kept — and otherwise
 * {@link pickNextEpisode}. An episode's watched mark is written when
 * it starts, so without the position the last watched episode reads
 * as finished. Only the last watched episode is asked about: a
 * position kept for an older one does not pull Continue back to it.
 */
export function pickResumeEpisode(
	lastWatched: number | null,
	episodeCap: number | null,
	leftPartWay: boolean
): number {
	return resumeOr(lastWatched, pickNextEpisode(lastWatched, episodeCap), leftPartWay);
}

/** {@link pickResumeEpisode}, asking `leftPartWay` about the last
 *  watched episode of `kitsuId` — only when there is one. Omitted,
 *  nothing was left part-way. */
export function pickResumeEpisodeFor(
	kitsuId: string,
	lastWatched: number | null,
	episodeCap: number | null,
	leftPartWay?: (kitsuId: string, episode: number) => boolean
): number {
	const asked = lastWatched !== null && leftPartWay !== undefined;
	return pickResumeEpisode(lastWatched, episodeCap, asked && leftPartWay(kitsuId, lastWatched));
}

/** `lastWatched` when it was left part-way and is an episode at all,
 *  else `next` — for a caller that already picked the next episode. */
export function resumeOr(lastWatched: number | null, next: number, leftPartWay: boolean): number {
	if (!leftPartWay || lastWatched === null || !Number.isFinite(lastWatched) || lastWatched <= 0) {
		return next;
	}
	return lastWatched;
}

/** The episode a Continue card plays for a history row of `kitsuId`:
 *  {@link pickResumeEpisodeFor} on the row's episode as
 *  {@link parseHistoryEpisode} reads it, and the regular episode after
 *  it when that is an extra (or a whole episode past `routeCount`, the
 *  route's count, which defaults to `episodeCap`) and `extrasHidden`
 *  ($lib/play/extra-fallback). Shared by the home card and its row
 *  handler so the two cannot disagree. */
export function continueEpisode(
	kitsuId: string,
	epNo: string,
	episodeCap: number | null,
	leftPartWay?: (kitsuId: string, episode: number) => boolean,
	extrasHidden = false,
	routeCount: number | null = episodeCap
): number {
	return withoutHiddenExtra(
		pickResumeEpisodeFor(kitsuId, parseHistoryEpisode(epNo), episodeCap, leftPartWay),
		episodeCap,
		extrasHidden,
		routeCount
	);
}
