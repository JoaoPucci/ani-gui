import type { HistoryEntry, KitsuAnimeRef, UnsettledReason } from '$lib/api';
import type { KeptCount } from './kept-counts';
import { createApproximateCollector, type ApproximateRow } from './approximate-retry';
import { probeScope } from '$lib/availability/probe-scope';
import {
	inStripOrder,
	matchesSettled,
	probeRow,
	rowMode,
	rowWaiting,
	settledProbe
} from './row-probe';
import { releaseRow } from './continue-watching-release';
import { landProbe, rowJob, wanted, type RowCheckLoad, type RowJob } from './row-checks';
import { checkKept, probeHolding } from './row-kept';
import { createDrain } from './load-drain';
import { matchInTurns } from './match-turns';

export interface ContinueWatchingState {
	matches: Record<string, KitsuAnimeRef | null>;
	playableCounts: Record<string, number>;
	/**
	 * Rows the scraper gate refused, so their cap is the search hit's
	 * count rather than a confirmed one. The loader is the only thing
	 * that sees the flag per row, so it collects them here for
	 * `retryApproximateCaps` to ask again once the breaker recovers.
	 *
	 * Carries the match, not just the id: a re-probe is the same
	 * availability call this pass made, and that call is keyed on the
	 * match. Rows with no count at all are absent — there is no wrong
	 * number to correct, only the match.episode_count fallback the
	 * card already shows.
	 */
	approximateRows: ApproximateRow[];
}

