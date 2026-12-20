import type { AiringStatus, HistoryEntry, KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import { createFloorReads, rowTarget, type RowTarget } from './row-target';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface ContinueRowReadyDeps {
	/** Snapshot of the current history list, keyed by entry id. The
	 *  handler reads the entry to compute the row's kitsu target; a
	 *  miss means the row rotated out under us (the page navigated
	 *  away or history was refreshed), so the episode fetch is
	 *  skipped — the state write is still safe (it just lands in a
	 *  map the page no longer renders). */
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
	 *  not fetched ($lib/refill/refill). */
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
}

/** The row-ready callback, and its re-ask for when what the card's cap
 *  reads changed (an airing schedule landed, a page raised its floor). */
export interface ContinueRowReadyHandler {
	(entryId: string, match: KitsuAnimeRef | null, playableCount: number | null): void;
	/** Read the card's episode again when the episode it offers moved,
	 *  when its last read failed, or when it waited for its show's
	 *  airing; read the page after the card's episode when the aired
	 *  count stops it — at the count or replaying past it — at the end
	 *  of its page. Writes neither match nor count, and leaves alone a
	 *  row the handler was never handed or one still waiting. */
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
 *   2. Decide which Kitsu episode to fetch metadata for. Mirrors the
 *      template's cap rule — the show page's `resumeCap`: the playable
 *      count, else `match.episode_count`, stopped at the aired count —
 *      so the badge thumbnail and canonical title belong to the
 *      episode the click would actually play (pickResumeEpisode:
 *      the watched ep again when it was left part-way, else the
 *      next one against that cap), not an episode the user
 *      finished. Cour-split shows are routed through
 *      resolveHistoryEntry so the page index resolves to the parent
 *      Kitsu show's per-cour numbering.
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
	// The loader fires twice per probed row — once at match release,
	// once when the probe refines the cap. Each fire that names a NEW
	// target starts a fetch, and latest-call-wins: a stale earlier
	// fetch resolving after a newer one must not overwrite its
	// episode.
	//
	// A fire that names the SAME target as the request already in
	// flight shares it instead. That case is the common one — the
	// probe usually reports the count Kitsu already gave, or the user
	// sits below both caps — so restarting there would double the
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
	// The episode a card offers and the pages it reads ($lib/history/row-target).
	const targetOf = (entry: HistoryEntry, match: KitsuAnimeRef, playableCount: number | null) =>
		rowTarget(entry.ep_no, match, playableCount, {
			airing: deps.airingFor?.(match.id) ?? null,
			leftPartWay: deps.leftPartWay
		});
	// The page after the card's episode, for a card the aired count
	// stops, read for the floor whatever the card's episode read does: a
	// fire or a retarget can stop a card without moving it. A failed read
	// is tried again the next time the card is re-asked.
	const readFloor = createFloorReads((kitsuId, page) =>
		deps
			.fetchKitsuEpisodes(kitsuId, page, { signal: deps.signal })
			// A note that throws is logged: the read itself did not fail,
			// so it is not tried again.
			.then((eps) =>
				settleOnThrow('continue watching: aired episodes could not be noted', () =>
					deps.notePage?.(kitsuId, eps)
				)
			)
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
		// Nobody holds the read: a step that throws as it lands or fails is
		// logged. Showing the card's episode and noting the page's aired
		// episodes are guarded apart, so neither costs the other.
		void settleOnThrow('continue watching: a card episode could not be read', async () => {
			let eps: KitsuEpisode[];
			try {
				eps = await deps.fetchKitsuEpisodes(match.id, kitsuPage, { onRefill, signal: deps.signal });
			} catch {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.delete(entryId);
				deps.setEpisode(entryId, null, nextEpisode);
				return;
			}
			await settleOnThrow('continue watching: a card episode could not be shown', () => {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.set(entryId, target);
				deps.setEpisode(entryId, pick(eps), nextEpisode);
			});
			// The page's dated episodes are evidence of what has aired
			// whichever card asked for it.
			deps.notePage?.(match.id, eps);
		});
	};
	const handler = (
		entryId: string,
		match: KitsuAnimeRef | null,
		playableCount: number | null
	): void => {
		deps.setMatch(entryId, match);
		if (typeof playableCount === 'number') {
			deps.setPlayableCount(entryId, playableCount);
		}
		if (!match) return;
		const entry = deps.historyById.get(entryId);
		if (!entry) return;
		placed.add(entryId);
		// A card waiting for its show's airing reads nothing yet: what it
		// will offer is not known. `retarget` places it once it is.
		if (deps.held?.(match)) return;
		place(entryId, match, targetOf(entry, match, playableCount));
	};
	// Re-asked when what the cap reads changed. Most changes leave the
	// card on the episode it offers, and its details are already in (or
	// on their way): asking again would only repeat the read. A card
	// whose last read failed shows nothing, so it reads again, and so
	// does one that waited. The match and count are the page's already:
	// written again, each would be a new value the page acts on.
	const retarget = (entryId: string, match: KitsuAnimeRef, playableCount: number | null) => {
		if (!placed.has(entryId) || deps.held?.(match)) return;
		const entry = deps.historyById.get(entryId);
		if (!entry) return;
		const current = inFlight.get(entryId)?.target ?? shown.get(entryId);
		const t = targetOf(entry, match, playableCount);
		readFloor(match.id, t.floorPage);
		if (t.target === current) return;
		place(entryId, match, t);
	};
	return Object.assign(handler, { retarget });
}
