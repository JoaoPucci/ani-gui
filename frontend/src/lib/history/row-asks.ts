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
import { AskedLater } from '$lib/availability/steps-later';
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
	/** Aborted as the page goes. Given, a row's ask that failed is asked
	 *  again after the longer pauses a page's questions are
	 *  ($lib/availability/steps-later), the rows' together: one set of
	 *  pauses, each asking every row then failed in one request, a row
	 *  failing while others wait asked at their pause. Each is asked
	 *  until it is answered, a later
	 *  ask for the row replaces it, the row is dropped, the row is gone
	 *  from `historyById` or names another show there, `present` says it
	 *  is gone, or the page has gone. */
	signal?: AbortSignal;
	/** The rows the page holds, by id: a failed ask is asked again for
	 *  the row as it reads now, and not for one gone from it or naming
	 *  another show (`kitsu_id`) than when it was asked. Omitted, the row
	 *  as it was asked. */
	historyById?: ReadonlyMap<string, Pick<HistoryEntry, 'ep_no' | 'kitsu_id'>>;
	/** Whether the row `entryId` is still in the history the page reads,
	 *  which its map of rows does not say for a row removed or cleared.
	 *  A row folded into another card of its show is still in it.
	 *  Omitted, every row is. */
	present?: (entryId: string) => boolean;
}

/** One ask for a row's card, and `drop`, which ends whatever the row
 *  asked before: an answer still out is not taken, and a failed ask is
 *  not asked again. */
type RowAsk = ((
	entryId: string,
	entry: Pick<HistoryEntry, 'ep_no' | 'kitsu_id'>,
	match: KitsuAnimeRef,
	playableCount: number | null,
	then: (t: RowTarget) => void
) => void) & { drop: (entryId: string) => void };

/** Asks where a row's card goes, and hands `then` the pages for it.
 *  `then` is not called when the backend could not answer (the ask is
 *  then asked again later, given a `signal`), nor for an answer that
 *  lands after one to a later ask for the same row, or after the row
 *  was dropped: each row's asks are taken in the order they were made. */
export function createRowAsks(deps: RowAskDeps): RowAsk {
	// The asks, numbered; each row's latest one answered so far, a
	// failure included: an answer to an older one, landing after it, is
	// for the row as it no longer reads.
	let calls = 0;
	const answered = new Map<string, number>();
	// Each row's latest ask, how to ask it again, and what asks it again
	// once it failed.
	const latest = new Map<string, number>();
	const again = new Map<string, () => void>();
	// The failed asks are asked again together, on one set of pauses:
	// each pause asks every row then failed, in one request.
	let batch: { ask: StepsAsk; answer: (episode: number | undefined) => void }[] | null = null;
	const askAgain = () => {
		batch = [];
		for (const retry of [...again.values()]) {
			// A row whose ask cannot be made is not asked; the others are.
			try {
				retry();
			} catch {
				continue;
			}
		}
		const asked = batch;
		batch = null;
		// Nothing failing is left to ask: the pauses start again.
		if (asked.length === 0) return later?.settled(false);
		void deps.steps(asked.map((a) => a.ask)).then(
			(answers) => asked.forEach((a, i) => a.answer(answers[i]?.resume.episode)),
			() => asked.forEach((a) => a.answer(undefined))
		);
	};
	let later: AskedLater | null = null;
	const laterFor = (signal: AbortSignal): AskedLater =>
		(later ??= new AskedLater(askAgain, signal));
	// One ask's episode: in the pause's request while one is being made.
	const send = (ask: StepsAsk): Promise<number | undefined> => {
		if (batch) {
			const joined = batch;
			return new Promise((answer) => joined.push({ ask, answer }));
		}
		return deps.steps([ask]).then(
			(answers) => answers[0]?.resume.episode,
			() => undefined
		);
	};
	const ask = (
		entryId: string,
		entry: Pick<HistoryEntry, 'ep_no' | 'kitsu_id'>,
		match: KitsuAnimeRef,
		playableCount: number | null,
		then: (t: RowTarget) => void
	): void => {
		const raise = (cap: number | null) => stepsCapOf(deps.stepsCap, match.id, cap);
		const counted = raise(playableCount ?? match.episode_count ?? null);
		const cap = resumeCap(
			playableCount,
			match.episode_count ?? null,
			deps.airingFor?.(match.id) ?? null,
			raise
		);
		const call = ++calls;
		latest.set(entryId, call);
		void send(
			continueAsk(entry, match.id, cap, deps.leftPartWay, deps.modeOf, deps.versionOf)
		).then((nextEpisode) => {
			if ((answered.get(entryId) ?? 0) > call) return;
			answered.set(entryId, call);
			// Failed, it is asked again later while it stays the row's
			// latest ask; answered, nothing is.
			if (nextEpisode === undefined)
				again.set(entryId, () => {
					if (latest.get(entryId) !== call || deps.present?.(entryId) === false) return;
					// The row as the page reads it now: read again after a
					// link elsewhere, it is a new object, perhaps further on.
					// Linked to another show, it is that show's match that fires it.
					const now = deps.historyById ? deps.historyById.get(entryId) : entry;
					if (now && (now.kitsu_id ?? null) === (entry.kitsu_id ?? null))
						ask(entryId, now, match, playableCount, then);
				});
			else again.delete(entryId);
			if (deps.signal) laterFor(deps.signal).settled(nextEpisode === undefined);
			if (nextEpisode === undefined) return;
			then(rowTarget(match.id, nextEpisode, { counted, cap }));
		});
	};
	const drop = (entryId: string): void => {
		const call = ++calls;
		latest.set(entryId, call);
		answered.set(entryId, call);
		again.delete(entryId);
	};
	return Object.assign(ask, { drop });
}