export interface ContinueWatchingLoaderDeps {
	resolveMatch: (entry: HistoryEntry) => Promise<KitsuAnimeRef | null>;
	/**
	 * Per-row availability lookup — same `checkAvailability` the detail
	 * page issues for `playableEpisodeCount`. Already cache-first on
	 * the backend (SQLite hit → fast; cache miss → live the provider
	 * probe). Drop-in replacement for what was a batch + probe split:
	 * the per-row contract removes the slowest-match gate that the
	 * batch previously introduced.
	 */
	fetchAvailability: (
		match: KitsuAnimeRef,
		mode: 'sub' | 'dub',
		/** The page the load belongs to: aborted once it is left. */
		signal: AbortSignal,
		/** Told when the check's request is sent. */
		onSent?: () => void
	) => Promise<{
		episode_count: number | null;
		episode_count_approximate?: boolean;
		unsettled?: UnsettledReason;
		/** No source the check asked could be reached
		 *  ($lib/availability/offer `PageAvailability.unreached`). */
		unreached?: true;
	} | null>;
	/**
	 * Resolves to the configured availability mode, the default for a
	 * show with no audio of its own (`modeFor`). Async because the home
	 * page bootstraps settingsGet() in parallel with historyList() — the
	 * loader must hold on per-row probes until the default is known,
	 * otherwise it would read the wrong (sub vs. dub) playable count
	 * while startResume later plays in the show's mode, which falls back
	 * to the same default.
	 */
	getMode: () => Promise<'sub' | 'dub'>;
	/**
	 * The audio a row's show plays in, given the configured mode as the
	 * default (`audioFor` in `$lib/play/audio-choice`). Omitted, every
	 * row reads the configured mode.
	 */
	modeFor?: (kitsuId: string, fallback: 'sub' | 'dub') => 'sub' | 'dub';
	/**
	 * Fired per entry the moment its match is known — WITHOUT waiting
	 * on the availability probe — and a second time if a probe later
	 * refines the playable cap. The page uses this to write its
	 * historyMatches / historyPlayableCounts maps incrementally: the
	 * first call is what renders the card and enables its click (cap
	 * falls back to match.episode_count), the refinement call tightens
	 * the cap. No-match rows release with `(null, null)`. Optional —
	 * callers that just want the final maps can skip it.
	 */
	onRowReady?: (
		entryId: string,
		match: KitsuAnimeRef | null,
		playableCount: number | null,
		/** True when the count came from the search hit rather than the
		 *  detail fetch — it can run high, so the click must revalidate
		 *  rather than treat it as a confirmed cap. */
		approximate?: boolean
	) => void;
	/**
	 * Fired once a row is checked — its probe answered (with
	 * `onRowUnanswered` given, only a probe that got an answer; without
	 * it, whatever it answered, a failure included), or what the backend
	 * kept for it was read (`readKept`) — after the `onRowReady` its
	 * count fired, if any. A Continue card waits for its check — this,
	 * or a count its click read, or a link — before it asks where it
	 * goes ($lib/history/checked-rows.svelte). Not fired for a row that
	 * was not checked: unmatched, turned away by `shouldProbe`, or left
	 * queued when the load's signal aborted.
	 */
	onRowChecked?: (entryId: string, match: KitsuAnimeRef) => void;
	/** Fired when a row's card begins to wait for its check: its match
	 *  is known and its probe queued, before the probe is sent, which
	 *  may be a while behind the probes ahead of it. */
	onRowWaiting?: (entryId: string) => void;
	/** Fired once every row's match has landed, matched or not, with
	 *  the matches by row id: before the rows' checks have all landed.
	 *  Not fired for an empty history, nor once the load's signal has
	 *  aborted. A handler that throws is logged, and the load goes on. */
	onMatchesSettled?: (matches: Readonly<Record<string, KitsuAnimeRef | null>>) => void;
	/** Fired when a row's check is sent: from then on it is out. */
	onRowSent?: (entryId: string) => void;
	/** The source count the backend kept for a row's show, in the audio
	 *  the row is probed in, read as its match lands, beside its probe
	 *  ($lib/history/kept-counts). A row with a count kept, or a miss
	 *  kept, read before its probe answers is checked from it
	 *  (`onRowReady` with the count, then `onRowChecked`): its probe is
	 *  taken out of the queue, or ended if it was sent. With nothing
	 *  kept, or a read that fails, its probe answers for it. */
	readKept?: (match: KitsuAnimeRef, mode: 'sub' | 'dub') => Promise<KeptCount>;
	/** With the switch on, what was kept for a row is handed to the page
	 *  rather than checking the row at once: `land` checks the row from
	 *  it, while its check is still wanted, and says whether it did
	 *  ($lib/history/row-checks `keptLands`). The row waits for the site
	 *  meanwhile (`onRowQueued`), as one with nothing kept does. */
	holdKept?: (entryId: string, land: () => boolean) => void;
	/** Fired once a row waits for the site: its probe is queued, and,
	 *  with `readKept`, the read found nothing kept before the probe
	 *  answered. */
	onRowQueued?: (entryId: string) => void;
	/** Fired for a row whose probe got no answer from the site: the
	 *  request failed (`failed`), or its answer settled nothing. In place
	 *  of `onRowChecked`, unless what was kept for the row, read after,
	 *  checked it first. Omitted, such a row is said to be checked, as any
	 *  other. Not fired once the load's signal has aborted. */
	onRowUnanswered?: (entryId: string, failed: boolean) => void;
	/** Fired as a row's probe comes back unanswered while what was kept
	 *  for it is still being read: its `onRowUnanswered` waits for the
	 *  read, and the page hears the probe is no longer out. */
	onRowBack?: (entryId: string) => void;
	/** Fired for a row whose probe threw before its check was said to
	 *  land, and for one whose `onRowWaiting` threw: its card waits for
	 *  that check no longer. With the row's kept read out, fired once it
	 *  has answered, after what was kept checked the row, if anything
	 *  was (and `onRowBack` fired at once for a probe that threw). Not
	 *  fired for a probe that threw once the
	 *  load's signal aborted, nor for a row `shouldProbe` turns away by
	 *  then. */
	onRowFailed?: (entryId: string) => void;
	/**
	 * Max concurrent live probes. The provider is rate-limited, and the
	 * backend's `warm` path spaces equivalent probes by 500ms while
	 * `filterAvailableProgressive` caps inline probes at 4. Default 4
	 * here matches both. Bumping it speeds up reveal for users with
	 * many cards at the cost of higher the provider load.
	 */
	probeConcurrency?: number;
	/** The run the load belongs to; the page's path when absent. */
	signal?: AbortSignal;
	/** Asked as a row's probe leaves the queue: whether it is still
	 *  worth asking about. A row matched again while it waited (a card
	 *  linked from Home) is another show, and the probe would ask about
	 *  the one it was. Omitted, every row is probed. */
	shouldProbe?: (entryId: string) => boolean;
}

