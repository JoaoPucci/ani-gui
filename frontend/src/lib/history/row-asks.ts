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
import { displayCap, resumeCap } from '$lib/detail/episode-caps';
import { askedTogether } from './asked-together';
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
	 *  failing while others wait asked at their pause, a row whose ask
	 *  cannot be made at a pause asked at the next, and a pause with no
	 *  row left failing starting the pauses again. Each is asked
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
	/** The count the card's pages are read against, handed as the card
	 *  asks where it goes ($lib/history/row-ready `noteCount`). */
	noteCount?: (kitsuId: string, listCap: number | null) => void;
	/** The count the row `entryId` asks with, handed as it asks, before
	 *  the backend answers ($lib/history/row-episode `hear`). */
	heardCount?: (entryId: string, kitsuId: string, listCap: number | null) => void;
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

/** Hands `note` the count the floor reads a show's pages against as
 *  each row of it asks: the highest any of its rows is read against, so
 *  it does not turn on which row asked last. A row asked with no count
 *  keeps the one it had; a row dropped (`forget`) counts no longer. */
function createShowCounts(note?: (kitsuId: string, count: number | null) => void) {
	const rows = new Map<string, { kitsuId: string; count: number }>();
	const top = (kitsuId: string): number | null => {
		let best: number | null = null;
		for (const row of rows.values())
			if (row.kitsuId === kitsuId && (best === null || row.count > best)) best = row.count;
		return best;
	};
	const asked = (entryId: string, kitsuId: string, count: number | null): void => {
		if (count !== null) rows.set(entryId, { kitsuId, count });
		else if (rows.get(entryId)?.kitsuId !== kitsuId) rows.delete(entryId);
		note?.(kitsuId, top(kitsuId));
	};
	/** A row that asks nothing any more counts for its show no longer,
	 *  from the next ask of the show's rows on. */
	const forget = (entryId: string): void => void rows.delete(entryId);
	return Object.assign(asked, { forget });
}

/** Asks where a row's card goes, and hands `then` the pages for it.
 *  `then` is not called when the backend could not answer (the ask is
 *  then asked again later, given a `signal`), nor for an answer that
 *  lands after one to a later ask for the same row, or after the row
 *  was dropped: each row's asks are taken in the order they were made.
 *  A `then` that throws has not taken its answer: the throw is logged,
 *  and the ask is asked again as one that failed. */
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
	// The show each row was last asked for: an earlier ask's answer for
	// another show, landing first, is for the row as it no longer reads.
	const shownFor = new Map<string, string>();
	// The failed asks are asked again together, on one set of pauses:
	// each pause asks every row then failed, in one request.
	const together = askedTogether(deps.steps, () => [...again.values()], deps.signal);
	const noteCount = createShowCounts(deps.noteCount);
	const ask = (
		entryId: string,
		entry: Pick<HistoryEntry, 'ep_no' | 'kitsu_id'>,
		match: KitsuAnimeRef,
		playableCount: number | null,
		then: (t: RowTarget) => void
	): void => {
		const raise = (cap: number | null) => stepsCapOf(deps.stepsCap, match.id, cap);
		const counted = raise(playableCount ?? match.episode_count ?? null);
		// The count the show page draws its list with, which tells a list
		// numbered on from an earlier season ($lib/detail/episode-caps).
		const airing = deps.airingFor?.(match.id) ?? null;
		const listCap = raise(displayCap(playableCount, match.episode_count ?? null, airing));
		noteCount(entryId, match.id, listCap);
		deps.heardCount?.(entryId, match.id, listCap);
		const cap = resumeCap(
			playableCount,
			match.episode_count ?? null,
			deps.airingFor?.(match.id) ?? null,
			raise
		);
		// Made before it is numbered: an ask that cannot be made leaves
		// the row's latest ask, and its way of asking again, as they were.
		const made = continueAsk(entry, match.id, cap, deps.leftPartWay, deps.modeOf, deps.versionOf);
		const call = ++calls;
		latest.set(entryId, call);
		shownFor.set(entryId, match.id);
		// Asks the row again, as the page reads it now. A row whose ask
		// this no longer is leaves the rows asked again.
		const retry = (): void => {
			// The row as the page reads it now: read again after a link
			// elsewhere, it is a new object, perhaps further on. Linked to
			// another show, it is that show's match that fires it.
			const now = deps.historyById ? deps.historyById.get(entryId) : entry;
			const mine = latest.get(entryId) === call && deps.present?.(entryId) !== false;
			if (mine && now && (now.kitsu_id ?? null) === (entry.kitsu_id ?? null))
				return ask(entryId, now, match, playableCount, then);
			if (again.get(entryId) === retry) again.delete(entryId);
		};
		void together.send(made).then((nextEpisode) => {
			if ((answered.get(entryId) ?? 0) > call || shownFor.get(entryId) !== match.id) return;
			answered.set(entryId, call);
			// A card that throws as it takes its answer has not taken it:
			// the ask failed.
			const failed =
				nextEpisode === undefined ||
				!took(() => then(rowTarget(match.id, nextEpisode, { counted, cap, listCap })));
			// Failed, it is asked again later while it stays the row's
			// latest ask; answered, nothing is.
			if (failed) again.set(entryId, retry);
			else again.delete(entryId);
			together.settled(failed);
		});
	};
	const drop = (entryId: string): void => {
		const call = ++calls;
		latest.set(entryId, call);
		answered.set(entryId, call);
		again.delete(entryId);
		noteCount.forget(entryId);
	};
	return Object.assign(ask, { drop });
}

/** Runs `take`; whether it ran without a throw, which is logged. */
function took(take: () => void): boolean {
	try {
		take();
		return true;
	} catch (thrown) {
		console.error('row-asks: a card could not take where it goes', thrown);
		return false;
	}
}
