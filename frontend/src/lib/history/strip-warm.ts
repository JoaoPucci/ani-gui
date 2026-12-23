// Warming a Continue Watching strip's AniList fills up front.
//
// Each card asks for its episodes, and its show's detail, only once
// its own row is ready, and on a cold cache rows land seconds apart:
// the backend would then fill each card's stills and banner from
// AniList on its own. Most history rows record the Kitsu id of the
// show the user played, so as soon as the history is loaded Home hands
// the backend those ids at once, and the backend asks AniList for the
// whole strip together; a card that asks later finds its answer kept,
// or shares the lookup still out. A card whose show's warm is still out
// waits for it ($lib/history/cap-timers).
//
// A row that recorded no Kitsu id is matched by title, a few seconds
// into the visit. Once every row's match has landed, Home hands the
// backend the shows those rows matched in a second warm
// ({@link warmTitleMatched}).

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';

/** The most ids one warm carries: one page of AniList's batch. */
export const STRIP_WARM_MAX = 50;

/** The Kitsu ids the strip's rows recorded, in strip order, each once,
 *  at most {@link STRIP_WARM_MAX}. Rows without one are matched by
 *  title and fill on their own. */
export function stripWarmIds(history: HistoryEntry[]): string[] {
	const ids: string[] = [];
	for (const entry of history) {
		const id = entry.kitsu_id;
		if (!id || ids.includes(id)) continue;
		ids.push(id);
		if (ids.length === STRIP_WARM_MAX) break;
	}
	return ids;
}

/** The rows' matches, by row id, as Home's load has them: a match, or
 *  null for a row that matched nothing. */
export type RowMatches = Readonly<Record<string, Pick<KitsuAnimeRef, 'id'> | null | undefined>>;

/** The Kitsu ids the rows matched by title (`matches`), the rows that
 *  recorded none, in strip order, each once, leaving out the ids a warm
 *  already carried (`carried`), at most {@link STRIP_WARM_MAX}. */
export function titleMatchedIds(
	history: HistoryEntry[],
	matches: RowMatches,
	carried: ReadonlySet<string>
): string[] {
	const ids: string[] = [];
	for (const entry of history) {
		if (entry.kitsu_id) continue;
		const id = matches[entry.id]?.id;
		if (!id || carried.has(id) || ids.includes(id)) continue;
		ids.push(id);
		if (ids.length === STRIP_WARM_MAX) break;
	}
	return ids;
}

export interface StripWarmDeps {
	/** The backend's warm (`continueWarm` in `$lib/api`). */
	warm: (ids: string[], opts: { signal?: AbortSignal }) => Promise<void>;
	/** Home's reads: leaving the page drops the warm. */
	signal?: AbortSignal;
}

/** How a warm ended for the cards waiting on it: `answered` once the
 *  backend has filled what it could (a show AniList held back included),
 *  `failed` when the request failed or Home left. */
export type WarmOutcome = 'answered' | 'failed';

/** A warm on its way: the shows it carries and how it ends. */
export interface WarmInFlight {
	ids: ReadonlySet<string>;
	settled: Promise<WarmOutcome>;
}

/** Ask the backend once for the whole strip. A warm that fails or is
 *  dropped leaves each card to fill on its own, as before; the answer
 *  says which shows it carried and how it ended, for the cards'
 *  episode wait ({@link createWarmWatch}). Null when no row recorded a
 *  Kitsu id. */
export function warmContinueStrip(
	history: HistoryEntry[],
	deps: StripWarmDeps
): WarmInFlight | null {
	return sentWarm(stripWarmIds(history), deps);
}

/** A warm of `ids`, sent; null, and nothing sent, when there are none. */
function sentWarm(ids: string[], deps: StripWarmDeps): WarmInFlight | null {
	if (ids.length === 0) return null;
	const settled = deps.warm(ids, { signal: deps.signal }).then(
		(): WarmOutcome => 'answered',
		(): WarmOutcome => 'failed'
	);
	return { ids: new Set(ids), settled };
}

/** Ask the backend once more, for the shows the rows matched by title
 *  ({@link titleMatchedIds}), as {@link warmContinueStrip} asks for the
 *  recorded ones. Null when there are none. */
export function warmTitleMatched(
	history: HistoryEntry[],
	matches: RowMatches,
	carried: ReadonlySet<string>,
	deps: StripWarmDeps
): WarmInFlight | null {
	return sentWarm(titleMatchedIds(history, matches, carried), deps);
}

/** What {@link seedTitleMatched} hands the shows to. */
export interface TitleSeedDeps {
	/** The backend's seed of the card checks' grouping read
	 *  (`availabilitySeed` in `$lib/api`). */
	seed: (ids: string[], opts: { signal?: AbortSignal }) => Promise<void>;
	/** Home's reads: leaving the page drops the seed. */
	signal?: AbortSignal;
}

/** Hand the backend the shows the rows matched by title
 *  ({@link titleMatchedIds}), without waiting for it; the shows handed
 *  on, or null when there were none. */
export function seedTitleMatched(
	history: HistoryEntry[],
	matches: RowMatches,
	carried: ReadonlySet<string>,
	deps: TitleSeedDeps
): string[] | null {
	const ids = titleMatchedIds(history, matches, carried);
	if (ids.length === 0) return null;
	// Nobody waits on it: a seed that fails leaves each card's check to
	// ask on its own, as before.
	deps.seed(ids, { signal: deps.signal }).catch(() => {});
	return ids;
}

/** The warms Home has sent this visit, for a card to ask whether one
 *  is still out for its show. */
export function createWarmWatch() {
	const out = new Set<WarmInFlight>();
	return {
		/** Note a warm Home just sent. */
		track(warm: WarmInFlight | null): void {
			if (!warm) return;
			out.add(warm);
			void warm.settled.then(() => out.delete(warm));
		},
		/** How the warm still out for `kitsuId` ends, or null when none
		 *  is: the show was in no warm, or its warm has ended. */
		pendingFor(kitsuId: string): Promise<WarmOutcome> | null {
			for (const warm of out) if (warm.ids.has(kitsuId)) return warm.settled;
			return null;
		}
	};
}
