import type { HistoryEntry, KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import { EPISODES_KITSU_PAGE_SIZE } from './resolve';
import { continueAsk } from './continue-ask';
import { stepsCapOf } from './resume-asks';
import type { Steps, StepsAsk } from '$lib/availability/steps';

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
	/** The audio `kitsuId` plays in, when it is known: the card's ask
	 *  names it ($lib/history/continue-ask). Omitted, none is named. */
	modeOf?: (kitsuId: string) => string | null;
	/** The copy a question about `kitsuId` in the audio `mode` names:
	 *  with the video sources on, the one it was last served in while
	 *  the choice at that play stands; else the one chosen ($lib/versions/served-copy
	 *  `askedCopy`). Omitted, none is named. */
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined;
	/** Where Continue goes from where the viewer stands, as the backend
	 *  answers it ($lib/availability/steps-ask `askSteps`). */
	steps: (asks: StepsAsk[]) => Promise<Steps[]>;
	/** The cap Continue reads for `kitsuId` past a gap and through the
	 *  episodes held back ($lib/history/continue-held `continueCap`), as
	 *  the card asks with it. Omitted, the count is the cap. */
	stepsCap?: (kitsuId: string, cap: number | null) => number | null;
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
 *      backend answers for the row's Continue at the template's cap,
 *      `playableCount ?? match.episode_count`
 *      (`POST /api/availability/steps`), so the badge thumbnail and
 *      canonical title belong to the episode the click would actually
 *      play (the watched ep again when it was left part-way, else the
 *      next one against that cap), not an episode the user finished.
 *      Answers for a row are taken in the order the row fired: one
 *      that lands after a later fire's answer, or its failure, is
 *      dropped. A row the backend could not answer for fetches
 *      nothing. Cour-split shows are routed through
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
export function makeContinueRowReadyHandler(
	deps: ContinueRowReadyDeps
): (entryId: string, match: KitsuAnimeRef | null, playableCount: number | null) => void {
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
	// The fires, numbered; each row's latest one answered so far, a
	// failure included: an answer to an older fire, landing after it,
	// is for the row as it no longer reads.
	let calls = 0;
	const answered = new Map<string, number>();
	return (entryId, match, playableCount) => {
		deps.setMatch(entryId, match);
		if (typeof playableCount === 'number') {
			deps.setPlayableCount(entryId, playableCount);
		}
		if (!match) return;
		const entry = deps.historyById.get(entryId);
		if (!entry) return;
		// Raw ep_no — not resolveHistoryEntry.kitsuEpisode. The resolver
		// defensively normalizes a malformed ep_no (`'abc'`, `'0'`,
		// empty) to displayEpisode=1, which would make the row advance
		// to episode 2 (last+1=1+1) instead of reading as a no-history
		// row. The home card reads the raw ep_no the same way
		// ($lib/history/continue-ask).
		// The cap the card's click asks with: past a gap and through the
		// episodes held back, so the details fetched are the card's.
		const cap = stepsCapOf(deps.stepsCap, match.id, playableCount ?? match.episode_count ?? null);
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
				fetchFor(entryId, match, nextEpisode);
			});
	};

	function fetchFor(entryId: string, match: KitsuAnimeRef, nextEpisode: number): void {
		const kitsuPage = Math.max(1, Math.ceil(nextEpisode / EPISODES_KITSU_PAGE_SIZE));
		const target = `${match.id}|${kitsuPage}|${nextEpisode}`;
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
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.set(entryId, target);
				deps.setEpisode(entryId, pick(eps), nextEpisode);
			})
			.catch(() => {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.delete(entryId);
				deps.setEpisode(entryId, null, nextEpisode);
			});
	}
}
