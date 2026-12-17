/**
 * Where a Continue card goes, as the backend answers for its row
 * (`POST /api/availability/steps`), and the Kitsu pages the card reads
 * for that episode ($lib/history/row-target) — for Home's row-ready
 * handler ($lib/history/row-ready), which reads the card's details.
 *
 * The cap the card asks with is the one its click asks with: the
 * playable count, else the show's, on past a gap and through the
 * episodes held back (`stepsCap`), then stopped at the aired count
 * (`resumeCap`, the show page's rule), so the details fetched are the
 * card's. The row is read by its raw `ep_no` — not
 * resolveHistoryEntry.kitsuEpisode. The resolver defensively
 * normalizes a malformed ep_no (`'abc'`, `'0'`, empty) to
 * displayEpisode=1, which would make the row advance to episode 2
 * (last+1=1+1) instead of reading as a no-history row. The home card
 * reads the raw ep_no the same way ($lib/history/continue-ask).
 */

import type { AiringStatus, HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { resumeCap } from '$lib/detail/episode-caps';
import { continueAsk } from './continue-ask';
import { stepsCapOf } from './resume-asks';
import { rowTarget, type RowTarget } from './row-target';

/** What a row's ask reads: the backend's steps, and what the card's
 *  cap and its ask are made of. */
export interface RowAskDeps {
	steps: (asks: StepsAsk[]) => Promise<Steps[]>;
	stepsCap?: (kitsuId: string, cap: number | null) => number | null;
	airingFor?: (kitsuId: string) => AiringStatus | null;
	leftPartWay?: (kitsuId: string, episode: number) => boolean;
	modeOf?: (kitsuId: string) => string | null;
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined;
}

/** Asks where a row's card goes, and hands `then` the pages for it.
 *  `then` is not called when the backend could not answer, nor for an
 *  answer that lands after one to a later ask for the same row: each
 *  row's asks are taken in the order they were made. */
export function createRowAsks(
	deps: RowAskDeps
): (
	entryId: string,
	entry: Pick<HistoryEntry, 'ep_no'>,
	match: KitsuAnimeRef,
	playableCount: number | null,
	then: (t: RowTarget) => void
) => void {
	// The asks, numbered; each row's latest one answered so far, a
	// failure included: an answer to an older one, landing after it, is
	// for the row as it no longer reads.
	let calls = 0;
	const answered = new Map<string, number>();
	return (entryId, entry, match, playableCount, then) => {
		const raise = (cap: number | null) => stepsCapOf(deps.stepsCap, match.id, cap);
		const counted = raise(playableCount ?? match.episode_count ?? null);
		const cap = resumeCap(
			playableCount,
			match.episode_count ?? null,
			deps.airingFor?.(match.id) ?? null,
			raise
		);
		const call = ++calls;
		void deps
			.steps([continueAsk(entry, match.id, cap, deps.leftPartWay, deps.modeOf, deps.versionOf)])
			.then(
				(answers) => answers[0]?.resume.episode,
				() => undefined
			)
			.then((nextEpisode) => {
				if ((answered.get(entryId) ?? 0) > call) return;
				answered.set(entryId, call);
				if (nextEpisode === undefined) return;
				then(rowTarget(match.id, nextEpisode, { counted, cap }));
			});
	};
}