/**
 * Loads the home page's Continue Watching state with render-then-
 * refine semantics: the video site never holds a card's drawing or
 * its click. A card needs only its Kitsu match to draw and be clickable, so
 * each row releases the moment resolveMatch lands; the provider
 * probe runs behind it, refines the playable cap, and says when it
 * has landed (`onRowChecked`): the card names its episode once
 * that, or another check of its row, lands
 * ($lib/history/checked-rows.svelte). Click
 * safety doesn't depend on the probe — pressing play runs its own
 * live resolution with real error feedback, which is the only
 * answer that's current at the moment it matters.
 *
 * Pipeline per row:
 *   1. resolveMatch — kitsuSearch + pickKitsuMatch (cache-first at
 *      30d TTL; usually instant on warm runs). Asked in strip order,
 *      six rows at once ($lib/history/match-turns): the next row
 *      is asked as an earlier one's match lands or fails.
 *   2. Null match → onRowReady(null, null); the page renders the
 *      /search fallback link. Otherwise → onRowReady(match, null)
 *      IMMEDIATELY: the card renders now, cap falls back to
 *      match.episode_count.
 *   3. Enqueue a checkAvailability probe, in strip order: a row
 *      higher in `history` goes ahead of the rows queued below it.
 *      The card begins to wait for its check now (onRowWaiting).
 *      With `readKept`, the count the backend kept for the row's show
 *      is read beside it: a count or a miss kept, read before the
 *      probe answers or after it came back with no answer, checks the
 *      row from it (onRowReady with the count, onRowChecked) and takes
 *      the probe out of the queue, or ends it. With `holdKept` (the
 *      switch on) it is held instead, for the page to land once the
 *      row's wait is given up. Once the row waits for the site,
 *      onRowQueued. Each
 *      probe awaits `getMode` (shared promise, read once for the
 *      whole load) as it is taken.
 *   4. Probes drain through a bounded worker pool (default 4
 *      concurrent). A probe that lands WITH a count fires a second
 *      onRowReady(match, count) so the cap tightens; a countless or
 *      failed probe fires no second onRowReady — the card keeps its
 *      fallback cap. Either way onRowChecked(match) then says the
 *      row's check has landed, or, for a probe the site gave no
 *      answer to, onRowUnanswered when the page passes it.
 *
 * The returned `{matches, playableCounts}` is the cumulative view,
 * useful for callers that don't want to track callbacks (tests, the
 * page's defensive "in case onRowReady fires after teardown" guard).
 * The promise still resolves only after every probe settles.
 *
 * Failure modes:
 *   - resolveMatch rejects → entry gets `null` match; onRowReady
 *     fires with (null, null).
 *   - getMode rejects → defaults to `sub`, same fallback the page
 *     uses today.
 *   - one of the page's callbacks throws while a row is probed → the
 *     throw is logged, the row is given up (onRowFailed: with its
 *     kept read out, once that has answered and what was kept checked
 *     the row), and the other rows go on.
 *   - probe rejects or returns null/null-count → no second
 *     onRowReady; onRowUnanswered when the page gives it (a probe
 *     that got no answer), else onRowChecked; per-card cap keeps the
 *     match.episode_count fallback
 *     through the page's `resumeCap(playableCount,
 *     match.episode_count, airing)`, which still stops an airing show
 *     at its aired count.
 */
