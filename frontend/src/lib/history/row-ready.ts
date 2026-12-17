import type { AiringStatus, HistoryEntry, KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { cardWaits } from './checked-rows.svelte';
import { createRowAsks } from './row-asks';
import { createFloorReads, type RowTarget } from './row-target';

export interface ContinueRowReadyDeps {
	/** The current history list, keyed by entry id. The handler reads
	 *  the entry to compute the row's kitsu target; a miss means the row
	 *  is not in the map, so the episode fetch is skipped. Home fills it
	 *  as its history loads and reads again, and empties it only on the
	 *  first load: a removed or cleared row stays in it (`present`). */
	historyById: Map<string, HistoryEntry>;
	/** IPC wrapper for `/api/kitsu/episodes/<id>?page=N`. Factored out
	 *  so tests can supply a synchronous stub instead of mocking the
	 *  api module. */
	fetchKitsuEpisodes: (
		kitsuId: string,
		page: number,
		opts?: { onRefill?: (eps: KitsuEpisode[]) => void; signal?: AbortSignal }
	) => Promise<KitsuEpisode[]>;
	/** Aborted when the page leaves: a refill that lands after it is
	 *  not fetched ($lib/refill/refill), and a row's failed ask is no
	 *  longer asked again ($lib/history/row-asks). */
	signal?: AbortSignal;
	/** Put a refilled still on the episode the card shows, in place —
	 *  the card keeps its episode, and only its image changes. */
	fillThumbnail?: (
		entryId: string,
		episodeId: string,
		thumbnail: { original: string | null }
	) => void;
	/** Setters for the three pieces of page state the row owns. The
	 *  page side provides one-line Svelte reassignments
	 *  (`historyMatches = { ...historyMatches, [id]: m }` and friends)
	 *  so all reactivity stays component-scoped. */
	setMatch: (entryId: string, match: KitsuAnimeRef | null) => void;
	setPlayableCount: (entryId: string, count: number) => void;
	/** `forEpisode` is the episode the answer was fetched for: a card
	 *  whose offered episode has moved on can then tell an answer
	 *  (including "nothing found") that is not its own. */
	setEpisode: (entryId: string, episode: KitsuEpisode | null, forEpisode: number) => void;
	/** Whether `episode` of `kitsuId` was left part-way, its position
	 *  kept — the card then shows that episode, which its click plays.
	 *  Omitted, nothing was. */
	leftPartWay?: (kitsuId: string, episode: number) => boolean;
	/** The audio `kitsuId` plays in, when it is known: the card's ask
	 *  names it ($lib/history/continue-ask). Omitted, none is named. */
	modeOf?: (kitsuId: string) => string | null;
	/** The copy a question about `kitsuId` in the audio `mode` names:
	 *  with the video sources on, the one it was last served in while
	 *  the choice at that play stands; else the one chosen ($lib/versions/served-copy
	 *  `askedCopy`). Omitted, none is named. */
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined;
	/** Whether the row `entryId` is still in the history the page reads
	 *  ($lib/history/row-asks). */
	present?: (entryId: string) => boolean;
	/** Where Continue goes from where the viewer stands, as the backend
	 *  answers it ($lib/availability/steps-ask `askSteps`). */
	steps: (asks: StepsAsk[]) => Promise<Steps[]>;
	/** The cap Continue reads for `kitsuId` past a gap and through the
	 *  episodes held back ($lib/history/continue-held `continueCap`), as
	 *  the card asks with it, before the aired count stops it. Omitted,
	 *  the count is the cap. */
	stepsCap?: (kitsuId: string, cap: number | null) => number | null;
	/** What is known of the show's airing, the floor its pages proved
	 *  included ($lib/history/continue-airing.svelte): the card's episode stops
	 *  at the aired count, as the show page's Continue does. Null, or
	 *  omitted, when nothing is known — which gates nothing. */
	airingFor?: (kitsuId: string) => AiringStatus | null;
	/** Each episode page read for a card, under the show it is of: the
	 *  dated episodes on it are a floor under the aired count. */
	notePage?: (kitsuId: string, eps: KitsuEpisode[]) => void;
	/** Whether the card waits for its show's airing before it offers an
	 *  episode ($lib/history/continue-airing.svelte `held`): nothing is
	 *  read for it until `retarget`. Omitted, no card waits. */
	held?: (match: KitsuAnimeRef) => boolean;
	/** Whether the row's check has landed ($lib/history/checked-rows.svelte):
	 *  until it has, the card asks nothing and reads nothing, as it does
	 *  waiting for its show's airing, and `retarget` places it once it
	 *  has. Omitted, every row counts as checked. */
	checked?: (entryId: string) => boolean;
}

/** The row-ready callback, and its re-ask for when what the card's cap
 *  reads changed (an airing schedule landed, a page raised its floor). */
export interface ContinueRowReadyHandler {
	(entryId: string, match: KitsuAnimeRef | null, playableCount: number | null): void;
	/** Ask where the card goes again, at the cap as it reads now, and
	 *  read the card's episode again when the episode it offers moved,
	 *  when its last read failed, or when it waited for its show's
	 *  airing or its check; read the page after the card's episode when the aired
	 *  count stops it — at the count or replaying past it — at the end
	 *  of its page. Writes neither match nor count, and leaves alone a
	 *  row the handler was never handed or one still waiting — for its
	 *  show's airing or its check. */
	retarget: (entryId: string, match: KitsuAnimeRef, playableCount: number | null) => void;
}

/**
 * Builds the loader's `onRowReady` callback. The callback handles
 * three concerns the home page's Continue Watching strip ties
 * together when a row's match + playable count both land:
 *
 *   1. Surface the resolved match and (when known) playable count
 *      via the page-side setters. The page reads
 *      `historyMatches[entry.id]` to decide whether the card flips
 *      to its resumable button form, so the match write here is what
 *      gates the click affordance.
 *
 *   2. Decide which Kitsu episode to fetch metadata for: the one the
 *      backend answers for the row's Continue at the template's cap
 *      (`POST /api/availability/steps`) — the show page's `resumeCap`:
 *      the playable count, else `match.episode_count`, on past a gap
 *      and through the episodes held back (`stepsCap`), stopped at the
 *      aired count — so the badge thumbnail and canonical title belong
 *      to the episode the click would actually play (the watched ep
 *      again when it was left part-way, else the next one against that
 *      cap), not an episode the user finished. Answers for a row are
 *      taken in the order the row fired: one that lands after a later
 *      fire's answer, or its failure, or after a fire that asks
 *      nothing (a row waiting, unmatched or gone), is dropped. An ask
 *      the backend could not answer fetches nothing, and is asked
 *      again on the longer pauses until answered, replaced or dropped,
 *      for the row as the page reads it then, while it is in the
 *      history and names the same show. The page read is the one
 *      the answered episode falls on in the matched show's own
 *      numbering ($lib/history/row-target `pageOf`).
 *
 *   3. Stream the episode metadata in via fetchKitsuEpisodes. The
 *      `number` field wins when present; `relative_number` is the
 *      last-resort fallback (Kitsu returns absolute episode numbers
 *      for some multi-cour shows). Either fetch path that doesn't
 *      surface a usable episode degrades to `null`, which the
 *      template renders as the show poster instead of an episode
 *      thumbnail.
 *
 * Lives in $lib so the home component's `<script>` stays a thin
 * adapter — extracted per AGENTS.md §2 ("more than a couple of
 * lines of imperative logic [...] extract it into a sibling .ts
 * module under $lib and unit-test the module").
 */
export function makeContinueRowReadyHandler(deps: ContinueRowReadyDeps): ContinueRowReadyHandler {
	// A row is fired more than once — at match release, when the probe
	// refines the cap, when its row is read again, when a click learns
	// a cap — and retargeted when what its cap reads changes. On Home a
	// card waiting for its check starts nothing until the check lands:
	// the probe's retargets it, and a click's count or a link marks it
	// checked before it fires the card. Each fire that names a NEW target starts a fetch,
	// and latest-call-wins: a stale earlier fetch resolving after a
	// newer one must not overwrite its episode.
	//
	// A fire that names the SAME target as the request already in
	// flight shares it instead. That case is the common one — a later
	// fire usually names the episode the card already offers — so
	// restarting there would double the
	// cold-cache episode traffic for most Continue rows, and would
	// hand the row's outcome to the newer request: if it failed while
	// the original succeeded, the catch would write null and discard
	// the good response as stale.
	//
	// The entry is dropped once its request settles, so this shares
	// in-flight work without becoming a cache — a later re-fire for
	// the same target issues a fresh request.
	const inFlight = new Map<string, { target: string; token: object }>();
	// The target each row's card shows, once its request settled: a
	// refill applies only to the card still showing its target.
	const shown = new Map<string, string>();
	// Rows handed a match: a retarget leaves any other alone.
	const placed = new Set<string>();
	// Where the card goes, as the backend answers for the row at the
	// card's cap, and the pages it reads for it ($lib/history/row-asks).
	const targetOf = createRowAsks(deps);
	// The page after the card's episode, for a card the aired count
	// stops, read for the floor whatever the card's episode read does: a
	// fire or a retarget can stop a card without moving it. A failed read
	// is tried again the next time the card is re-asked.
	const readFloor = createFloorReads((kitsuId, page) =>
		deps
			.fetchKitsuEpisodes(kitsuId, page, { signal: deps.signal })
			.then((eps) => deps.notePage?.(kitsuId, eps))
	);
	// Read the card's episode, unless that read is already out.
	const place = (entryId: string, match: KitsuAnimeRef, t: RowTarget): void => {
		const { nextEpisode, kitsuPage, floorPage, target } = t;
		readFloor(match.id, floorPage);
		if (inFlight.get(entryId)?.target === target) return;
		const token = {};
		inFlight.set(entryId, { target, token });
		// A settled request clears its own entry, but only while it is
		// still the current one — a superseded request must leave the
		// newer entry alone.
		const settle = () => {
			if (inFlight.get(entryId)?.token === token) inFlight.delete(entryId);
		};
		const pick = (eps: KitsuEpisode[]) =>
			eps.find((e) => e.number === nextEpisode) ??
			eps.find((e) => e.relative_number === nextEpisode) ??
			null;
		// A thumbnail AniList's pacing held back lands later: the card
		// takes it while it still shows this episode and no newer
		// request has replaced it.
		const onRefill = (eps: KitsuEpisode[]) => {
			if (shown.get(entryId) !== target || inFlight.has(entryId)) return;
			const ep = pick(eps);
			if (ep?.thumbnail?.original) deps.fillThumbnail?.(entryId, ep.id, ep.thumbnail);
		};
		void deps
			.fetchKitsuEpisodes(match.id, kitsuPage, { onRefill, signal: deps.signal })
			.then((eps) => {
				if (inFlight.get(entryId)?.token === token) {
					settle();
					shown.set(entryId, target);
					deps.setEpisode(entryId, pick(eps), nextEpisode);
				}
				// The page's dated episodes are evidence of what has aired
				// whichever card asked for it.
				deps.notePage?.(match.id, eps);
			})
			.catch(() => {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.delete(entryId);
				deps.setEpisode(entryId, null, nextEpisode);
			});
	};
	// Whether the card waits before it asks where it goes: for its show's
	// airing, or for its check.
	const waits = cardWaits(deps);
	const handler = (
		entryId: string,
		match: KitsuAnimeRef | null,
		playableCount: number | null
	): void => {
		deps.setMatch(entryId, match);
		if (typeof playableCount === 'number') {
			deps.setPlayableCount(entryId, playableCount);
		}
		const entry = deps.historyById.get(entryId);
		// Whatever the row asked before is for the row as it no longer
		// reads: a fire that asks nothing ends it.
		if (!match || !entry) return targetOf.drop(entryId);
		placed.add(entryId);
		// A card waiting for its show's airing, or for its check, reads
		// nothing yet: what it will offer is not known. `retarget` places
		// it once it is.
		if (waits(entryId, match)) return targetOf.drop(entryId);
		targetOf(entryId, entry, match, playableCount, (t) => place(entryId, match, t));
	};
	// Re-asked when what the cap reads changed: the backend is asked
	// where the card goes at the cap as it reads now. Most changes leave
	// the card on the episode it offers, and its details are already in
	// (or on their way): reading them again would only repeat the read. A card
	// whose last read failed shows nothing, so it reads again, and so
	// does one that waited. The match and count are the page's already:
	// written again, each would be a new value the page acts on.
	const retarget = (entryId: string, match: KitsuAnimeRef, playableCount: number | null) => {
		if (!placed.has(entryId) || waits(entryId, match)) return;
		const entry = deps.historyById.get(entryId);
		if (!entry) return;
		targetOf(entryId, entry, match, playableCount, (t) => {
			const current = inFlight.get(entryId)?.target ?? shown.get(entryId);
			readFloor(match.id, t.floorPage);
			if (t.target === current) return;
			place(entryId, match, t);
		});
	};
	return Object.assign(handler, { retarget });
}