export async function loadContinueWatchingState(
	history: HistoryEntry[],
	deps: ContinueWatchingLoaderDeps
): Promise<ContinueWatchingState> {
	const concurrency = deps.probeConcurrency ?? 4;
	const matches: Record<string, KitsuAnimeRef | null> = {};
	const playableCounts: Record<string, number> = {};
	// Reports every probed row; the collector keeps the ones a retry
	// should ask about again.
	const unconfirmed = createApproximateCollector();
	const modePromise = deps.getMode().catch(() => 'sub' as const);
	// Taken once, when the load starts: leaving the page aborts the
	// probes in flight, and the rows still queued are not probed.
	const signal = deps.signal ?? probeScope.signal();

	// Kept in strip order (`at`, the row's place in `history`), so the
	// strip's first cards, the ones on screen, are checked first,
	// whatever order their matches landed in.
	const queue: RowJob[] = [];
	// Done once every row is matched, and no probe or kept read is out.
	const drain = createDrain(history.length, () => queue.length);

	// `approximate` is REQUIRED, not defaulted. A defaulted flag makes a
	// dropped argument mean "exact", which is the unsafe direction and
	// is exactly how an earlier version of this silently regressed.
	const finalizeRow = (
		entryId: string,
		match: KitsuAnimeRef | null,
		count: number | null,
		approximate: boolean
	) => {
		matches[entryId] = match;
		if (typeof count === 'number') playableCounts[entryId] = count;
		deps.onRowReady?.(entryId, match, count, approximate);
	};

	// What a row's check reads of the load ($lib/history/row-checks).
	const load: RowCheckLoad = {
		deps,
		signal,
		mode: async (match) => rowMode(deps, match, await modePromise),
		finalize: (job, count, approximate) => {
			finalizeRow(job.entry.id, job.match, count, approximate);
			unconfirmed.record(job.entry.id, job.match, approximate);
		},
		queue,
		dequeued: () => drain.done()
	};

	const runProbe = async () => {
		while (queue.length > 0) {
			if (signal.aborted) {
				// The page is gone: the queued rows keep the fallback cap
				// their cards were released with, and the load ends.
				const left = queue.length;
				queue.length = 0;
				drain.done(left);
				break;
			}
			const job = queue.shift();
			if (!job) break;
			// A probe that throws costs the row its probe, and gives it up
			// ($lib/history/row-probe): the row is counted done all the
			// same, so the load still settles.
			await settledProbe(job.entry.id, () => probeHolding(job, checkRow, load), deps, signal);
			drain.done();
		}
	};

	const checkRow = async (job: RowJob) => {
		if (!wanted(job, load)) return;
		const mode = await load.mode(job.match);
		// Checked from what was kept meanwhile, or turned away while it
		// waited: its card keeps what it has.
		if (!wanted(job, load)) return;
		// `approximate`: whether the count came from the search hit
		// rather than the detail fetch, forwarded explicitly (see
		// finalizeRow). The page is told when the check is sent, for
		// a page that measures it. A kept answer ends it (`stop`).
		const probe = await probeRow(
			deps.fetchAvailability,
			job.match,
			mode,
			AbortSignal.any([signal, job.stop.signal]),
			job.entry.id,
			deps.onRowSent
		);
		landProbe(job, probe, load);
	};

	// A row's check: its probe, queued at once in strip order, and with
	// `readKept` what the backend kept for it, read beside the probe, so
	// a row with nothing kept waits no longer for the read. A callback
	// that throws gives the row up, as a probe's does
	// ($lib/history/row-probe `settledProbe`).
	const admit = (entry: HistoryEntry, match: KitsuAnimeRef, at: number) => {
		const job = rowJob(entry, match, at);
		drain.add();
		inStripOrder(queue, job);
		ensureWorkers();
		drain.add();
		void settledProbe(entry.id, () => checkKept(job, deps.readKept, load), deps, signal).finally(
			() => drain.done()
		);
		return job;
	};

	let workersActive = 0;
	const ensureWorkers = () => {
		while (workersActive < concurrency && queue.length > 0) {
			workersActive++;
			void runProbe().finally(() => {
				workersActive--;
				// Re-pump after decrement: a row that queued in the gap
				// between this worker's exit-while-loop and now would
				// have been skipped by its own ensureWorkers call
				// (workersActive was still at the cap). Recheck the
				// queue here so the orphan picks up a slot.
				ensureWorkers();
			});
		}
	};

	// The rows' matches take turns, in strip order: the rows join the
	// queue in the history's order. A row still waiting for its turn when
	// the load's signal aborts is not asked, and is released unmatched,
	// as a match the abort cancelled is.
	const matchInTurn = matchInTurns(deps.resolveMatch, signal);
	history.forEach((entry, at) => {
		releaseRow(matchInTurn(entry), {
			matched: (match) => {
				// Release the card now — the Kitsu match is everything
				// a card needs to render and take a click.
				// Release-time: no probe has run, so there is no
				// count and therefore nothing approximate about it.
				finalizeRow(entry.id, match, null, false);
				const job = admit(entry, match, at);
				// After the pool is pumped, so the probe is sent later
				// than this returns whatever the page does.
				rowWaiting(deps, job);
			},
			unmatched: () => finalizeRow(entry.id, null, null, false),
			done: () => {
				drain.matched();
				if (drain.allMatched() && !signal.aborted) matchesSettled(deps, matches);
				drain.check();
			}
		});
	});

	if (history.length === 0) drain.check();
	await drain.drained;
	return { matches, playableCounts, approximateRows: unconfirmed.rows };
}
