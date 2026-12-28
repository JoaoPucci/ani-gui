<!--
  Home — the front door. Editorial repertory cinema, programmed by a
  librarian. Composition:
    1. Hero: the first trending shows with art of their own, as the
       backend picks them ($lib/hero/rotation), full-bleed cover with
       parallax + scrim,
       "View" call. NO autoplay, NO carousel.
    2. Continue Watching: hidden when historyList() is empty; a note with
       the file error and a Try again when it could not be read
       ($lib/home/history-read); otherwise a horizontal strip whose cards
       lean on an oversized mono episode number.
    3. Watch Later: the signed-in trackers' Plan-to-Watch lists.
    4. Trending strip: every other trending show, in trending order.
    5. Top Rated: kitsuTopRated().
  Each row loads on its own; $lib/home/rows decides what each draws as
  they land, so a row on screen is never pushed or pulled by another.
-->
<script lang="ts">
	import { recordWatch } from '$lib/history/watch-save';
	import { watchesReplaced } from '$lib/history/watch-supersede';
	import { liveQuietWait } from '$lib/account/quiet-save';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { fade, reducible } from '$lib/motion/transitions';
	import { cardScale, cardShift, STILL } from '$lib/motion/card-motion';
	import { heroParallaxTransform } from '$lib/motion/parallax';
	import { reducedMotion } from '$lib/motion/reduced-motion.svelte';
	import { createAnimationGate, shiftedSurvivorIds } from '$lib/history/animation-gate';
	import { describeError, describePlayFailure } from '$lib/play/error-copy';
	import { wordedOrPlain } from '$lib/play/play-settle';
	import { describePlayFailureFromCache } from '$lib/play/other-audio';
	import { progressLabel } from '$lib/play/format';

	// Per-id, split-per-transition gate for the Continue Watching
	// row's out:scale + animate:flip. The two factories check
	// different buckets so a shifted-survivor that gets
	// dedupe-removed by a background callback during the gate's
	// open window can't piggyback on the flip allowlist and trigger
	// a spurious scale-out. cwOutScale only
	// animates ids the user explicitly deleted; cwFlip animates the
	// survivors that physically shift to close the gap.
	const deleteAnimationGate = createAnimationGate();
	const cwOutScale = reducible((node: Element) => {
		const id = (node as HTMLElement).dataset.entryId;
		if (!id || !deleteAnimationGate.shouldAnimateRemoval(id)) return STILL;
		return cardScale(node);
	});
	const cwFlip = reducible((node: Element, animation: { from: DOMRect; to: DOMRect }) => {
		const id = (node as HTMLElement).dataset.entryId;
		if (!id || !deleteAnimationGate.shouldAnimateShift(id)) return STILL;
		return cardShift(node, animation);
	});
	// The Watch Later row moves its cards the same way, for the ones a
	// settled tracker write added or removed — and only those.
	const watchLaterMotion = createRailMotionGate();
	const cellId = (node: Element) => (node as HTMLElement).dataset.animeId ?? '';
	const wlIn = reducible((node: Element) =>
		watchLaterMotion.arrives(cellId(node)) ? cardScale(node) : STILL
	);
	const wlOut = reducible((node: Element) =>
		watchLaterMotion.leaves(cellId(node)) ? cardScale(node) : STILL
	);
	const wlFlip = reducible((node: Element, animation: { from: DOMRect; to: DOMRect }) =>
		watchLaterMotion.shifts(cellId(node)) ? cardShift(node, animation) : STILL
	);
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { beforeNavigate, goto } from '$app/navigation';
	import { createNavigationClaims } from '$lib/navigation/claims';
	import { ClickWait } from '$lib/availability/click-wait.svelte';
	import { beginVisit } from '$lib/navigation/visit';
	import {
		airingGet,
		allmangaKitsuMapGet,
		availabilityBatch,
		checkAvailability,
		continueWarm,
		availabilitySeed,
		historyClear,
		historyCardLines,
		historyDelete,
		historyList,
		historyNumber,
		imageProxyUrl,
		kitsuAnimeDetail,
		kitsuByMalIds,
		kitsuEpisodes,
		windowLaneIsOwn,
		watchOrderHandoff,
		watchOrderRail,
		kitsuTopRated,
		kitsuTrendingAnilist,
		playStream,
		settingsGet,
		watchedAtAll,
		type Config,
		type CreateSessionResponse,
		type Handoff,
		type HistoryEntry,
		type KitsuAnimeRef,
		type RailView,
		type KitsuEpisode
	} from '$lib/api';
	import { accountStore } from '$lib/account/store.svelte';
	import { freshBearerFor } from '$lib/account/fresh-bearer';
	import { trackerCallFailed } from '$lib/account/tracker-failure';
	import { fetchCachedList, fetchAndCacheList } from '$lib/account/api';
	import { loadWatchLater } from '$lib/account/watch-later-loader';
	import { listChanges, railNeedsReread } from '$lib/account/list-changes';
	import { createRailMotionGate, railDelta } from '$lib/account/watch-later-motion';
	import { createRailLoads } from '$lib/account/watch-later-loads';
	import { primaryAccountStore } from '$lib/account/primary-store.svelte';
	import {
		isWatchLaterStale,
		readLastRefreshed,
		refreshStamp,
		markRefreshedSince,
		onWatchLaterInvalidated
	} from '$lib/account/watch-later-refresh';
	import {
		statusLabel,
		statusPhrases,
		watchLaterStatus,
		type StatusCopy
	} from '$lib/account/watch-later-status';
	import { createFreshness } from '$lib/account/watch-later-freshness';
	import { syncWatchedToTrackers } from '$lib/account/push-watched';
	import RowAction from '$lib/components/RowAction.svelte';
	import RowStyleSwitch from '$lib/rows/RowStyleSwitch.svelte';
	import { actionShape, loadRowPrefs, saveRowPrefs, type RowPrefs } from '$lib/rows/prefs';
	import { getLocale } from '$lib/paraglide/runtime';
	import type { Provider, ProviderState } from '$lib/account/types';
	import { usableAccount, watchLaterSignIns } from '$lib/account/watch-later-sign-ins';
	import { accentFor } from '$lib/design/accent';
	import { resolveHistoryEntry } from '$lib/history/resolve';
	import {
		makeFetchAvailability,
		makeKeptFetchAvailability,
		makeInteractiveCount
	} from '$lib/history/availability-from-match';
	import { probeScope } from '$lib/availability/probe-scope';
	import { resolveResumeSettings } from '$lib/history/resume-settings';
	import { audioFor } from '$lib/play/audio-choice';
	import { createCapAuthority } from '$lib/history/cap-authority';
	import { makeStartResume, type ResumePlayArgs } from '$lib/history/start-resume';
	import { loadContinueWatchingState } from '$lib/history/continue-watching-loader';
	import { createWarmWatch, seedTitleMatched, warmContinueStrip } from '$lib/history/strip-warm';
	import { retryApproximateCaps, rowWorthRetrying } from '$lib/history/approximate-retry';
	import { makeContinueRowReadyHandler } from '$lib/history/row-ready';
	import { createContinueAiring } from '$lib/history/continue-airing.svelte';
	import { rowsOfShow } from '$lib/history/show-rows';
	import { kitsuEntryGone, resolveKitsuMatchWithTrust } from '$lib/history/match';
	import { createRowTrust } from '$lib/history/row-trust';
	import { guessedId, recordableId, withGuess, withRow } from '$lib/play/play-origin';
	import { openCardLink as runOpenCardLink } from '$lib/history/open-card-link';
	import { pressPill as pressPillFlow } from '$lib/history/pill-press';
	import { resumeFailed, type ResumedCard, type ResumeFailure } from '$lib/history/resume-failure';
	import { settleOnThrow } from '$lib/settle-on-throw';
	import { loadRail, refreshRail } from '$lib/account/watch-later-rail';
	import { sortByWatchedAt } from '$lib/history/sort';
	import { dedupeHistoryByKitsuId } from '$lib/history/dedupe';
	import { CardLines } from '$lib/history/card-lines.svelte';
	import { cardOf } from '$lib/history/focus-return';
	import { SvelteSet } from 'svelte/reactivity';
	import { executeKitsuGroupDelete } from '$lib/history/delete-controller';
	import { createConfirmRun } from '$lib/history/confirm-run';
	import { toastStore } from '$lib/toasts/store.svelte';
	import { nextHeroIndex, startHeroRotation } from '$lib/hero-rotation';
	import {
		failedHeroImages,
		naturalRatio,
		pickHeroImage,
		recordHeroImageFailure,
		type HeroOrigin
	} from '$lib/hero/framing';
	import '$lib/hero/framing.css';
	import { imageEventAction } from '$lib/images/image-events';
	import { browserStorage, loadHeroPrefs, saveHeroPrefs, type HeroPrefs } from '$lib/hero/prefs';
	import { NO_SPLIT, pickTrending, type TrendingSplit } from '$lib/hero/rotation';
	import { HISTORY_WAIT_MS, homeRows, keepShown, type HomeRows } from '$lib/home/rows';
	import {
		createHistoryRead,
		createLandingGrace,
		focusOnceDrawn,
		retrySaid
	} from '$lib/home/history-read';
	import { loadDiscoveryRows, LOADING, type RowLoad } from '$lib/rows/discovery';
	import { heroState } from '$lib/hero/state';
	import HeroFramingSwitch from '$lib/hero/HeroFramingSwitch.svelte';
	import { getOrFire, makeKey } from '$lib/play/play-cache';
	import { buildPlayArgs } from '$lib/play/play-args';
	import { storedChoice } from '$lib/versions/version-choice';
	import { askedCopy } from '$lib/versions/served-copy';
	import { storedCaption } from '$lib/play/caption-choice';
	import { buildPlayQuery } from '$lib/play/play-url';
	import { playerOpened } from '$lib/play/player-shown';
	import { filterAvailable } from '$lib/availability/filter';
	import { pickAvailabilityMode } from '$lib/availability/mode';
	import Strip from '$lib/components/Strip.svelte';
	import HandoffCard from '$lib/watch-order/HandoffCard.svelte';
	import { createHandoffReads, handoffWalksAtOnce } from '$lib/watch-order/handoff-reads';
	import { railRequest } from '$lib/watch-order/rail-request';
	import { latestRead } from '$lib/watch-order/latest-read';
	import { localDay } from '$lib/watch-order/entry';
	import SkeletonRow from '$lib/components/SkeletonRow.svelte';
	import PosterCard from '$lib/components/PosterCard.svelte';
	import LoadingOverlay from '$lib/components/LoadingOverlay.svelte';
	import ErrorOverlay from '$lib/components/ErrorOverlay.svelte';
	import LinkShowDialog from '$lib/components/LinkShowDialog.svelte';
	import GuessMark from '$lib/components/GuessMark.svelte';
	import { InPlaceLinkSession } from '$lib/history/in-place-link.svelte';
	import { appLinkDeps, onHistoryLinked } from '$lib/history/link-deps';
	import { createCardRelink } from '$lib/history/card-relink';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import { isSingleVideo, singleOf } from '$lib/detail/play-label';
	import { continueAsks, drawnMatch } from '$lib/history/continue-ask';
	import { CheckedRows } from '$lib/history/checked-rows.svelte';
	import { gateAsks, type CardGate } from '$lib/history/card-gate';
	import {
		askedCounts,
		askedMatches,
		continueGates,
		type GateReads
	} from '$lib/history/continue-gates';
	import { SiteWait } from '$lib/history/site-wait.svelte';
	import { createKeptLands } from '$lib/history/kept-lands';
	import { createRowReads } from '$lib/history/row-reads';
	import { createKeptCounts } from '$lib/history/kept-counts';
	import { pillRead } from '$lib/history/pill-read';
	import { makeLinkedCheck } from '$lib/history/linked-check';
	import { dubNoneCopy } from '$lib/play/no-dub';
	import { flagOn } from '$lib/flags';
	import {
		cardHeld,
		cardUnitLast,
		checkHeldAgain,
		continueCap,
		withOffer,
		type ShowOffers
	} from '$lib/history/continue-held';
	import { StepsBook } from '$lib/availability/steps-book.svelte';
	import { askSteps } from '$lib/availability/steps-ask';
	import { playerStepsAsk, warmPlayerSteps } from '$lib/play/player-steps';
	import { openedInside } from '$lib/play/opened-inside';
	import {
		clearRowPositions,
		clearShowPositions,
		snapshotPositions,
		markStarted,
		movePosition,
		leftPartWay
	} from '$lib/play/watch-position';
	import { followPlayed } from '$lib/play/played-episode';
	import { refreshedRows } from '$lib/history/row-number';
	import { latestReads } from '$lib/history/latest-call';
	import {
		EPISODE_WAIT_CAP_MS,
		EPISODE_WAIT_CEILING_MS,
		cardText,
		offeredEpisode,
		visibleImage
	} from '$lib/history/card-look';
	import { heldCardAria } from '$lib/history/held-card-aria';
	import {
		createLookBook,
		lookKey,
		rememberedEpisode,
		sessionLooks,
		type CardLookState
	} from '$lib/history/look-book';
	import { createCapTimers } from '$lib/history/cap-timers';
	import { revealWhenDecoded } from '$lib/history/reveal-image';
	import { m } from '$lib/paraglide/messages';

	// Hero cycles through the first N trending titles with art of their
	// own, as the backend picks them ($lib/hero/rotation, which also says
	// what the trending row lists). Rotation is slow (~9s) and pauses
	// while the cursor is over the hero, so it never snatches a title out
	// from under a user mid-read. Honors prefers-reduced-motion (cycle
	// disabled, first item shown statically). Not a carousel — there's no
	// scroll, no auto-advance faster than read-time, and every item is one
	// click away on the pager. AGENTS.md §7 anti-pattern is "auto-rotating
	// carousels" in the marketing-page sense; this is a programmed
	// marquee.

	// The two catalogue rows, Trending then Top rated, as their requests
	// stand ($lib/rows/discovery). The hero is drawn from Trending's.
	let catalogue = $state<[RowLoad<KitsuAnimeRef>, RowLoad<KitsuAnimeRef>]>([LOADING, LOADING]);
	const listOf = (row: RowLoad<KitsuAnimeRef>) => (row.kind === 'ready' ? row.items : null);
	const trending = $derived(listOf(catalogue[0]));
	const topRated = $derived(listOf(catalogue[1]));
	const trendingFailed = $derived(catalogue[0].kind === 'failed');
	let history = $state<HistoryEntry[] | null>(null);
	// Whether the history read has run past HISTORY_WAIT_MS unanswered
	// ($lib/home/rows).
	let historyWaitOver = $state(false);
	// A history read that failed, and why: the row shows its note, with
	// a Try again ($lib/home/history-read).
	let historyFailed = $state(false);
	let historyError = $state<unknown>(null);
	let readingHistory = $state(false);
	// What the row's status line says of a Try again.
	let historyAnnounce = $state('');
	// Continue watching's own region, where a Try again that landed
	// leaves the keyboard.
	const CONTINUE_REGION = 'continue-watching-row';
	// The button a Try again was pressed on, and the grace its landing
	// gives the Clear history it turns into ($lib/home/history-read).
	let retryPressed: Element | null = null;
	const landingGrace = createLandingGrace();
	let retryHistory = $state<() => void>(() => {});
	// The watched-at stamps the strip is sorted by, kept for the
	// dedupe: the card for a show is the row watched last, as the
	// detail page resumes it.
	let historyWatchedAt = $state<Record<string, number>>({});
	// Plan §6.6: Watch Later rail. `null` = no list loaded yet for the
	// sign-ins the row reads now. `[]` = loaded with no Planning rows:
	// the row's empty state for a viewer with a sign-in, nothing for one
	// without ($lib/home/rows). Non-empty = render with the bridged
	// Kitsu refs.
	let watchLater = $state<KitsuAnimeRef[] | null>(null);
	// Which trackers' lists `watchLater` (or its failure) is the answer
	// for. When the set the row reads changes (a sign-in read after the
	// keyring notice, a connect, a disconnect), what is held answers for
	// another set and counts as not loaded yet: a row not on screen comes
	// in as its skeleton, never as the empty list read with no sign-in. A
	// row already on screen stays as it is (keepShown) until the new
	// list lands.
	let watchLaterFor = $state<string | null>(null);
	// True when the most recent rail load failed (bridge/availability),
	// as opposed to succeeding with an empty list — so a connected user
	// sees a retry affordance instead of a false "nothing planned".
	let watchLaterFailed = $state(false);
	// Whether the viewer has a sign-in the row reads the list of: one
	// signed in, or expired or in error with its account kept, whose
	// cached list is still served. A renewal that turns an expired
	// sign-in back into a connected one does not change it, so the row
	// does not come and go with it.
	const wlReads = $derived(credentialSet(buildWatchLaterDeps()));
	const wlSignedIn = $derived(wlReads !== '');
	const wlCurrent = $derived(watchLaterFor === wlReads);
	// The row shows its failed state when the last load failed and there
	// are no cards to keep showing (a populated rail keeps its cards).
	const wlFailedRow = $derived(
		wlSignedIn && watchLaterFailed && !(watchLater && watchLater.length > 0)
	);
	// Whether the saved sign-ins are known: read, or slow enough that the
	// layout has put up its keyring notice. Once known they stay known —
	// the notice coming down again does not take the rows below away.
	// Until then the store reads as signed out whoever is signed in, and
	// the rows a sign-in would put Watch later above are held.
	let accountsKnown = $state(accountStore.readsSettled || accountStore.keyringWaiting);
	$effect(() => {
		if (accountStore.readsSettled || accountStore.keyringWaiting) accountsKnown = true;
	});
	// What the last failed load rejected with, so the rail's hint can
	// say what went wrong instead of always blaming the connection.
	let watchLaterError = $state<unknown>(null);
	// Which rail load is the latest (`$lib/account/watch-later-loads`).
	// Every load (mount effect + refresh) takes a ticket and only writes
	// its result if still the latest — so a slow initial load can't
	// clobber a newer refresh, and vice versa.
	const watchLaterLoads = createRailLoads();
	// Watch Later refresh: in-flight guard for the manual button, and a
	// one-shot latch so the TTL auto-refresh fires at most once per mount
	// (the rail effect re-runs on account/mode changes).
	let refreshingWatchLater = $state(false);
	let watchLaterAutoChecked = false;
	let heroIndex = $state(0);
	let heroPaused = $state(false);
	// Per-history-entry Kitsu match, keyed by the provider id. Populated lazily
	// after history loads so Continue Watching cards can show posters.
	let historyMatches = $state<Record<string, KitsuAnimeRef | null>>({});
	// Per-history-entry Kitsu episode (by ep_no), keyed by the provider id.
	// Populated after the matching kitsuEpisodes() call resolves so cards
	// can show the actual episode thumbnail + canonical title rather than
	// generic anime-poster + anime-title.
	let historyEpisodes = $state<Record<string, KitsuEpisode | null>>({});
	// The episode each entry's details above were fetched for, so a card
	// whose offered episode has moved on does not read the last one's.
	let historyEpisodeFor = $state<Record<string, number>>({});
	// Per-history-entry the provider playable episode count, keyed by entry.id.
	// Read from the shared availability cache via a single batch lookup
	// after all matches resolve. Lets the Continue card ask at the same
	// cap the detail page uses (`playableEpisodeCount` →
	// the provider's truthful count, not Kitsu's sometimes-stale announced
	// total). Falls back to match?.episode_count when absent.
	let historyPlayableCounts = $state<Record<string, number>>({});
	// What each show's check said past its count, with the video sources
	// on: where a card goes reaches through it, and a card whose episode
	// is held back says it cannot be played right now
	// ($lib/history/continue-held). Empty with the switch off.
	let showOffers = $state<ShowOffers>({});
	const keepOffer = <A extends Parameters<typeof withOffer>[2]>(kitsuId: string, answer: A) => {
		showOffers = withOffer(showOffers, kitsuId, answer);
		return answer;
	};
	// The card checking again, by row id.
	let heldBusy = $state<string | null>(null);

	// Entry ids whose stored cap came from the search hit rather than
	// the detail fetch. Such a count can run high, so the resume click
	// revalidates it instead of treating it as confirmed — provenance
	// decides, not the episode's position.
	let historyApproximateCaps = $state<Record<string, boolean>>({});

	// Which look each Continue card is in — skeleton until its final
	// artwork is known, then that artwork for good. The decision is
	// $lib/history/card-look, kept per card by look-book; the page holds
	// the two inputs only it can observe: a card's episode wait running
	// out, and an image failing.
	// A card whose pin is dropped stops being drawn: its show's floor
	// then stands where its pages prove. Told after the render that
	// dropped it, which may not write the page's state.
	const lookBook = createLookBook(imageProxyUrl, sessionLooks, (_id, matchId) => {
		if (matchId !== null) queueMicrotask(() => continueAiring.released(matchId));
	});
	let capReached = $state<Record<string, true>>({});
	// The cards held for their count ($lib/history/held-reads): the
	// episode wait's cap draws none of them, since what each would draw
	// is not known yet.
	const countHeld = new SvelteSet<string>();
	// The cards whose page named no row for want of a count
	// ($lib/history/row-pick `noRowForWantOfCount`).
	const noRowRows = new SvelteSet<string>();
	let failedImages = $state<Record<string, true>>({});
	// The strip warms Home has sent, so a card whose show's warm is
	// still out waits for it rather than the plain cap.
	const warmWatch = createWarmWatch();
	const capTimers = createCapTimers({
		capMs: EPISODE_WAIT_CAP_MS,
		ceilingMs: EPISODE_WAIT_CEILING_MS,
		pendingWarm: (show) => warmWatch.pendingFor(show),
		schedule: (fn, ms) => setTimeout(fn, ms),
		cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
		onElapsed: (key) => {
			capReached = { ...capReached, [key]: true };
		}
	});
	onDestroy(() => capTimers.dispose());
	const markImageFailed = (src: string) => {
		failedImages = { ...failedImages, [src]: true };
	};

	// One stable Map instance — refilled on each history load — so the
	// component-scope rowReady handler (shared by the loader AND the
	// resume click's cap refinement) always reads the live entries.
	// Plumbing for the rowReady handler, never rendered from —
	// reactivity would be waste, hence the plain Map.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const historyById = new Map<string, HistoryEntry>();
	// A cap learned by a click pins the row; the loader's late
	// background probe then carries that value instead of its own
	// (which may be an approximate breaker fallback).
	const capAuthority = createCapAuthority();
	// The audio a card's show plays in, named in its steps ask so a file
	// that holds several episodes is stepped past; unknown until the
	// settings are in.
	const modeOf = (kitsuId: string) =>
		config ? audioFor(kitsuId, pickAvailabilityMode(config)) : null;
	// With the video sources on, the copy a card's show was last served
	// in, in its audio, while the choice at that play stands; else the
	// one its play names: a copy
	// other than the numbered one is stepped as without the files the
	// sources keep ($lib/versions/served-copy).
	const versionOf = (kitsuId: string, mode: string | null) =>
		askedCopy(kitsuId, mode, storedChoice(kitsuId));
	// Home's reads, cancelled when it is left: each holds an API
	// connection until it answers, and what a cancelled one answers
	// reaches nothing ($lib/navigation/visit). A Continue card's refill
	// landing after is not fetched either ($lib/refill/refill).
	const pageReads = beginVisit();
	onDestroy(pageReads.end);
	// What is known of each show's airing, with the floor its cards'
	// pages proved: an airing show's card stops at the aired count, as
	// its show page's Continue does, and waits briefly for a first answer
	// ($lib/history/continue-airing.svelte). Read once for all a show's
	// cards; what it changes moves them to the episode they offer now.
	const continueAiring = createContinueAiring({
		read: (id, opts) => airingGet(id, opts),
		signal: pageReads.signal,
		onChange: (kitsuId) => {
			for (const [id, m] of rowsOfShow(historyMatches, kitsuId, history ?? []))
				rowReady.retarget(id, m, historyPlayableCounts[id] ?? null);
		},
		// A card drawn of the show keeps its floor when the count changes
		// ($lib/history/look-book `kept`).
		drawn: (kitsuId) =>
			rowsOfShow(historyMatches, kitsuId, history ?? []).some(
				([id]) => lookBook.kept(id, kitsuId) !== null
			),
		// A card remembered from an earlier visit is drawn at once on what
		// it offered then: its show's floor starts as far as that.
		rememberedEpisode: (kitsuId) => rememberedEpisode(sessionLooks, history ?? [], kitsuId)
	});
	// With the switch on, what the backend kept for a row, held until its
	// wait is given up: the row is then checked from it rather than drawn
	// without a number ($lib/history/kept-lands).
	const keptLands = createKeptLands((row) => checkedRows.giveUp(row));
	const giveUpRow = keptLands.giveUp;
	// The rows whose check has landed: a card asks where it goes, and
	// names an episode, only from then on, with the count its check
	// found ($lib/history/checked-rows.svelte). Past its bound, a row is
	// checked from what was kept, held.
	const checkedRows = new CheckedRows(undefined, keptLands.land);
	// Until when the cards wait on the video site: once a check failed,
	// or one has been out a few seconds, every card still waiting is
	// given up, its row's check no longer waited for, and so is every
	// row queued after, for the launch ($lib/history/site-wait.svelte).
	const siteWait = new SiteWait({ giveUp: giveUpRow });
	onDestroy(() => siteWait.end());
	// The switch, read once: it does not change in a launch ($lib/flags).
	const sourcesOn = flagOn('video_sources');
	// The rows linked to another show on this page: until the linked
	// show's check lands, such a card draws that show's artwork and name.
	const linkedRows = new SvelteSet<string>();
	// The show each row was last linked to on this page, never rendered
	// from: a check of a show it was linked to before lands for nothing.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const lastLinked = new Map<string, KitsuAnimeRef | null>();
	// Left, its cards' bounds give nothing up.
	onDestroy(() => checkedRows.end());
	/** `id`'s check landed: its card asks where it goes, at the count it
	 *  holds now. */
	function rowChecked(id: string, m: KitsuAnimeRef) {
		checkedRows.mark(id);
		rowReady.retarget(id, m, historyPlayableCounts[id] ?? null);
	}
	const rowReady = makeContinueRowReadyHandler({
		historyById,
		// A card removed, or the history cleared, stays in the map above.
		present: (id) => (history ?? []).some((h) => h.id === id),
		fetchKitsuEpisodes: kitsuEpisodes,
		signal: pageReads.signal,
		setMatch: (id, m) => {
			historyMatches = { ...historyMatches, [id]: m };
			if (m) continueAiring.want(m);
		},
		airingFor: (kitsuId) => continueAiring.airing(kitsuId),
		held: (m) => continueAiring.held(m),
		// A card reads its episode once it asks where it goes
		// ($lib/history/card-gate).
		checked: (id) => cardAsksNow(id),
		notePage: (kitsuId, eps, page) => continueAiring.notePage(kitsuId, eps, page),
		noteCount: (kitsuId, count) => continueAiring.noteCount(kitsuId, count),
		// A card whose page may be numbered on, read with no count, waits
		// for its count as long as a card that waits for its check
		// ($lib/history/held-reads), and draws nothing meanwhile.
		countWait: (id) => checkedRows.when(id),
		// A card whose page named no row for want of a count: one
		// remembered from an earlier visit keeps that visit's line
		// ($lib/history/look-pin `pinnedText`).
		noRowForWantOfCount: (id, noRow) => (noRow ? noRowRows.add(id) : noRowRows.delete(id)),
		holding: (id, held) => (held ? countHeld.add(id) : countHeld.delete(id)),
		setPlayableCount: (id, c) => {
			historyPlayableCounts = { ...historyPlayableCounts, [id]: c };
		},
		setEpisode: (id, ep, forEpisode) => {
			historyEpisodes = { ...historyEpisodes, [id]: ep };
			historyEpisodeFor = { ...historyEpisodeFor, [id]: forEpisode };
		},
		forgetEpisode: (id) => {
			noRowRows.delete(id);
			const { [id]: _episode, ...episodes } = historyEpisodes;
			const { [id]: _for, ...fors } = historyEpisodeFor;
			void _episode;
			void _for;
			historyEpisodes = episodes;
			historyEpisodeFor = fors;
		},
		// A held-back still landing: onto the card's own episode, in
		// place, so the card keeps everything but its image.
		fillThumbnail: (id, episodeId, thumbnail) => {
			const ep = historyEpisodes[id];
			if (ep && ep.id === episodeId && !ep.thumbnail?.original) ep.thumbnail = { ...thumbnail };
		},
		leftPartWay,
		modeOf,
		versionOf,
		stepsCap: (kitsuId, cap) => continueCap(showOffers, kitsuId, cap),
		steps: (asks) => askSteps(asks, { signal: pageReads.signal })
	});

	// A card's row, read again for each answer that can put it right —
	// its match, its probe, a retried probe. Those reads can answer out
	// of order: the latest asked counts.
	const rowNumberNow = latestReads((id: string) => historyNumber(id, { signal: pageReads.signal }));
	// The rows being read again, and their cards asked again once a
	// row's last read is in ($lib/history/row-reads).
	const rowReads = createRowReads((id, again) => {
		const m = historyMatches[id];
		if (again && m) rowReady.retarget(id, m, historyPlayableCounts[id] ?? null);
	});
	/** Home holds no promise of the read: a step that throws is logged,
	 *  and the card keeps what it has ($lib/settle-on-throw). */
	function readRowAgain(id: string) {
		return rowReads.read(
			id,
			() => cardAsksNow(id),
			async () => {
				let moved = false;
				await settleOnThrow('home: a row could not be read again', async () => {
					moved = await readRowOnce(id);
				});
				return moved;
			}
		);
	}
	/** Whether the read moved the row: its number, or its position. */
	async function readRowOnce(id: string): Promise<boolean> {
		const kitsuId = historyMatches[id]?.id;
		let positionMoved = false;
		const next = await refreshedRows(
			id,
			() => history,
			rowNumberNow,
			kitsuId
				? (from, to) => {
						const moved = movePosition(kitsuId, from, to);
						if (moved) positionsMoved += 1;
						positionMoved ||= moved;
						return moved;
					}
				: undefined
		);
		if (!next) return positionMoved;
		history = next;
		for (const h of next) historyById.set(h.id, h);
		// The card's episode metadata follows the number it offers now.
		const m = historyMatches[id];
		if (m) rowReady(id, m, historyPlayableCounts[id] ?? null);
		return true;
	}
	/**
	 * Publishes a cap the background side learned — the loader's first
	 * pass and `retryApproximateCaps`' later re-probe both land here.
	 * The count and its provenance resolve as ONE value through the
	 * cap authority: a pinned number with a fresh flag beside it is a
	 * cap that contradicts itself, and the next click acts on
	 * whichever half is wrong.
	 */
	const publishLoaderCap = (
		id: string,
		match: KitsuAnimeRef | null,
		count: number | null,
		approximate: boolean
	) => {
		const cap = capAuthority.resolveLoaderCap(id, { count, approximate });
		historyApproximateCaps = { ...historyApproximateCaps, [id]: cap.approximate };
		rowReady(id, match, cap.count);
	};

	// Flipped when the route tears down, so a retry loop that outlives
	// its page stops probing the provider for a strip nobody is looking at.
	let continueRetryCancelled = false;

	// Continue Watching rows after first-occurrence-wins dedupe by
	// resolved Kitsu id. Defensive: when no two rows share a Kitsu id
	// (the common case) this is reference-equal row-by-row to
	// `history`. See $lib/history/dedupe for the policy and the
	// catalog-drift scenario that motivates it (#116).
	const dedupedHistory = $derived(
		history ? dedupeHistoryByKitsuId(history, historyMatches, historyWatchedAt) : []
	);

	// Delete confirmation: holds the entry pending user confirm. Null
	// means no modal open. The modal pops over the rail; cancelling
	// nulls this back out (not while a remove is out), and confirming
	// fires historyDelete, taking the rows off the strip once the
	// deletes land, with no reload of the history.
	let deleteCandidate = $state<{ entry: HistoryEntry; displayTitle: string } | null>(null);
	let deleteBusy = $state(false);
	// Clear-all confirmation modal open state.
	let clearConfirmOpen = $state(false);
	let clearBusy = $state(false);

	// Each dialog's run ($lib/history/confirm-run): it runs once however
	// often confirm is pressed, the dialog is held open while it is out
	// and neither dialog opens over it, and a failure is said in an
	// error toast, the way the app reports other failed actions, with
	// the cards left as the backend holds them.
	const deleteRun = createConfirmRun({
		setBusy: (busy) => (deleteBusy = busy),
		close: () => (deleteCandidate = null)
	});
	// One modal at a time. A confirm does not open over a resume's
	// loading or failure overlay, and a resume does not start under a
	// confirm. The modal layer already keeps the page behind each of
	// them out of reach; this is the rule where the openings are decided.
	const resumeOverlayUp = () => resumeBusy !== null || resumeFailure !== null;
	const confirmUp = () => deleteCandidate !== null || clearConfirmOpen;
	function openDeleteFor(entry: HistoryEntry, displayTitle: string) {
		if (clearRun.busy || resumeOverlayUp()) return;
		deleteRun.open(() => (deleteCandidate = { entry, displayTitle }));
	}
	function cancelDelete() {
		deleteRun.cancel();
	}
	function confirmDelete() {
		const candidate = deleteCandidate;
		if (!candidate) return;
		return deleteRun.confirm(
			() => removeCard(candidate.entry),
			() =>
				toastStore.push({
					kind: 'error',
					message: m.home_delete_failed({ title: candidate.displayTitle })
				})
		);
	}
	async function removeCard(entry: HistoryEntry) {
		// Decision + transition logic lives in the helper per
		// AGENTS.md §2: group expansion +
		// serialized backend deletes + filtered-history compute,
		// all unit-covered in delete-controller.test.ts. The
		// dialog's run is $lib/history/confirm-run's.
		// Snapshot the visible order BEFORE the IPC so we can
		// hand the gate the exact set of ids this delete
		// touches: the removed rows themselves + every survivor
		// whose position shifts left to fill the gap. A
		// concurrent dedupe firing during the gate's window has
		// different ids and short-circuits.
		const snapshot = dedupedHistory.map((e) => e.id);
		await executeKitsuGroupDelete(entry.id, {
			history: history ?? [],
			currentHistory: () => history ?? [],
			// Open the gate IMMEDIATELY before the strip changes
			// so the 350ms auto-close window starts when Svelte's
			// out-transition factory is about to fire — not when the
			// click was first received. See $lib/history/animation-gate
			// for the per-id scope + Svelte-batched-reset story.
			applyRemaining: (rows, removedIds) => {
				deleteAnimationGate.open(removedIds, shiftedSurvivorIds(snapshot, removedIds));
				history = rows;
				historyWrites++;
			},
			matches: historyMatches,
			historyDelete,
			snapshotPositions,
			forgetPositions: (kitsuId, since) => clearShowPositions(kitsuId, undefined, since),
			// A watch of the show still being sent would write its row back.
			letGoWatches: watchesReplaced,
			forgetRowPositions: (rows, keep, since) => clearRowPositions(rows, undefined, keep, since),
			// A remaining card's show Kitsu could not tell is asked again.
			retryForgetting: liveQuietWait,
			kitsuIdOf: allmangaKitsuMapGet,
			// Read the way the Continue resolver reads a recorded id.
			recordedGone: (id) =>
				kitsuAnimeDetail(id).then(
					() => false,
					(e) => (kitsuEntryGone(e) ? true : Promise.reject(e))
				)
		});
	}
	const clearRun = createConfirmRun({
		setBusy: (busy) => (clearBusy = busy),
		close: () => (clearConfirmOpen = false)
	});
	// Clear history from the row's header, which a Try again's landing
	// has just turned it into under the pointer: a double click's second
	// click opens nothing.
	function clearAfterGrace() {
		if (landingGrace.allows()) openClearConfirm();
	}
	function openClearConfirm() {
		if (deleteRun.busy || resumeOverlayUp()) return;
		clearRun.open(() => (clearConfirmOpen = true));
	}
	function cancelClear() {
		clearRun.cancel();
	}
	function confirmClear() {
		return clearRun.confirm(
			async () => {
				await historyClear();
				history = [];
				historyWrites++;
			},
			() => toastStore.push({ kind: 'error', message: m.home_clear_history_failed() })
		);
	}
	let scrollY = $state(0);
	// Continue Watching click handler state. The card resolves the
	// play directly (via getOrFire/playStream) and navigates to
	// /play/[id] — bypassing the detail page so the back button
	// returns to the home grid, not the detail view.
	let config = $state<Config | null>(null);
	// Shared settings load — created on mount, awaited by BOTH the
	// loader's getMode and startResume. Cards can release (and be
	// clicked) before this resolves; the click awaits it via
	// resolveResumeSettings so a DUB user never plays the sub
	// fallback just because they clicked fast.
	let settingsPromise: Promise<Config | null> = Promise.resolve(null);
	let resumeBusy = $state<string | null>(null);
	let resumeProgress = $state<string | null>(null);
	// What the overlay shows ($lib/history/resume-failure).
	let resumeFailure = $state<ResumeFailure | null>(null);
	// The card a Continue click is for, so a failure that offers the
	// subtitles plays the same card again.
	let lastResume: ResumedCard | null = null;
	/** A Continue card's click, as `startResume` plays it. */
	function resumeCard(entry: HistoryEntry, match: KitsuAnimeRef, mode?: 'sub') {
		lastResume = { entry, match };
		return startResume(
			entry,
			match,
			match.episode_count ?? null,
			match.status === 'finished',
			// The line the card stands for as the rows are now; null when
			// it could not be read.
			cardLines.clickLineSettled(entry.id),
			mode
		);
	}

	// A guessed card's way to the picker — its pill, and its failed
	// resume's button. A link reads the cards again where they stand;
	// nothing navigates ($lib/history/in-place-link.svelte.ts).
	// The cards are read again on every link that answers while this
	// Home is on screen, made from here or anywhere else — a link can
	// answer after the Home it was made on was left
	// ($lib/history/link-deps.ts) — so the session itself reads nothing.
	const cardLink = new InPlaceLinkSession({
		...appLinkDeps(),
		notify: (notice) => toastStore.push(notice),
		// The card's show's own Sub or Dub, else the Settings default, as
		// its resume plays it; none known before the settings are read.
		audioInForce: (shown) => audioFor(shown, config ? pickAvailabilityMode(config) : null),
		// The video the card's episode starts, as the card names it: the
		// picker names it so too ($lib/history/link-unit).
		unitLast: (kitsuId, episode) =>
			cardUnitLast(showOffers, kitsuId, episode, versionOf(kitsuId, modeOf(kitsuId)))
	});
	const stopHearing = onHistoryLinked(() => void relink.reread().catch(() => {}));
	// A link answered after the user left Home does nothing here.
	onDestroy(() => {
		stopHearing();
		cardLink.leave();
	});
	// Its lifecycle is $lib/history/open-card-link.ts.
	function openCardLink(
		row: string | null,
		matchId: string,
		episode: () => number | null | Promise<number | null>,
		/** A history row of the card the picker is for: the card's own,
		 *  or the line its failed resume played. */
		card: string,
		// The press's claim, taken before anything it waits for.
		stillHere = navigationClaims.claim()
	) {
		return runOpenCardLink(row, matchId, episode, {
			stillHere,
			// A resume's loading overlay is a modal too: a pill whose
			// lines answer once one started opens nothing over it.
			busy: () => deleteRun.busy || clearRun.busy || resumeBusy !== null,
			present: () => (history ?? []).some((h) => h.id === card),
			dismissFailure: () => {
				resumeFailure = null;
			},
			stillGuessed: (r, id) => relink.stillGuessed(r, id),
			checkFailed: () => toastStore.push({ kind: 'error', message: m.home_link_check_failed() }),
			start: (ep) => void cardLink.start(ep)
		});
	}
	// The pill whose press waits for the card's lines and where its
	// Continue goes, shown busy meanwhile.
	const pillWait = new ClickWait<string>();
	/** A guessed card's pill pressed: once the card's lines and where its
	 *  Continue goes are read, the picker opens naming that episode, or
	 *  none when it could not be asked, as the show page's Change does
	 *  ($lib/availability/steps-click). The line is the one the pill was
	 *  drawn for (`drawn`): an answer that names another acts on none. */
	function pressPill(entryId: string, matchId: string, drawn: string) {
		// The order is $lib/history/pill-press. A card removed while its
		// pill waited opens nothing ($lib/history/open-card-link.ts).
		pressPillFlow(entryId, matchId, drawn, {
			claim: () => navigationClaims.claim(),
			lineOf: (entry, line) => cardLines.clickLineOf(entry, line),
			open: openCardLink,
			resumeNow: (entry) => cardSteps.now(entry)?.resume.episode,
			resumeWhen: async (entry) => (await cardSteps.when(entry))?.resume.episode,
			// The card's question is asked once its show's check lands
			// ($lib/history/pill-read).
			read: (entry) =>
				pillRead(entry, {
					linesSettled: () => cardLines.settled(),
					rows: checkedRows,
					tick,
					steps: (row) => cardSteps.when(row)
				}),
			waiting: (entry) => pillWait.begin(entry)
		});
	}

	// Rows found no longer guessed since the cards were read: their pill
	// goes rather than open nothing ($lib/history/card-relink.ts).
	const settledRows = new SvelteSet<string>();
	// Removes and clears landed: a card read out before one answers again.
	let historyWrites = 0;
	/** Check the row `id`, just linked to `match`, as Home's load checks
	 *  a row ($lib/history/linked-check). */
	function linkedCheck(id: string, match: KitsuAnimeRef | null) {
		return makeLinkedCheck({
			fetch: makeKeptFetchAvailability(checkAvailability, keepOffer),
			mode: (kitsuId) => settingsPromise.then((c) => audioFor(kitsuId, pickAvailabilityMode(c))),
			signal: pageReads.signal,
			forget: (row) => {
				checkedRows.forget(row);
				siteWait.forget(row);
				linkedRows.add(row);
			},
			publish: (row, m, count, approximate) => publishLoaderCap(row, m, count, approximate),
			waiting: (row) => {
				checkedRows.start(row);
				siteWait.queued(row);
			},
			checked: (row, m) => {
				siteWait.landed(row);
				if (m) rowChecked(row, m);
				else checkedRows.mark(row);
			},
			current: (row, m) => lastLinked.get(row) === m,
			failed: (row) => {
				siteWait.landed(row);
				checkedRows.giveUp(row);
			}
		})(id, match);
	}
	const relink = createCardRelink({
		// A check another card's overtook answers for nothing; one that
		// could not be read answers that ($lib/history/card-relink.ts).
		offerStands: async (row, matchId) =>
			(await cardLink.arrive(row, matchId)) ? (cardLink.stands ?? 'unread') : null,
		settled: settledRows,
		current: () => history ?? [],
		// Cancelled with Home's other reads when it is left.
		list: () => historyList({ signal: pageReads.signal }),
		order: (rows) => sortByWatchedAt(rows, historyWatchedAt),
		setHistory: (rows) => {
			history = rows;
			for (const h of rows) historyById.set(h.id, h);
		},
		// rowTrust is declared further down: read it at the call.
		resolveMatch: (h) => rowTrust.resolveMatch(h),
		forget: (id) => {
			capAuthority.forget(id);
			const { [id]: _former, ...counts } = historyPlayableCounts;
			void _former;
			historyPlayableCounts = counts;
		},
		// A row of the same show whose episode moved: its card asks where
		// it goes, and reads its episode, again.
		moved: (h) => {
			const m = historyMatches[h.id];
			if (m) rowReady(h.id, m, historyPlayableCounts[h.id] ?? null);
		},
		// The row linked to another show is checked for it
		// ($lib/history/linked-check).
		publish: (id, match) => {
			lastLinked.set(id, match);
			void linkedCheck(id, match);
		},
		writes: () => historyWrites
	});
	/** The card that stands for the history row `row`. */
	function cardButton(row: string): HTMLElement | null {
		return cardOf(document, row);
	}

	// The backend's pick over the trending list ($lib/hero/rotation), set
	// by the trending row's request before the row lands, so a row that
	// has landed always has its pick.
	let trendingSplit = $state<TrendingSplit<KitsuAnimeRef>>(NO_SPLIT);
	const heroRotation = $derived<KitsuAnimeRef[]>(trendingSplit.hero);
	const heroView = $derived(
		heroState({
			rotation: trending === null ? null : heroRotation,
			failed: trendingFailed,
			index: heroIndex
		})
	);
	const featured = $derived(heroView.kind === 'featured' ? heroView.show : null);
	// The row leaves out the rotation's shows, so the user doesn't see
	// the hero title also pinned as a card of the row below.
	const trendingTail = $derived(trendingSplit.row);
	const featuredAccent = $derived(featured ? accentFor(featured.id) : 'var(--accent-ink)');

	// What each row below the hero draws ($lib/home/rows), keeping a row
	// shown once it is (keepShown). The last draw is plumbing for that,
	// never rendered from, hence not state.
	let lastRows: HomeRows | null = null;
	const rows = $derived.by(() => {
		lastRows = keepShown(
			lastRows,
			homeRows({
				history,
				historyWaitOver,
				historyFailed,
				watchLater: {
					accountsKnown,
					signedIn: wlSignedIn,
					cards: wlCurrent ? watchLater : null,
					failed: wlCurrent && watchLaterFailed
				},
				trending: {
					items: trending === null ? null : trendingTail,
					failed: trendingFailed
				},
				topRated: { items: topRated, failed: catalogue[1].kind === 'failed' }
			})
		);
		return lastRows;
	});

	onMount(() => {
		// Every read Home starts takes the page visit's signal; what it
		// answers after the page has gone reaches nothing
		// ($lib/navigation/visit).
		const signal = pageReads.signal;
		// Through the visit's keep: once Home is left the read settles
		// never, so the cancel is not taken for settings that could not
		// be read and nothing waiting on them starts.
		settingsPromise = pageReads.keep(settingsGet({ signal })).catch(() => null as Config | null);
		void settingsPromise.then((c) => {
			if (c) config = c;
		});
		// Both catalogue rows, loaded as the search page loads its own
		// ($lib/rows/discovery: loadDiscoveryRows), each landing in its
		// own slot; what each draws as it lands is $lib/home/rows'.
		// filterAvailable drops the cards we KNOW no audio has and
		// renders the ones we don't know about, queuing them for a
		// background warm, so the next visit filters more aggressively.
		// No setting changes what it drops, so neither row waits for the
		// settings.
		void loadDiscoveryRows<KitsuAnimeRef>({
			rows: [
				() =>
					pageReads.keep(
						kitsuTrendingAnilist({ signal })
							.then((t) => filterAvailable(t, { signal }))
							.then(async (t) => {
								// A pick that fails fails the row, as a failed fetch does.
								trendingSplit = await pickTrending(t, { signal });
								return t;
							})
					),
				() => pageReads.keep(kitsuTopRated({ signal }).then((t) => filterAvailable(t, { signal })))
			],
			onRow: (index, row) => {
				catalogue[index] = row;
			}
		});
		// Settings drive the audio mode for the Continue Watching click
		// handler. Default sub when settings haven't loaded
		// yet — same fallback the click handler uses on /anime/[id].
		// The shared promise lets the Continue Watching loader await
		// the configured mode before firing its batch availability
		// read, so a user with mode='dub' doesn't see the batch query
		// the sub playable counts (mismatching what startResume reads
		// at click time).
		// The Continue Watching load and its retries are one run of
		// probes, ended when the page unmounts: the strip's probes stop
		// with it.
		const continueProbes = probeScope.begin();
		const historyWait = setTimeout(() => (historyWaitOver = true), HISTORY_WAIT_MS);
		// A link landing meanwhile reads the cards once this load has
		// published, never under it ($lib/history/card-relink.ts `hold`).
		// The first read, and the note's Try again after one that failed
		// ($lib/home/history-read).
		const readHistory = createHistoryRead({
			read: () =>
				pageReads.keep(
					Promise.all([
						historyList({ signal }),
						watchedAtAll({ signal }).catch(() => ({}) as Record<string, number>)
					])
				),
			fail: (e) => {
				historyError = e;
				historyFailed = true;
				history = [];
			},
			broken: () => {
				history = [];
			},
			busy: (on) => {
				readingHistory = on;
			},
			retrying: () => {
				retryPressed = document.activeElement;
				historyAnnounce = m.home_strip_continue_reading();
			},
			retried: (outcome) => {
				if (outcome === 'landed') landingGrace.landed();
				historyAnnounce = retrySaid(
					outcome,
					{ landed: m.home_strip_continue_loaded, failed: m.home_strip_continue_failed },
					(history?.length ?? 0) === 0
				);
				if (outcome === 'landed')
					void focusOnceDrawn(CONTINUE_REGION, tick, document, retryPressed);
			},
			land: ([h, watchedAt]) => {
				historyFailed = false;
				// Continue Watching ordering: stamped rows on top,
				// most recently watched first. Rows with no stamp (a
				// failed stamp write, or a row an older version wrote
				// as its play resolved) fall to the bottom in original
				// file order. The
				// watched-at endpoint never throws — its catch above
				// degrades to "treat everything as unstamped," which
				// just preserves file order for everyone.
				historyWatchedAt = watchedAt;
				history = sortByWatchedAt(h, watchedAt);
				// Per-row load, render-then-refine: each card flips to
				// its resumable state the moment ITS Kitsu match lands —
				// the provider availability probe never holds a card's
				// click; it tightens the playable cap afterward via a
				// second onRowReady, and the card names its episode once
				// its row is checked — the probe landed (onRowChecked),
				// a click read the count, or the probe sent for a link
				// landed ($lib/history/checked-rows.svelte). Matches are
				// asked in strip order, six at a time (MATCH_TURNS): a
				// slow Kitsu resolution holds one turn, not the cards
				// already drawn, and a slow (or breaker-refused) probe
				// doesn't gate a click: the click's own live resolution
				// stays the real availability check.
				//
				// resolveHistoryEntry is routed through the loader's
				// resolveMatch path: that pipeline (resolve.ts) handles
				// cour-split shows (Stone Ocean Part 2 etc.) so we hit
				// the right Kitsu episode instead of collapsing onto
				// Part 1's episode 1.
				historyById.clear();
				for (const h of history) historyById.set(h.id, h);
				// The whole strip's stills and banners, asked of the backend
				// at once, before any card's row is ready
				// ($lib/history/strip-warm).
				// The rows this load is for: `history` may be replaced before
				// their matches have all landed.
				const loadedRows = history;
				const stripWarm = warmContinueStrip(loadedRows, {
					warm: continueWarm,
					signal: pageReads.signal
				});
				warmWatch.track(stripWarm);
				// The load's answers are about the shows the rows are now: a
				// row linked before one lands has moved on, and the answer is
				// dropped ($lib/history/card-relink.ts).
				const fromLoad = relink.since();
				void loadContinueWatchingState(loadedRows, {
					resolveMatch: rowTrust.resolveMatch,
					// makeFetchAvailability keeps the args-mapping closure
					// in a testable lib so no untestable closure lives on
					// this page. checkAvailability is already cache-first
					// on the backend; per-row calls are cheap for cached
					// rows and only pay the provider roundtrip on misses.
					fetchAvailability: makeKeptFetchAvailability(checkAvailability, keepOffer),
					signal: continueProbes.signal,
					shouldProbe: fromLoad,
					getMode: () => settingsPromise.then(pickAvailabilityMode),
					// A show with its own audio is probed in it.
					modeFor: (kitsuId, fallback) => audioFor(kitsuId, fallback),
					// Per-row state mutations are routed through the
					// component-scope rowReady handler (row-ready.ts) —
					// shared with startResume so a click-time cap
					// refinement refreshes the same badge metadata.
					onRowReady: (id, m, count, approximate) => {
						if (!fromLoad(id)) return;
						publishLoaderCap(id, m, count, approximate === true);
						// Read the row again once its match is known — the
						// stamp can name its former number with no listing
						// behind this load — and again once the probe paid
						// for the listing that can put its numbering right.
						if (m) void readRowAgain(id);
					},
					// A row linked meanwhile waits on its linked show's check:
					// what lands for the former show leaves that wait as it is.
					onRowChecked: (id, m) => {
						if (!fromLoad(id)) return;
						siteWait.landed(id);
						rowChecked(id, m);
					},
					// The counts the backend kept are read beside the probes
					// ($lib/history/kept-counts). With the switch off, a row
					// whose count is kept is checked from it, its probe taken
					// out of the queue or ended. With it on, the check also
					// says what the card draws past its count
					// ($lib/history/card-gate), so a row waits for it while the
					// site answers: what was kept is held, and checks the row
					// once its wait is given up.
					readKept: keptCountsOf(continueProbes.signal),
					holdKept: sourcesOn ? keptLands.hold : undefined,
					// The site gave a row's check no answer: the card names no
					// number, and a failed request says the site is down
					// ($lib/history/site-wait.svelte).
					onRowUnanswered: (id, failed) => {
						if (failed) siteWait.failed();
						if (!fromLoad(id)) return;
						siteWait.landed(id);
						giveUpRow(id);
					},
					onRowQueued: (id) => {
						if (fromLoad(id)) siteWait.queued(id);
					},
					// Its check is back, unanswered, while what was kept is
					// read: its stall stops, and its verdict comes after.
					onRowBack: (id) => {
						if (fromLoad(id)) siteWait.landed(id);
					},
					onRowSent: (id) => {
						if (fromLoad(id)) siteWait.sent(id);
					},
					// The shows the rows matched by title, seeded once every
					// row's match has landed, for the read their checks make
					// ($lib/history/strip-warm).
					onMatchesSettled: (matched) => {
						seedTitleMatched(loadedRows, matched, stripWarm?.ids ?? new Set(), {
							seed: availabilitySeed,
							signal: pageReads.signal
						});
					},
					// A card waits for its check for at most a bound, counted
					// from when it begins to wait, queued behind other rows'
					// checks or not ($lib/history/checked-rows.svelte).
					onRowWaiting: (id) => {
						if (fromLoad(id)) checkedRows.start(id);
					},
					// A row whose probe threw: its card waits for it no longer.
					onRowFailed: (id) => {
						if (fromLoad(id)) siteWait.landed(id);
						giveUpRow(id);
					}
				}).then(async (state) => {
					// Second chance for the rows the scraper gate refused.
					// Their cap is the search hit's count, which runs high
					// for shows with recaps, and the backend deliberately
					// declines to serve it back from cache so it
					// self-heals — but only if somebody reads again, and
					// nothing here ever did. Detached on purpose: the
					// first probe pass is what the strip renders from, and
					// this waits out a breaker cooldown before its first
					// ask.
					if (state.approximateRows.length === 0) return;
					const mode = pickAvailabilityMode(await settingsPromise);
					void retryApproximateCaps(state.approximateRows, {
						// Same background-lane probe the first pass used.
						// Retrying as interactive would walk this traffic
						// straight past the gate that exists to keep
						// background work from poisoning the connection
						// the user's next click depends on.
						// Its answers are kept as the first pass's are.
						fetchAvailability: (m, mode) =>
							makeKeptFetchAvailability(checkAvailability, keepOffer)(
								m,
								mode,
								continueProbes.signal
							),
						mode,
						// A show with its own audio is asked about in it.
						modeFor: (kitsuId, fallback) => audioFor(kitsuId, fallback),
						// The retry pays for the listing the first probe
						// did not: read the row again after it. A row matched
						// again never gets here: the retry asks shouldRetry
						// after every answer, before this.
						onRefined: (id, count) => {
							publishLoaderCap(id, historyMatches[id] ?? null, count, false);
							void readRowAgain(id);
						},
						wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
						cancelled: () => continueRetryCancelled,
						// A row stops being worth asking about when its cap is
						// confirmed — by the first pass or by a click's own
						// interactive lookup — or when the user removes it
						// from the strip. The route survives a delete, so
						// the teardown flag does not cover that one.
						// …or when it is matched again: the retry would ask about
						// the show it was.
						shouldRetry: (id) =>
							fromLoad(id) &&
							rowWorthRetrying(
								id,
								new Set((history ?? []).map((h) => h.id)),
								historyApproximateCaps
							)
					});
				});
			}
		});
		relink.hold(readHistory());
		retryHistory = () => relink.hold(readHistory({ retry: true }));

		// The retry loop above sits out breaker cooldowns between
		// probes, so it comfortably outlives a user who lands on home
		// and navigates on. Leaving it running would keep asking
		// the provider about a strip that is no longer mounted.
		return () => {
			clearTimeout(historyWait);
			continueRetryCancelled = true;
			continueProbes.end();
		};
	});

	$effect(() => {
		const onScroll = () => {
			scrollY = window.scrollY;
		};
		window.addEventListener('scroll', onScroll, { passive: true });
		onScroll();
		return () => window.removeEventListener('scroll', onScroll);
	});

	// Watch Later rail. Reactive on the sign-ins it reads
	// ($lib/account/watch-later-sign-ins), so a sign-in, a disconnect or
	// an account switched during the session loads it again without a
	// route navigation, while a token rotated for the same sign-in, which
	// changes no list, does not: each load warms the cards with no
	// verdict. It waits for the saved sign-ins to be known, so its first
	// load reads every signed-in list rather than none and then some. No
	// setting changes what its filter drops ($lib/availability/any-audio),
	// so it does not wait for the settings.
	const signInsRead = $derived(watchLaterSignIns(accountStore.byProvider));
	$effect(() => {
		if (!accountsKnown) return;
		// Read here, in the effect, so a sign-in runs it again.
		void signInsRead;
		// The primary leads the merge where two lists plan one show.
		void primaryAccountStore.value;
		// The tokens are read as they are now, untracked: a rotated one is
		// not a reason to load again. Everything else the load reads is
		// read above.
		const deps = untrack(buildWatchLaterDeps);
		void loadWatchLaterRow(deps, { opening: true, moved: false });
	});

	/** One load of the Watch Later row ($lib/account/watch-later-rail):
	 *  the opening load runs the freshness check once it lands, and a
	 *  read again after a settled write moves the cards it changed. */
	function loadWatchLaterRow(
		deps: ReturnType<typeof buildWatchLaterDeps>,
		how: { opening: boolean; moved: boolean }
	) {
		return loadRail('home: the Watch later row could not be read', {
			loads: watchLaterLoads,
			checksFreshness: how.opening,
			read: async () => {
				const refs = await pageReads.keep(loadWatchLater(deps));
				return pageReads.keep(filterAvailable(refs, { signal: pageReads.signal }));
			},
			land: (filtered) => {
				if (how.moved && watchLater) {
					watchLaterMotion.open(
						railDelta(
							watchLater.map((a) => a.id),
							filtered.map((a) => a.id)
						)
					);
				}
				watchLater = filtered;
				watchLaterFailed = false;
				watchLaterFor = credentialSet(deps);
			},
			// Loader's per-provider try/catch already swallowed individual
			// failures; a top-level reject means every provider failed (or
			// the bridge died). Flag the failure (distinct from a genuinely
			// empty list) so the rail shows a retry affordance rather than
			// "nothing planned"; a populated rail keeps showing its cards.
			fail: (e) => {
				watchLaterError = e;
				watchLaterFailed = true;
				watchLaterFor = credentialSet(deps);
			},
			check: () => maybeAutoRefreshWatchLater(deps)
		});
	}

	// Hero auto-advance. The rules and the interval live in
	// $lib/hero-rotation; this effect hands it the conditions and the
	// index to move. The preference is reactive: switching reduced
	// motion on while Home is open stops the rotation, and off starts it.
	$effect(() =>
		startHeroRotation(
			{
				rotationLength: heroRotation.length,
				paused: heroPaused,
				prefersReducedMotion: reducedMotion.current
			},
			() => {
				heroIndex = nextHeroIndex(heroIndex, heroRotation.length);
			}
		)
	);

	/** The trackers a Watch later load reads, as one comparable value. */
	function credentialSet(deps: { credentials: Partial<Record<Provider, unknown>> }): string {
		return Object.keys(deps.credentials).sort().join(',');
	}

	/**
	 * Pluck bearer + user_id pairs from every provider whose stored
	 * account is usable for a cache read. "Usable" = `connected`,
	 * `expired` (bearer rejected upstream but PR #60's secret-gated
	 * fallback still serves rows), or `error` with an account. The
	 * disconnected/connecting states are skipped — no credential, no
	 * fetch.
	 */
	function buildWatchLaterDeps() {
		const credentials: Partial<Record<Provider, { bearer: string; userId: string }>> = {};
		for (const [key, state] of Object.entries(accountStore.byProvider) as [
			Provider,
			ProviderState
		][]) {
			const acct = usableAccount(state);
			if (acct) credentials[key] = { bearer: acct.access_token, userId: acct.user_id };
		}
		// Its reads are Home's: cancelled when Home is left.
		const signal = pageReads.signal;
		return {
			credentials,
			fetchCachedList: (provider: Provider, bearer: string, userId?: string) =>
				fetchCachedList(provider, bearer, userId, { signal }),
			kitsuByMalIds: (malIds: number[]) => kitsuByMalIds(malIds, { signal }),
			primary: primaryAccountStore.value
		};
	}

	// Re-read the cached snapshot and re-render the rail. Shared by the
	// initial load path, post-refresh, and a settled tracker write — the
	// one caller that moves the cards it changed (`moved`).
	function reloadWatchLaterRail(moved = false) {
		return settleOnThrow('home: the Watch later row could not be read again', () => {
			// Whatever sent the row here — a mount, a pull, a settled write
			// that invalidated a tracker's last pull — may have changed the
			// stamps the freshness line reads, so it reads them again.
			wlFreshness.stampsChanged();
			// Before the effect above has made the first load, it reads the
			// list itself, once the sign-ins are known.
			if (!accountsKnown) return;
			return loadWatchLaterRow(buildWatchLaterDeps(), { opening: false, moved });
		});
	}

	// A tracker write that settled while the row is on screen — one held
	// back by the tracker lands long after the user left the editor — is
	// read again here, as the editor reads its own entry again.
	$effect(() =>
		listChanges.subscribe((change) => {
			const shown = Object.keys(buildWatchLaterDeps().credentials) as Provider[];
			if (railNeedsReread(change, shown)) void reloadWatchLaterRail(true);
		})
	);

	// Re-pull each connected provider's list from the tracker (picking up
	// entries added on the provider's website), then re-render. Drives
	// both the manual refresh button and the TTL auto-refresh.
	function refreshWatchLater() {
		if (refreshingWatchLater) return;
		let credentials: ReturnType<typeof buildWatchLaterDeps>['credentials'] = {};
		return refreshRail({
			providers: () => {
				credentials = buildWatchLaterDeps().credentials;
				return Object.keys(credentials) as Provider[];
			},
			pull: async (p) => {
				const cred = credentials[p];
				if (!cred) return;
				// Authoritative tracker pull (no secret-gated fallback): refresh
				// a near-expiry token first so a long-open session's refresh
				// doesn't 401 against the provider API.
				const stamp = refreshStamp(p);
				const bearer = (await freshBearerFor(p)) ?? cred.bearer;
				try {
					await fetchAndCacheList(p, bearer);
					// Not fresh if a write asked for a re-read meanwhile.
					markRefreshedSince(p, stamp, Date.now());
				} catch (e) {
					// Leave the stale snapshot in place; a later refresh
					// (manual or next TTL window) retries. Said in the log; a
					// refused bearer is a sign-in problem, which the sign-in
					// notice owns.
					await trackerCallFailed(p, 'list read', e, bearer);
				}
			},
			reload: async () => {
				await reloadWatchLaterRail();
				// A load that started meanwhile superseded this one, so what
				// the refresh announces is that load's result.
				await watchLaterLoads.settled();
			},
			started: () => {
				wlFreshness.refreshStarted(wlStatusText, m.account_watch_later_refreshing());
				refreshingWatchLater = true;
			},
			ended: () => {
				refreshingWatchLater = false;
				wlFreshness.refreshSettled(() => wlStatusText);
			}
		});
	}

	// The Watch Later rail's freshness line — what it reads is
	// $lib/account/watch-later-status, and when its inputs move is
	// $lib/account/watch-later-freshness. The last-pulled times live in
	// local storage, which nothing reactive watches, so `stamped` moves
	// whenever a pull may have recorded one, or a write cleared one, and
	// the times are read again.
	const wlFreshness = createFreshness(
		{
			now: () => Date.now(),
			schedule: (fn, ms) => setTimeout(fn, ms),
			cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
		},
		(next) => (wl = next)
	);
	let wl = $state(wlFreshness.state);
	// A number, so a write that leaves it alone (the clock moving, the
	// held label) does not have the status recomputed.
	const wlStamped = $derived(wl.stamped);
	onDestroy(() => wlFreshness.dispose());
	$effect(() => onWatchLaterInvalidated(() => wlFreshness.stampsChanged()));
	const wlCopy: StatusCopy = {
		refreshing: () => m.account_watch_later_refreshing(),
		never: () => m.account_watch_later_not_updated(),
		justNow: () => m.account_watch_later_updated_now(),
		updated: (when) => m.account_watch_later_updated({ when }),
		failed: () => m.account_watch_later_failed()
	};
	const wlStatus = $derived.by(() => {
		void wlStamped;
		const providers = Object.keys(buildWatchLaterDeps().credentials) as Provider[];
		// A failed load is the rail's last word until one lands: the
		// line, and the refresh's settled announcement read from it,
		// then say so instead of how fresh the trackers' pulls are.
		return watchLaterStatus(
			providers.map(readLastRefreshed),
			refreshingWatchLater,
			watchLaterFailed
		);
	});
	const wlStatusText = $derived(statusLabel(wlStatus, wl.now, getLocale(), wlCopy));
	// `wl.held` is the label the line had when a refresh started, held
	// (hidden) for its width until the refresh settles; see statusPhrases.
	const wlPhrases = $derived(statusPhrases(wlStatus, wl.now, getLocale(), wlCopy, wl.held));
	$effect(() => wlFreshness.track(wlStatus));

	// Home row style — see $lib/rows/prefs. A choice made in the switch
	// applies to every row at once and is kept for the next load.
	let rowPrefs = $state(loadRowPrefs(browserStorage()));
	function chooseRowPrefs(next: RowPrefs) {
		rowPrefs = next;
		saveRowPrefs(browserStorage(), next);
	}
	const rowSurface = $derived(rowPrefs.style === 'band' ? 'band' : 'plain');
	const rowActionShape = $derived(actionShape(rowPrefs.style));

	// One-shot TTL check after the first cached render: if any connected
	// provider's snapshot is past the TTL, re-pull in the background.
	function maybeAutoRefreshWatchLater(deps: ReturnType<typeof buildWatchLaterDeps>) {
		if (watchLaterAutoChecked) return;
		const providers = Object.keys(deps.credentials) as Provider[];
		// Don't burn the one-shot latch on the pre-hydrate run (no
		// providers yet) — otherwise the real run with connected
		// providers short-circuits and the cold-launch TTL refresh never
		// fires. Latch only once there's something to check.
		if (providers.length === 0) return;
		watchLaterAutoChecked = true;
		const now = Date.now();
		const stale = providers.some((p) => isWatchLaterStale(readLastRefreshed(p), now));
		if (stale) void refreshWatchLater();
	}

	/** Click handler for a Continue Watching card. Resolves the play
	 *  through the same getOrFire/playStream pipeline /anime/[id]
	 *  uses, then navigates straight to /play/[id]?session=… —
	 *  bypassing the detail page. Once running, back from /play/[id]
	 *  returns home (where the user came from) instead of dropping
	 *  them on the detail view with a stale highlight ring. */
	// The whole resume workflow lives in the makeStartResume
	// controller ($lib/history/start-resume.ts) where its sequencing
	// is unit-tested; the deps below are the page-side adapter — one
	// Svelte reassignment or existing-helper call each. Cap
	// refinement routes through rowReady so a click-time tightened
	// cap also refreshes the badge's episode metadata (latest-wins
	// token in row-ready.ts drops the stale fetch).
	// Per row, whether its Continue match is only a guess: the card
	// then opens its play as one, which records the guess only when the
	// play lands on the card's own listing ($lib/play/play-origin.ts).
	const rowTrust = createRowTrust((entry) =>
		resolveKitsuMatchWithTrust(resolveHistoryEntry(entry, null), { signal: pageReads.signal })
	);
	// The line each card stands for, and whether its pill shows — a
	// guess, or a line the user named a show for, which can be changed
	// again — as the backend answers from the rows as they are matched
	// ($lib/history/card-lines.svelte.ts).
	// Asked under the page visit's signal, as Home's other reads: one
	// still out when Home is left is cancelled.
	const cardLines = new CardLines((rows) => historyCardLines(rows, { signal: pageReads.signal }));
	$effect(() => {
		cardLines.update(
			(history ?? []).map((h) => ({
				id: h.id,
				guessed_from: h.guessed_from ?? null,
				show: historyMatches[h.id]?.id ?? null,
				guess: rowTrust.isGuess(h.id),
				named: h.named === true
			}))
		);
	});
	// Where each card's Continue goes, as the backend answers it for the
	// row, the cap the card draws with and whether its episode was left
	// part-way ($lib/availability/steps-book.svelte): the episode the
	// card names, and the one its pill opens the picker at.
	const cardSteps = new StepsBook(askSteps);
	onDestroy(() => cardSteps.end());
	// A kept position a row's re-read moved: whether an episode was left
	// part-way is read from the positions, which are not reactive.
	let positionsMoved = $state(0);
	// What each matched card does about where it goes: asks now, waits
	// for its check, or names no episode ($lib/history/card-gate).
	const gateReads: GateReads = {
		sourcesOn,
		leftPartWay,
		held: (m) => continueAiring.held(m),
		landed: (id) => checkedRows.has(id),
		givenUp: (id) => checkedRows.givenUp(id),
		latched: (id) => siteWait.latched(id),
		read: (id) => !rowReads.reading(id)
	};
	const cardGates: Record<string, CardGate> = $derived.by(() => {
		void positionsMoved;
		return continueGates(dedupedHistory, historyMatches, gateReads);
	});
	// A card keeps the gate it was first drawn by for the page: one that
	// named an episode never goes back, and one drawn without a number
	// stays so, whatever lands after ($lib/history/site-wait.svelte `pin`).
	$effect(() => {
		for (const [id, gate] of Object.entries(cardGates))
			if (gate !== 'waits') siteWait.pin(id, gate);
	});
	// Home gone, what lands after for its rows (a row's read Home aborted
	// as it went) asks no card anything: the gates are the page's, and
	// reading them then would compute them for a page that is no more.
	let homeGone = false;
	onDestroy(() => (homeGone = true));
	/** Whether the card of row `id` asks where it goes now. */
	function cardAsksNow(id: string): boolean {
		if (homeGone) return false;
		const gate = Object.hasOwn(cardGates, id) ? cardGates[id] : undefined;
		return gate !== undefined && gateAsks(gate);
	}
	/** The kept counts of a load's rows, read in one batch per audio
	 *  under the load's signal ($lib/history/kept-counts). */
	function keptCountsOf(signal: AbortSignal) {
		const read = createKeptCounts(
			(ids, mode, s) => availabilityBatch(ids, mode, { signal: s }),
			signal
		);
		return (m: KitsuAnimeRef, mode: 'sub' | 'dub') => read(m.id, mode);
	}
	// The question for each matched card, which the book is handed and
	// each card draws the answer to: one record, so a card never draws
	// for a question other than the one asked.
	const cardAsks = $derived.by(() => {
		void positionsMoved;
		return continueAsks(
			dedupedHistory,
			// A card asks once nothing can move its answer: its show's
			// airing in, and its check landed or its answer one the count
			// cannot move, which asks without it ($lib/history/card-gate).
			askedMatches(historyMatches, cardGates),
			askedCounts(historyPlayableCounts, cardGates),
			leftPartWay,
			modeOf,
			versionOf,
			// An airing show's card stops at the aired count, as its show
			// page's Continue does ($lib/history/continue-airing.svelte).
			(kitsuId) => continueAiring.airing(kitsuId),
			// On past a gap and through the episodes held back, as the
			// card's click asks ($lib/history/continue-held).
			(kitsuId, cap) => continueCap(showOffers, kitsuId, cap)
		);
	});
	$effect(() => {
		cardSteps.update(cardAsks);
	});
	// A click on a card that cannot be played right now: its show is
	// checked again past what is kept, and the card plays at once when
	// its episode is back ($lib/history/continue-held).
	function checkCardAgain(
		entry: HistoryEntry,
		match: KitsuAnimeRef,
		episode: number,
		title: string
	) {
		if (heldBusy !== null || resumeBusy) return;
		const here = navigationClaims.claim();
		// A held card exists only once its check is in, so the settings
		// are read, or the read failed: then the show's own audio, else
		// Sub that once, as its check was asked.
		const mode = audioFor(match.id, config ? pickAvailabilityMode(config) : 'sub');
		void checkHeldAgain(episode, {
			ask: (signal) =>
				makeFetchAvailability(checkAvailability, { background: false, bypassCache: true })(
					match,
					mode === 'dub' ? 'dub' : 'sub',
					AbortSignal.any([pageReads.signal, signal])
				),
			record: (answer) => {
				keepOffer(match.id, answer);
				if (answer.episode_count !== null) setClickCap(entry.id, answer.episode_count, false);
			},
			play: () => resumeCard(entry, match),
			stillHeld: () =>
				toastStore.push({
					kind: 'info',
					message: m.home_card_held_still({ title })
				}),
			couldNotCheck: () =>
				toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() }),
			onBusy: (busy) => {
				heldBusy = busy ? entry.id : null;
			},
			isCurrent: here
		});
	}
	const playArgsFor = (a: ResumePlayArgs) =>
		buildPlayArgs({
			title: a.title,
			episode: a.episode,
			mode: a.mode,
			show: a.match,
			kitsuId: recordableId(a.match.id, a.guess === true),
			// The version remembered for the show, as its detail page
			// would play it, and the captions choice it starts on.
			version: storedChoice(a.match.id),
			caption: storedCaption(a.match.id, a.mode),
			// A guess names its card's row, and the session answers whether
			// the play landed on that row's own listing.
			guessRow: a.row,
			// …or, with no guess, its line, whose show the backend keeps.
			cardRow: a.cardRow,
			// …and its guess, apart from the page's id, which the resolve
			// records on that row when it lands there.
			guessId: guessedId(a.guess === true, a.match.id)
		});
	// A Continue click awaits its session before it opens the player;
	// one that answers after the viewer left home, or started a
	// navigation away from it, must not pull them back
	// ($lib/navigation/claims).
	const navigationClaims = createNavigationClaims();
	beforeNavigate((nav) => navigationClaims.started(nav));
	onDestroy(() => navigationClaims.left());
	function setClickCap(id: string, c: number, approximate: boolean) {
		capAuthority.recordClickCap(id, c, approximate);
		// The click's own lookup is the row's check.
		checkedRows.mark(id);
		// Record what the lookup actually reported. An interactive
		// lookup usually reaches the detail fetch and confirms the
		// cap, but a failed one answers approximate — marking it
		// exact here would let every later click trust it.
		historyApproximateCaps = { ...historyApproximateCaps, [id]: approximate };
		const m = historyMatches[id];
		if (m) rowReady(id, m, c);
		else historyPlayableCounts = { ...historyPlayableCounts, [id]: c };
	}
	const startResume = makeStartResume({
		steps: (asks) => askSteps(asks, { signal: pageReads.signal }),
		claimNavigation: () => navigationClaims.claim(),
		since: () => relink.since(),
		leftPartWay,
		markStarted: (kitsuId, episode, row) => markStarted(kitsuId, episode, undefined, row),
		openInside: (kitsuId, last, steps) => openedInside(kitsuId, last, steps),
		currentNumber: (entryId) => historyNumber(entryId, { signal: pageReads.signal }),
		movePosition: (kitsuId, from, to) => movePosition(kitsuId, from, to),
		followPlayed: (kitsuId, session, requested) => followPlayed(kitsuId, session, requested),
		warm: (a) => playStream({ ...playArgsFor(a), prefetch: true }, () => {}),
		isBusy: () => !!resumeBusy || confirmUp(),
		isGuess: (entryId) => rowTrust.isGuess(entryId),
		onBusy: (id) => {
			resumeBusy = id;
		},
		onProgress: (label) => {
			resumeProgress = label;
		},
		// The shared mapper, default phrasing; the other audio's answer
		// comes from the availability cache for the show and episode
		// the resume asked for.
		// Where Continue goes could not be asked: the click says so, and
		// the card, free again, asks again on the next.
		onUnanswered: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() }),
		// The overlay's words and offer ($lib/history/resume-failure).
		onFailure: (title, e, args, isCurrent, lineUnread) =>
			resumeFailed(title, e, args, isCurrent, lineUnread, {
				single: singleOf,
				worded: (error, played, single) =>
					wordedOrPlain(
						() =>
							describePlayFailureFromCache(
								error,
								{ kitsuId: played.match.id, mode: played.mode, episode: played.episode },
								{ single }
							),
						() => describePlayFailure(error, { otherAudio: null, single })
					),
				line: (row) => historyById.get(row),
				stillGuessed: (row, id) => relink.stillGuessed(row, id),
				clicked: () => lastResume,
				sourcesOn: () => flagOn('video_sources'),
				show: (failure) => (resumeFailure = failure)
			}),

		// A click that threw before its failure was reported, or while
		// reporting it: the failure worded without any lookup, and no pick
		// offered.
		failed: (title, e) =>
			(resumeFailure = {
				title,
				message: describePlayFailure(e, { otherAudio: null, single: singleOf(lastResume?.match) }),
				guess: undefined
			}),
		// The settings had not answered in time. A later click plays once
		// they have.
		gaveUp: (title) =>
			(resumeFailure = { title, message: m.settings_load_failed(), guess: undefined }),
		getSettings: () => resolveResumeSettings(config, settingsPromise),
		// A show with its own audio plays in it.
		modeFor: (kitsuId, fallback) => audioFor(kitsuId, fallback),
		versionOf,
		// The click decides against the aired count, as the card does.
		airingFor: (m) => continueAiring.settled(m),
		getPlayableCount: (id) => historyPlayableCounts[id] ?? null,
		stepsCap: (kitsuId, cap) => continueCap(showOffers, kitsuId, cap),
		isPlayableCountApproximate: (id) => historyApproximateCaps[id] === true,
		setPlayableCount: (id, c, approximate) => setClickCap(id, c, approximate),
		// Provenance is carried, not collapsed: the interactive lane
		// bypasses the gate, but its detail fetch can still fail, and
		// the backend then answers with the search-hit count marked
		// approximate.
		// What the answer says past the count is kept first, so where the
		// card goes reaches through it as after a background check; not
		// when the click asked in another audio than the card's.
		fetchInteractiveCount: makeInteractiveCount(checkAvailability, keepOffer),
		resolvePlay: (a, onProgress) => {
			// The backend writes no history as it resolves: the watch is
			// recorded once the player opened ($lib/history/start-resume).
			const args = { ...playArgsFor(a), record_later: a.recordLater === true };
			// Where the player goes from the episode, asked now, so it
			// names its steps as it opens ($lib/play/player-steps).
			void warmPlayerSteps(
				playerStepsAsk(null, [], a.episode, {
					kitsuId: a.match.id,
					mode: a.mode,
					version: versionOf(a.match.id, a.mode)
				})
			);
			return getOrFire(
				makeKey(
					a.match.id,
					a.episode,
					a.mode,
					args.version,
					a.row,
					args.caption,
					a.cardRow,
					a.place
				),
				(emit, signal) => playStream({ ...args, place: a.place }, emit, signal),
				(p) => onProgress(progressLabel(p))
			);
		},
		markWatched: (a, named) =>
			recordWatch({ ...playArgsFor(a), episode: a.markedAs ?? String(a.episode) }, named),
		// Completion is decided against the FULL finite series total
		// (mode-independent), NOT the dub/sub playable cap, and only
		// for a finished series — see /play/[id] for the rationale.
		// The show's name goes with it, for the notice of a save whose
		// connection dropped: passed through whole, so no argument is lost.
		syncTrackers: syncWatchedToTrackers,
		// Whether the player of the show opened on the session the click
		// resolved: a navigation a later one overtook settles elsewhere,
		// one whose route failed shows the error page, and one whose play
		// page did not render for the session has none to report it; each
		// records nothing.
		landed: (id, sessionId) => playerOpened(page, resolve('/play/[id]', { id }), sessionId),
		// Settles once the navigation settled, rejecting when it failed:
		// the click records the watch only if it landed on the player.
		navigateToSession: (id, session, ep, guess, row, subbed, showAudio) =>
			/* eslint-disable svelte/no-navigation-without-resolve */
			goto(
				resolve('/play/[id]', { id }) +
					withRow(
						withGuess(
							buildPlayQuery(session as CreateSessionResponse, ep, storedChoice(id) ?? null, {
								subbed,
								showAudio
							}),
							guess === true
						),
						row ?? null
					)
			)
		/* eslint-enable svelte/no-navigation-without-resolve */
	});

	// Hero framing preferences — see $lib/hero/prefs. A choice made in
	// the switch applies to the hero at once and is kept for the next load.
	let heroPrefs = $state(loadHeroPrefs(browserStorage()));
	function chooseHeroPrefs(next: HeroPrefs) {
		heroPrefs = next;
		saveHeroPrefs(browserStorage(), next);
	}

	// `raw` is the upstream URL `url` proxies; a load failure is noted
	// against it, and the next pick passes it over.
	function heroFor(d: KitsuAnimeRef): {
		url: string | null;
		raw: string | null;
		isCover: boolean;
		origin: HeroOrigin | null;
	} {
		const p = pickHeroImage(d, heroPrefs, 'home', failedHeroImages);
		return { url: imageProxyUrl(p.url), raw: p.url, isCover: p.isCover, origin: p.origin };
	}

	// Natural aspect ratio per show, once its hero image decodes — the
	// never-crop framing sizes the image box from it. Under the show the
	// image was drawn for, which an image still loading as the hero moves
	// on is not the one on screen ($lib/images/image-events).
	let heroRatios = $state<Record<string, number>>({});
	const measureHero = imageEventAction<string>('load', (id, img) => {
		const r = naturalRatio(img.naturalWidth, img.naturalHeight);
		if (r !== null) heroRatios[id] = r;
	});

	function snippetOf(syn: string | null): string | null {
		if (!syn) return null;
		const trimmed = syn.replace(/\s+/g, ' ').trim();
		// Two-line clamp via CSS, but cap raw length too so rendering is fast.
		return trimmed.length > 280 ? trimmed.slice(0, 277) + '…' : trimmed;
	}

	// The parallax holds still under reduced motion; reading the
	// preference here makes the transform follow a change to it.
	function heroTransform(y: number, isCover: boolean): string {
		return heroParallaxTransform(y, isCover, reducedMotion.current);
	}

	// epOf / titleOf were absorbed into resolveHistoryEntry — see
	// $lib/history/resolve.ts (target.displayEpisode / displayTitle).

	// Continue Watching's hand-off: a row whose finale was played
	// through moves on to the show that comes next, once that row's
	// hand-off has been read. The backend decides it all: which rows ask
	// (`asks`), each asking series' hand-off (`watchOrderHandoff`, which
	// also asks its resume lookup whether a history row resumes the next
	// entry) and which rows show one (`watchOrderRail`, over what Home
	// has read so far: the rows, their matches and probes, the played
	// rows). Only an asking row's series is read, each once per visit
	// until the history changes; until it answers, and when it cannot be
	// read, the row keeps its ordinary card. A row's availability probe
	// can answer after the card moved on: when it finds an episode past
	// Kitsu's count, the card goes back to offering that episode. The
	// probe may never answer, so the hand-off does not wait for it.
	let handoffSeries = $state<Record<string, Handoff | null>>({});
	const handoffToday = localDay(new Date());
	const handoffReads = createHandoffReads(
		(id, signal) => watchOrderHandoff(id, { today: handoffToday }, { signal }),
		(id, handoff) => {
			handoffSeries = { ...handoffSeries, [id]: handoff };
		},
		handoffWalksAtOnce(windowLaneIsOwn('franchise'))
	);
	// The rail, read again whenever what Home sends changes; only the
	// latest read's answer is drawn, a superseded one is cancelled, and
	// the last answer stays drawn until the next lands (or if it fails).
	let rail = $state<RailView | null>(null);
	const railReads = latestRead<RailView | null>((r) => {
		if (r) rail = r;
	});
	const handoffRail = $derived(
		railRequest(
			dedupedHistory,
			history ?? [],
			historyMatches,
			historyPlayableCounts,
			handoffSeries,
			leftPartWay
		)
	);
	$effect(() => {
		const body = handoffRail;
		if (body) railReads.refresh((signal) => watchOrderRail(body, { signal }).catch(() => null));
	});
	// A row removed from the history may have been the one that resumed
	// a next show, so the hand-offs are asked again when it changes. The
	// last answers stand until the new ones land, so a moved-on card
	// does not drop back while they are out.
	let askedFor: HistoryEntry[] | null = null;
	$effect(() => {
		if (history !== askedFor) {
			askedFor = history;
			handoffReads.forget();
		}
		for (const kitsuId of Object.values(rail?.asks ?? {}))
			if (kitsuId !== null) handoffReads.want(kitsuId);
	});
	// Home going cancels the reads still out: a hand-off read holds its
	// response open while the backend walks the franchise.
	onDestroy(() => {
		handoffReads.stop();
		railReads.stop();
	});
</script>

<svelte:head>
	<title>{m.app_brand_title()}</title>
</svelte:head>

<!-- Hero. -->
<section
	class="hero"
	style:--accent={featuredAccent}
	aria-label={m.home_hero_aria_label()}
	onmouseenter={() => (heroPaused = true)}
	onmouseleave={() => (heroPaused = false)}
	onfocusin={() => (heroPaused = true)}
	onfocusout={() => (heroPaused = false)}
>
	{#if featured}
		{#key featured.id}
			{@const hero = heroFor(featured)}
			{@const synopsis = snippetOf(featured.synopsis)}
			<div
				class="hero-layer"
				class:framing-contain={hero.isCover && heroPrefs.framing === 'contain'}
				class:framing-pillar={hero.isCover && heroPrefs.framing === 'pillar'}
				class:framing-focus={hero.isCover && heroPrefs.framing === 'focus'}
				in:fade={{ duration: 480 }}
				out:fade={{ duration: 480 }}
			>
				{#if hero.url && hero.isCover && (heroPrefs.framing === 'contain' || heroPrefs.framing === 'pillar')}
					<img
						class="hero-backdrop"
						src={hero.url}
						alt=""
						style:transform={`${heroTransform(scrollY, true)} scale(1.22)`}
					/>
				{/if}
				{#if hero.url}
					<img
						class="hero-img"
						class:fallback={!hero.isCover}
						src={hero.url}
						alt=""
						style:transform={heroTransform(scrollY, hero.isCover)}
						style:--ratio={heroRatios[featured.id]}
						use:measureHero={featured.id}
						use:recordHeroImageFailure={hero.raw}
					/>
				{/if}
				<div class="hero-scrim" aria-hidden="true"></div>
				{#if !hero.isCover}
					<div class="hero-grain" aria-hidden="true"></div>
				{/if}

				<div class="hero-body">
					<p class="eyebrow">
						<span class="eyebrow-key">{m.home_hero_eyebrow_key()}</span>
						<span class="eyebrow-rule" aria-hidden="true"></span>
						<span class="eyebrow-value">{m.home_hero_eyebrow_value()}</span>
					</p>
					<h1 class="hero-title" title={featured.canonical_title}>
						{featured.canonical_title}
					</h1>
					{#if synopsis}
						<p class="hero-snippet">{synopsis}</p>
					{/if}
					<div class="hero-actions">
						<a class="btn btn-glass" href={resolve('/anime/[id]', { id: featured.id })}>
							<span>{m.home_hero_cta_details()}</span>
							<span aria-hidden="true">→</span>
						</a>
						<a class="btn btn-ghost" href={resolve('/search')}>
							<span aria-hidden="true">/</span>
							<span>{m.home_hero_cta_browse()}</span>
						</a>
					</div>
				</div>
			</div>
		{/key}
		{#if heroPrefs.controls}
			<HeroFramingSwitch
				prefs={heroPrefs}
				origin={heroFor(featured).origin}
				onchoose={chooseHeroPrefs}
			/>
		{/if}
		{#if heroRotation.length > 1}
			<div class="hero-pager" aria-label={m.home_hero_pager_aria_label()}>
				{#each heroRotation as item, i (item.id)}
					<button
						type="button"
						class="hero-pager-dot"
						class:active={i === heroIndex}
						onclick={() => (heroIndex = i)}
						aria-label={m.home_hero_pager_dot_label({ title: item.canonical_title })}
						aria-current={i === heroIndex ? 'true' : undefined}
					>
						<span class="hero-pager-track" aria-hidden="true"></span>
					</button>
				{/each}
			</div>
		{/if}
	{:else if heroView.kind === 'failed'}
		<!-- In a .hero-layer like the featured text, so the message
		     sits low in the banner rather than under the topbar. -->
		<div class="hero-layer">
			<div class="hero-empty">
				<p class="eyebrow">
					<span class="eyebrow-key">{m.home_hero_error_eyebrow_key()}</span>
					<span class="eyebrow-rule" aria-hidden="true"></span>
					<span class="eyebrow-value">{m.home_hero_error_eyebrow_value()}</span>
				</p>
				<h1 class="hero-title">{m.home_hero_error_title()}</h1>
				<p class="hero-snippet">{m.home_hero_error_body()}</p>
				<div class="hero-actions">
					<a class="btn btn-primary" href={resolve('/search')}>
						<span>{m.home_hero_error_cta()}</span>
						<span aria-hidden="true">→</span>
					</a>
				</div>
			</div>
		</div>
	{:else if heroView.kind === 'empty'}
		<!-- Trending answered with no show to feature. Kitsu did answer,
		     so the failure's "no answer" line is left out. -->
		<!-- In a .hero-layer like the featured text, so the message
		     sits low in the banner rather than under the topbar. -->
		<div class="hero-layer">
			<div class="hero-empty">
				<p class="eyebrow">
					<span class="eyebrow-key">{m.home_hero_error_eyebrow_key()}</span>
				</p>
				<h1 class="hero-title">{m.home_hero_empty_title()}</h1>
				<p class="hero-snippet">{m.home_hero_empty_body()}</p>
				<div class="hero-actions">
					<a class="btn btn-primary" href={resolve('/search')}>
						<span>{m.home_hero_error_cta()}</span>
						<span aria-hidden="true">→</span>
					</a>
				</div>
			</div>
		</div>
	{:else}
		<!-- Hero skeleton -->
		<div class="hero-skel" aria-busy="true">
			<div class="hero-skel-img"></div>
		</div>
		<!-- Low in the banner, where the text it stands in for will sit. -->
		<div class="hero-layer">
			<div class="hero-body hero-body-skel">
				<p class="eyebrow"><span class="eyebrow-key">{m.home_hero_skeleton_eyebrow_key()}</span></p>
				<div class="line line-skel w-50 h-3rem"></div>
				<div class="line line-skel w-70"></div>
				<div class="line line-skel w-60"></div>
			</div>
		</div>
	{/if}
</section>

<!-- A Continue card's artwork. A skeleton until the card's look is
     settled; then the image, kept hidden over the skeleton (or over the
     initials a landing still replaces) until it has decoded and faded in
     whole, or the two-letter placeholder. The EP
     tag is null for single-video shows (movies, finished one-episode
     OVAs and specials): the poster IS the video, there is no episode
     number to surface. -->
{#snippet cardFace(card: CardLookState, initials: string)}
	{@const src = card.look ? visibleImage(card.look.image, failedImages) : null}
	<!-- A still that landed where the card showed its initials (the
	     placeholder, or a poster that failed to load) keeps them under it,
	     not the skeleton, until it is shown. -->
	{@const overInitials =
		src !== null &&
		card.landedOver !== null &&
		visibleImage(card.landedOver.image, failedImages) === null}
	<!-- After a landing the card has been on show all along: falling back
	     to its initials draws them as they were, without the first fades. -->
	<span
		class="resume-poster"
		class:look-instant={card.instant || card.landedOver !== null}
		data-look={card.look === null ? 'pending' : src ? 'image' : 'placeholder'}
		data-under={overInitials ? 'placeholder' : undefined}
	>
		{#if overInitials}
			<span class="resume-poster-placeholder" aria-hidden="true">{initials}</span>
		{:else if card.look === null || src}
			<span class="look-skeleton" aria-hidden="true"></span>
		{/if}
		{#if src}
			<!-- One element across sources (a still that landed, a fallback):
			     an image on show stays up until the browser has the next one,
			     and the card never drops back to a skeleton in between. -->
			<img
				{src}
				alt=""
				loading="lazy"
				decoding="async"
				use:revealWhenDecoded={{ onError: () => markImageFailed(src) }}
			/>
		{:else if card.look}
			<span class="resume-poster-placeholder" aria-hidden="true">{initials}</span>
		{/if}
		{#if card.look && card.text?.tag != null}
			<span class="resume-ep-tag" aria-hidden="true">
				<span class="resume-ep-key">{m.home_resume_ep_key()}</span>
				<span class="resume-ep-num">{card.text.range ?? card.text.tag}</span>
			</span>
		{/if}
	</span>
{/snippet}

<!-- A Continue card's text. It lands with the artwork: the show's name
     is the one the card settles on (the history row's own title can
     differ from the show's), so while the card is a skeleton both lines
     are bars of the tile's surface. Every state keeps the same two rows
     — the name, then two lines for the episode title, the faint
     "Episode N", or an empty reservation — so the card's box is the
     same before and after it settles and the rail never reflows as
     cards land. -->
{#snippet cardBody(
	card: CardLookState,
	knownTitle: string,
	heldLine: string | null = null,
	heldAgain: string | null = null,
	nextLine = false
)}
	{#if card.look === null || card.text === null}
		<!-- Still named for assistive tech, by the title known so far. -->
		<span class="resume-sr-name">{knownTitle}</span>
		<span class="resume-body" aria-hidden="true">
			<span class="resume-show resume-line-skeleton"></span>
			<span class="resume-title resume-title-reserved resume-line-skeleton"></span>
		</span>
	{:else}
		<span class="resume-body" class:look-landed={!card.instant}>
			<span class="resume-show">{card.text.show}</span>
			{#if heldLine !== null}
				<!-- A card that cannot be played right now: the episode line
				     gives its two rows to saying so, and to what a press does. -->
				<span class="resume-title resume-title-held">
					<span>{heldLine}</span>
					{#if heldAgain !== null}
						<span class="resume-held-again">{heldAgain}</span>
					{/if}
				</span>
			{:else if nextLine}
				<!-- Where it goes cannot be known now: the faint line says the
				     next episode, naming no number ($lib/history/card-gate). -->
				<span class="resume-title resume-title-faint">{m.home_resume_next_episode()}</span>
			{:else if card.text.title}
				<span class="resume-title">{card.text.title}</span>
			{:else if card.text.range !== null}
				<span class="resume-title resume-title-faint"
					>{m.home_resume_episodes_label({ range: card.text.range })}</span
				>
			{:else if card.text.episodeLabel !== null}
				<span class="resume-title resume-title-faint"
					>{m.home_resume_episode_label({ episode: card.text.episodeLabel })}</span
				>
			{:else}
				<span class="resume-title resume-title-reserved" aria-hidden="true"></span>
			{/if}
		</span>
	{/if}
{/snippet}

<!-- One action for the row's two states, so a Try again that brings
     the cards in leaves the keyboard where it pressed, on what is now
     the row's Clear history. -->
{#snippet continueActions()}
	<RowAction
		label={historyFailed ? m.home_strip_continue_retry() : m.home_clear_history_action()}
		icon={historyFailed ? 'refresh' : 'clear-history'}
		tone={historyFailed ? 'default' : 'quiet'}
		busy={historyFailed && readingHistory}
		shape={rowActionShape}
		onclick={historyFailed ? retryHistory : clearAfterGrace}
	/>
{/snippet}

<!-- The row style switch, while the diagnostics page's toggle is on:
     at the head of the rows it governs, in flow, so it scrolls with them
     and covers no row's header. -->
{#if rowPrefs.controls}
	<div class="row-style-slot">
		<RowStyleSwitch prefs={rowPrefs} onchoose={chooseRowPrefs} />
	</div>
{/if}

<!-- Continue Watching: only when history is non-empty, or as a note
     with a Try again when the history could not be read: a history out
     of reach is not an empty one. One strip for both, as Watch later's. -->
{#if rows.continue === 'shown'}
	<Strip
		surface={rowSurface}
		eyebrow={m.home_strip_continue_eyebrow()}
		caption={historyFailed ? m.home_strip_continue_failed() : m.home_strip_continue_caption()}
		regionId={CONTINUE_REGION}
		cardWidth="16rem"
		padBlock="var(--space-4) var(--space-3)"
		headerActions={continueActions}
	>
		{#if historyFailed}
			<p class="watch-later-empty">{describeError(historyError)}</p>
		{/if}
		{#each dedupedHistory as entry (entry.id)}
			{@const known = historyMatches[entry.id]}
			<!-- A card of a show still airing waits, briefly, for its first
			     schedule, drawn as a card still being matched: it offers no
			     episode it would take back. -->
			{@const match = known && continueAiring.held(known) ? undefined : known}
			{@const handoff = rail?.handoffs[entry.id]}
			{@const ep = historyEpisodes[entry.id]}
			{@const target = resolveHistoryEntry(entry, match ?? null)}
			{@const accent = accentFor(match?.id ?? entry.id)}
			{@const resumable = match && target.kitsuEpisode !== null}
			{@const isResuming = resumeBusy === match?.id}
			{@const singleVideo = isSingleVideo(
				match?.subtype ?? null,
				match?.episode_count ?? null,
				match?.status ?? null
			)}
			<!-- Where the card's click goes, as the backend answers for the card
			     as it reads now ($lib/availability/steps-book.svelte). -->
			{@const cardAsk = match ? cardAsks[entry.id] : undefined}
			{@const nextEpisode = cardAsk
				? (cardSteps.drawAnswered(entry.id, cardAsk)?.resume.episode ?? null)
				: null}
			{@const offered = nextEpisode}
			<!-- The episode wait is per offered episode, armed as the card
			     first offers it. -->
			{@const capKey = `${entry.id}|${offered}`}
			<!-- Until the backend answers where a matched card goes, the card
			     reads as it does before its match lands, its text and its look
			     alike ($lib/history/continue-ask drawnMatch). -->
			{@const drawn = drawnMatch(match, Boolean(resumable) && nextEpisode === null)}
			<!-- The episode it names cannot be played right now: the still
			     steps back and the episode line says so, and a click checks
			     again ($lib/history/continue-held). -->
			{@const held = match ? cardHeld(showOffers, match.id, nextEpisode) : false}
			{@const heldChecking = held && heldBusy === entry.id}
			<!-- Past the waits its question is asked again on, a card the
			     backend could not say where it goes draws what it knows, the
			     artwork it already shows kept, names no episode and says so,
			     never a skeleton; a click asks again
			     ($lib/history/look-book unanswered). -->
			{@const unanswered =
				match && resumable && nextEpisode === null && cardAsk && cardSteps.failed() ? match : null}
			<!-- A card that cannot know where it goes, its check given up (the
			     site down, stalled, or giving it no answer), draws the same
			     look, the art it already shows, else its show's poster, and
			     "Next episode", no number; it stays so for the page, and its
			     click works the episode out ($lib/history/card-gate). -->
			{@const unsure = match && resumable && cardGates[entry.id] === 'unsure' ? match : null}
			{@const untold = unsure ?? unanswered}
			<!-- A card just linked to another show, its check of that show
			     out: drawn as that show, naming no episode yet. -->
			{@const linking =
				match &&
				resumable &&
				nextEpisode === null &&
				linkedRows.has(entry.id) &&
				!checkedRows.has(entry.id)
					? match
					: null}
			{@const card = untold
				? lookBook.unanswered(entry.id, untold, target.displayTitle)
				: linking
					? lookBook.unanswered(entry.id, linking, target.displayTitle)
					: lookBook.look(entry.id, lookKey(entry), {
							match: drawn,
							// The show it is matched to, drawn or not, so a card
							// linked to a show still airing names the one it was
							// linked away from no more.
							known: known === undefined ? undefined : (known?.id ?? null),
							episode: ep,
							episodeFor: historyEpisodeFor[entry.id],
							offered,
							noRowForWantOfCount: noRowRows.has(entry.id),
							capReached:
								offered !== null &&
								capTimers.arm(capKey, match?.id) &&
								capReached[capKey] === true &&
								!countHeld.has(entry.id),
							text:
								drawn === undefined
									? null
									: cardText(
											offeredEpisode(ep, offered, historyEpisodeFor[entry.id]),
											singleVideo,
											resumable && nextEpisode !== null ? nextEpisode : target.displayEpisode,
											target.displayTitle,
											// A file the card plays that holds the episodes after
											// its own too is named as one ($lib/play/playing-unit).
											match && resumable
												? cardUnitLast(
														showOffers,
														match.id,
														nextEpisode,
														versionOf(match.id, modeOf(match.id))
													)
												: null
										)
						})}
			{@const initials = (card.text?.show ?? target.displayTitle).slice(0, 2).toUpperCase()}
			<!-- The line the card stands for: a row a card's play wrote on
			     another listing stands for the line clicked, as the backend answers
			     ($lib/history/card-lines.svelte). -->
			{@const line = cardLines.lineOf(entry.id)}
			<!-- A guess, or a line the user named a show for, which can be
			     changed again ($lib/history/card-lines.svelte). -->
			{@const guessed =
				resumable && match && cardLines.correctable(entry.id) && !settledRows.has(line)
					? match
					: null}
			<!-- Both transitions are gated on `deleteAnimationGate` so
		     they only run for user-confirmed deletes. On home
		     re-mount, `dedupeHistoryByKitsuId` collapses Kitsu-group
		     siblings as their matches resolve, which would otherwise
		     fire out:scale on every dedupe-removed row + animate:flip
		     on every survivor — the resize-flicker users see when
		     navigating Detail → back → Home. A row the gate was not
		     opened for leaves and shifts instantly; a confirmed
		     remove opens it for the removed rows and the survivors
		     they shift, just before the strip changes. The factories
		     read the gate when they fire, per id. -->
			<div
				class="resume-cell"
				style="--accent: {accent};"
				data-entry-id={entry.id}
				data-card-row={line}
				out:cwOutScale
				animate:cwFlip
			>
				<!-- Three states for the Continue card:
			     - resumable + match : button (the normal case).
			     - match === undefined : the per-row loader hasn't
			       fired onRowReady yet. Render as a non-interactive
			       div so a click during the probe window doesn't
			       mis-route the user to /search.
			     - match === null : resolution definitively failed;
			       the row falls through to a search for its title.
			     The artwork and episode line are a separate question
			     — `card`, from $lib/history/card-look — so a matched
			     card is clickable while its artwork is still a
			     skeleton. -->
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				{#if handoff}
					<!-- The finale was played through: the card moves on to
					     the next show's page. -->
					<HandoffCard {handoff} />
				{:else if resumable && match}
					<!-- Busy while its artwork or its episode line is a placeholder:
					     the line waits for the answer to the card's question now,
					     its artwork kept. -->
					<button
						type="button"
						class="resume-card"
						class:resume-card-busy={isResuming}
						class:resume-card-held={held}
						style="--accent: {accent};"
						aria-busy={card.look === null ||
							card.text === null ||
							(drawn === undefined && untold === null) ||
							heldChecking}
						aria-label={held ? heldCardAria(card.text, target.displayTitle) : undefined}
						disabled={!!resumeBusy && !isResuming}
						onclick={() =>
							held && nextEpisode !== null
								? checkCardAgain(entry, match, nextEpisode, card.text?.show ?? target.displayTitle)
								: resumeCard(entry, match)}
					>
						{@render cardFace(card, initials)}
						{@render cardBody(
							card,
							target.displayTitle,
							held
								? heldChecking
									? m.home_card_held_checking()
									: m.home_card_held()
								: unanswered
									? m.detail_play_unchecked()
									: null,
							(held && !heldChecking) || unanswered ? m.detail_ep_held_again() : null,
							unsure !== null
						)}
					</button>
				{:else if match === undefined}
					<div class="resume-card resume-card-loading" style="--accent: {accent};" aria-busy="true">
						{@render cardFace(card, initials)}
						{@render cardBody(card, target.displayTitle)}
					</div>
				{:else}
					<a
						class="resume-card"
						style="--accent: {accent};"
						href={`${resolve('/search')}?q=${encodeURIComponent(target.displayTitle)}`}
					>
						{@render cardFace(card, initials)}
						{@render cardBody(card, target.displayTitle)}
					</a>
				{/if}
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				<!-- A guessed card's pill, on hover or keyboard focus, at the
				     corner the delete chip leaves free: it opens the picker
				     in place. -->
				{#if guessed}
					<button
						type="button"
						class="resume-link"
						disabled={resumeBusy !== null || deleteBusy || clearBusy}
						aria-busy={pillWait.is(entry.id) ? 'true' : undefined}
						onclick={(e) => {
							e.preventDefault();
							e.stopPropagation();
							// The line the pill was drawn for: an answer that
							// names another acts on none.
							pressPill(entry.id, guessed.id, line);
						}}
					>
						<GuessMark size={14} />
						<span class="resume-link-words">{m.home_link_not_watched()}</span>
					</button>
				{/if}
				<!-- Delete chip sits AFTER the card in DOM so role-based
			     queries land on the card first (Playwright's
			     `getByRole('button').first()` was picking up the
			     chip and getting empty text). z-index on the chip
			     keeps it visually on top regardless of source
			     order. -->
				<button
					type="button"
					class="resume-delete"
					aria-label={m.home_delete_card_aria_label({ title: target.displayTitle })}
					onclick={(e) => {
						e.preventDefault();
						e.stopPropagation();
						openDeleteFor(entry, target.displayTitle);
					}}
				>
					<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
						<path
							d="M6 6 18 18 M18 6 6 18"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							stroke-linecap="round"
						/>
					</svg>
				</button>
			</div>
		{/each}
	</Strip>
{/if}

<LoadingOverlay modal visible={resumeBusy !== null} progress={resumeProgress} />
{#if resumeFailure}
	<ErrorOverlay
		headline={resumeFailure.noDub
			? dubNoneCopy(resumeFailure.single === true).headline
			: m.home_error_resume_headline({ title: resumeFailure.title })}
		body={resumeFailure.guess
			? `${resumeFailure.message ?? ''} ${m.home_resume_guess_note({ title: resumeFailure.guess.title })}`
			: resumeFailure.message}
		onDismiss={() => (resumeFailure = null)}
		pickLabel={resumeFailure.noDub
			? m.play_dub_none_watch_subbed()
			: resumeFailure.guess
				? m.home_link_pick_button()
				: undefined}
		pickIcon={resumeFailure.noDub ? undefined : guessMarkIcon}
		onPick={() => {
			const failed = resumeFailure;
			if (failed?.noDub) {
				resumeFailure = null;
				void resumeCard(failed.noDub.entry, failed.noDub.match, 'sub');
				return;
			}
			const g = failed?.guess;
			// The episode the failed play asked for.
			if (g) void openCardLink(g.row, g.matchId, () => g.episode, g.row);
		}}
	/>
{/if}

{#snippet guessMarkIcon()}<GuessMark size={16} />{/snippet}

{#if cardLink.offer}
	{@const linkRow = cardLink.offer.entry.id}
	<!-- Home's own accent, not the last per-show one a card set. -->
	<div class="card-link-accent">
		<LinkShowDialog
			open={cardLink.open}
			returnFocus={() => cardButton(linkRow)}
			savedTitle={cardLink.offer.entry.title}
			episode={cardLink.episode}
			unitRange={cardLink.unit.range}
			unitLast={cardLink.unit.last}
			currentLabel={m.home_link_on_card()}
			candidates={cardLink.candidates}
			failed={cardLink.failed}
			chosen={cardLink.chosen}
			warnings={cardLink.warnings}
			rowCount={cardLink.group?.length ?? null}
			busy={cardLink.busy}
			error={cardLink.error}
			onSearch={(q) => void cardLink.search(q)}
			onChoose={(c) => cardLink.choose(c)}
			onConfirm={() => void cardLink.confirm()}
			onCancel={() => cardLink.cancel()}
		/>
	</div>
{/if}

<ConfirmDialog
	open={deleteCandidate !== null}
	eyebrow={m.home_delete_confirm_eyebrow()}
	title={m.home_delete_confirm_title({ title: deleteCandidate?.displayTitle ?? '' })}
	body={m.home_delete_confirm_body()}
	confirmLabel={m.home_delete_confirm_button()}
	destructive
	busy={deleteBusy}
	onConfirm={confirmDelete}
	onCancel={cancelDelete}
/>

<ConfirmDialog
	open={clearConfirmOpen}
	eyebrow={m.home_clear_confirm_eyebrow()}
	title={m.home_clear_confirm_title({ count: history?.length ?? 0 })}
	body={m.home_clear_confirm_body()}
	confirmLabel={m.home_clear_confirm_button()}
	destructive
	busy={clearBusy}
	onConfirm={confirmClear}
	onCancel={cancelClear}
/>

<!-- Watch Later rail — between Continue Watching and Trending. Not
     drawn until the saved sign-ins are known, a skeleton while a
     signed-in list loads, and left out for a viewer with no sign-in it
     reads ($lib/home/rows). -->
{#snippet watchLaterMeta()}
	<!-- The current phrasing, and through a refresh the one it replaced,
	     stacked in one cell; only the current one is seen or read. -->
	<span class="wl-status">
		{#each wlPhrases as phrase (phrase.text)}
			<span
				class="wl-phrase"
				data-shown={phrase.shown ? '' : undefined}
				aria-hidden={phrase.shown ? undefined : 'true'}>{phrase.text}</span
			>
		{/each}
	</span>
{/snippet}

{#snippet watchLaterActions()}
	<RowAction
		label={m.account_watch_later_refresh_action()}
		icon="refresh"
		shape={rowActionShape}
		busy={refreshingWatchLater}
		onclick={refreshWatchLater}
	/>
{/snippet}

{#if rows.watchLater === 'skeleton'}
	<SkeletonRow
		surface={rowSurface}
		eyebrow={m.account_watch_later_title()}
		caption={m.account_watch_later_caption()}
	/>
{:else if rows.watchLater === 'shown'}
	<!-- The list, or — connected and the cached Plan-to-Watch genuinely
	     empty — the empty row with its header and refresh, so newly-added
	     tracker titles can be pulled in before the TTL; or, connected but
	     the last load failed (bridge/availability down), a retry
	     affordance rather than a false "nothing planned" — an empty list
	     and a failed fetch are different states. One strip for all three:
	     the first card a settled write adds grows into the row and the
	     last one it removes shrinks out of it, like any other card, and a
	     refresh that moves the row between failed and loaded leaves the
	     Refresh the keyboard pressed where it was. A failed row vouches
	     for no freshness, so it carries no status. -->
	<Strip
		surface={rowSurface}
		eyebrow={m.account_watch_later_title()}
		caption={wlFailedRow
			? m.account_watch_later_failed()
			: watchLater && watchLater.length > 0
				? m.account_watch_later_caption()
				: m.account_watch_later_empty()}
		headerMeta={!wlFailedRow && wlStatusText ? watchLaterMeta : undefined}
		headerActions={watchLaterActions}
	>
		{#if wlFailedRow}
			<p class="watch-later-empty">
				{m.account_watch_later_failed_hint({ reason: describeError(watchLaterError) })}
			</p>
		{:else if watchLater}
			{#each watchLater as anime (anime.id)}
				<div class="watch-later-cell" data-anime-id={anime.id} in:wlIn out:wlOut animate:wlFlip>
					<PosterCard {anime} />
				</div>
			{/each}
			{#if watchLater.length === 0}
				<p class="watch-later-empty">{m.account_watch_later_empty_hint()}</p>
			{/if}
		{/if}
	</Strip>
{/if}

<!-- The Watch Later refresh's announcement; see watch-later-freshness. -->
<p class="wl-announce" role="status">{wl.announce}</p>
<!-- A held card checking again, said from outside the card: a button's
     own content is not announced when it changes. -->
<p class="held-announce" role="status">{heldBusy !== null ? m.home_card_held_checking() : ''}</p>

<!-- What a Try again of Continue watching came to ($lib/home/history-read),
     from a region of its own, as the held card says its check. -->
<p class="history-announce" role="status">{historyAnnounce}</p>

<!-- Trending strip (the tail; the head is the hero) -->
{#if rows.trending === 'skeleton'}
	<SkeletonRow
		surface={rowSurface}
		eyebrow={m.home_strip_trending_eyebrow()}
		caption={m.home_strip_trending_caption_loading()}
	/>
{:else if rows.trending === 'shown'}
	<Strip
		surface={rowSurface}
		eyebrow={m.home_strip_trending_eyebrow()}
		caption={m.home_strip_trending_caption()}
	>
		{#each trendingTail as anime (anime.id)}
			<PosterCard {anime} />
		{/each}
	</Strip>
{/if}

<!-- Top Rated strip -->
{#if rows.topRated === 'skeleton'}
	<SkeletonRow
		surface={rowSurface}
		eyebrow={m.home_strip_top_rated_eyebrow()}
		caption={m.home_strip_top_rated_caption_loading()}
	/>
{:else if rows.topRated === 'shown'}
	<Strip
		surface={rowSurface}
		eyebrow={m.home_strip_top_rated_eyebrow()}
		caption={m.home_strip_top_rated_caption()}
	>
		{#each topRated ?? [] as anime (anime.id)}
			<PosterCard {anime} />
		{/each}
	</Strip>
{/if}

<style>
	/* — Hero. The marquee. */
	.hero {
		position: relative;
		/* Trimmed ~15%: was clamp(28rem, 70dvh, 44rem). The hero
		   was eating too much vertical space above the strips.
		   Includes topbar-h so the hero grows TALLER by the bleed
		   amount — its visual bottom stays at the original y, and
		   the negative margin-block-start below extends the new
		   chunk up under the topbar. (Padding-block-start can't
		   do this job: hero-body is absolutely-positioned inside
		   .hero-layer with inset:0, so it ignores hero's padding.) */
		min-block-size: calc(clamp(24rem, 60dvh, 37rem) + var(--topbar-h));
		overflow: hidden;
		background: var(--ink-050);
		/* Compensate the negative top margin so siblings below
		   (the strips) stay at their original y. */
		margin-block-end: calc(var(--space-7) + var(--topbar-h));
		/* Escape the layout's inline gutters AND the rail column on
		   the left — banner extends behind the glassy rail too. */
		margin-inline-start: calc(-1 * (var(--space-7) + var(--rail-width)));
		margin-inline-end: calc(-1 * var(--space-7));
		inline-size: calc(100% + 2 * var(--space-7) + var(--rail-width));
		/* Bleed under the glassy topbar. */
		margin-block-start: calc(-1 * var(--topbar-h));
	}

	/* Each rotation tick mounts a new .hero-layer; the previous one
	   fades out simultaneously, giving a crossfade. Layer is absolute
	   so multiple can overlap during the transition without shifting
	   layout. */
	.hero-layer {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: flex-end;
	}

	/* How the image, its backdrop and the grain are drawn under each
	   framing is $lib/hero/framing.css, the one copy a show's band
	   draws by too. What stays here is Home's own: the hero's shape
	   above, and the scrims below, which darken where Home sets its
	   copy (the lower left) rather than where a show's page does. */
	.hero-scrim {
		position: absolute;
		inset: 0;
		background:
			linear-gradient(
				180deg,
				color-mix(in oklab, var(--ink-000) 25%, transparent) 0%,
				color-mix(in oklab, var(--ink-000) 0%, transparent) 30%,
				color-mix(in oklab, var(--ink-000) 60%, transparent) 65%,
				var(--ink-000) 100%
			),
			linear-gradient(
				90deg,
				color-mix(in oklab, var(--ink-000) 78%, transparent) 0%,
				color-mix(in oklab, var(--ink-000) 35%, transparent) 45%,
				color-mix(in oklab, var(--ink-000) 0%, transparent) 75%
			);
		pointer-events: none;
	}
	/* The framings beyond the top crop ($lib/hero/framing) keep the
	   darkening to where text sits: a field under the copy at the
	   lower left, a thin band under the topbar, and a short hand-off
	   into the page at the bottom edge. */
	.framing-contain .hero-scrim,
	.framing-pillar .hero-scrim,
	.framing-focus .hero-scrim {
		background:
			linear-gradient(
				180deg,
				color-mix(in oklab, var(--ink-000) 45%, transparent) 0%,
				transparent calc(var(--topbar-h) * 2)
			),
			linear-gradient(180deg, transparent 72%, var(--ink-000) 100%),
			linear-gradient(
				90deg,
				color-mix(in oklab, var(--ink-000) 72%, transparent) 0%,
				color-mix(in oklab, var(--ink-000) 40%, transparent) 40%,
				transparent 65%
			),
			radial-gradient(
				ellipse 72% 92% at 0% 100%,
				color-mix(in oklab, var(--ink-000) 88%, transparent) 0%,
				color-mix(in oklab, var(--ink-000) 60%, transparent) 50%,
				transparent 100%
			);
	}
	.hero-body,
	.hero-empty {
		position: relative;
		z-index: 2;
		/* Widened from 44rem so multi-clause titles
		   ("X 4th Season: 2-nensei-hen 1 Gakki") get more horizontal
		   room before the line-clamp on .hero-title kicks in. The
		   snippet keeps its own narrower 38rem cap, so body copy
		   stays at a comfortable reading measure. */
		max-inline-size: 56rem;
		/* Inline padding aligns hero text with the strips below.
		   The hero box now extends behind the rail too (margin-inline-
		   start escapes both .main-area's gutter AND the rail column),
		   so the body's inline-start padding has to clear three layers:
		   the rail (rail-width), the gutter (space-7), AND the strip's
		   own pad (space-8). Vertical padding unchanged — content is
		   flex-end aligned, so its bottom (and visible y) is governed
		   by the hero-layer bottom + padding-block-end here. */
		padding: var(--space-8) var(--space-8) var(--space-7)
			calc(var(--space-7) + var(--space-8) + var(--rail-width));
		animation: hero-text-in var(--dur-med) var(--ease-out-soft) both;
		animation-delay: 100ms;
	}
	@keyframes hero-text-in {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.eyebrow {
		margin: 0 0 var(--space-4);
	}
	.eyebrow-rule {
		/* hero eyebrow rides the per-show accent for theming punch. */
		background: var(--accent);
	}

	.hero-title {
		margin: 0 0 var(--space-4);
		font-family: var(--font-display);
		font-size: clamp(2.25rem, 5vw, var(--type-display-xl));
		line-height: var(--leading-tight);
		letter-spacing: var(--tracking-display);
		font-style: italic;
		color: var(--bone-100);
		/* Long anime titles (multi-season + cour markers) previously
		   wrapped to 5+ lines. Because .hero-layer is align-items:
		   flex-end, the block grew upward and the top of the title
		   overflowed past .hero's overflow:hidden boundary — the
		   first word disappeared above the visible region. Clamp to
		   3 lines with an ellipsis; the full title is reachable via
		   the native tooltip (title attribute) and via the detail
		   page (See more). */
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.hero-snippet {
		margin: 0 0 var(--space-6);
		font-family: var(--font-body);
		font-size: var(--type-body-l);
		line-height: 1.55;
		color: var(--bone-200);
		max-inline-size: 38rem;
		/* Two-line clamp keeps it from running into the actions */
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
	}

	.hero-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}

	.btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-5);
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		font-weight: 600;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-100);
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-control);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-fast) var(--ease-out-soft),
			transform var(--dur-fast) var(--ease-out-soft);
	}
	.btn:hover {
		transform: translateY(-1px);
	}
	.btn-primary {
		/* Light text on accent bg — the previous ink-on-accent failed
		   contrast on dark accents (oxblood + black text was the user
		   complaint). Bone-100 on the brightened accents hits AA. */
		background: var(--accent);
		color: var(--bone-100);
		border-color: color-mix(in oklab, var(--accent) 70%, var(--bone-100));
	}
	.btn-primary:hover {
		background: color-mix(in oklab, var(--accent) 80%, var(--bone-100));
		border-color: var(--bone-100);
		box-shadow: 0 8px 20px -8px color-mix(in oklab, var(--accent) 60%, transparent);
	}
	/* Under the mouse, a button the keyboard focused keeps the app's ring
	   in front of its hover shadow, which replaced it. */
	.btn-primary:focus-visible:hover {
		box-shadow:
			var(--ring),
			0 8px 20px -8px color-mix(in oklab, var(--accent) 60%, transparent);
	}
	.btn-ghost {
		color: var(--bone-200);
	}
	.btn-ghost:hover {
		color: var(--bone-100);
		border-color: var(--bone-300);
	}

	/* .btn-glass lives in tokens.css and is parametric on --btn-glow.
	   The home hero's CTA inherits the default (--brand). */

	/* Hero pager: thin underline-style dots in the bottom-right corner,
	   scoped to the hero. Active dot fills with the current accent;
	   inactive dots are hairlines. Click jumps the rotation. */
	.hero-pager {
		position: absolute;
		z-index: 3;
		inset-block-end: var(--space-5);
		/* Hero box now extends past .main-area's right gutter
		   (full-bleed), so push the pager inward by that gutter
		   so it lines up with the strip's right edge below. */
		inset-inline-end: calc(var(--space-8) + var(--space-7));
		display: inline-flex;
		gap: var(--space-2);
		align-items: center;
	}
	.hero-pager-dot {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 2.5rem;
		block-size: 1.25rem;
		padding: 0;
		background: transparent;
		border: 0;
		cursor: pointer;
	}
	.hero-pager-track {
		display: block;
		inline-size: 100%;
		block-size: 2px;
		background: color-mix(in oklab, var(--bone-100) 25%, transparent);
		border-radius: 999px;
		transition:
			background var(--dur-fast) var(--ease-out-soft),
			block-size var(--dur-fast) var(--ease-out-soft);
	}
	.hero-pager-dot:hover .hero-pager-track {
		background: color-mix(in oklab, var(--bone-100) 60%, transparent);
	}
	.hero-pager-dot.active .hero-pager-track {
		background: var(--accent);
		block-size: 3px;
	}

	/* — Skeletons. */
	.hero-skel {
		position: absolute;
		inset: 0;
	}
	/* In the flex layer the body shrinks to its content, which for
	   the placeholder is only the eyebrow, and the lines' percentage
	   widths would resolve against that. Take the full measure. */
	.hero-body-skel {
		flex: 1;
	}
	.hero-skel-img {
		inline-size: 100%;
		block-size: 100%;
		background: var(--ink-100);
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	.line {
		block-size: 0.75rem;
		background: var(--ink-100);
		border-radius: 2px;
	}
	.line-skel {
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.55;
		}
	}

	/* — Continue Watching cards. The poster gives identity, the EP tag
	     is the editorial overlay, the title + Resume CTA close the card. */
	/* Positioning context for the per-card X chip. Adopts the card's
	   own --accent variable so the chip inherits the same hue. */
	.resume-cell {
		position: relative;
		display: block;
	}
	.watch-later-cell {
		display: block;
	}
	/* X chip — top-right of the rounded poster, fades in with the
	   same dur/easing as the resume-poster's accent halo so the two
	   land on the exact same beat of the hover transition. The chip
	   sits outside the card's click target (resume-card is a sibling,
	   not an ancestor) so its click never triggers play. */
	/* A guessed card's "≈ Not what you watched?" pill: shown as the
	   delete chip is, on hover or keyboard focus, at the other top
	   corner. The card is a fixed 16rem and the chip, 2.25rem wide and
	   popped 0.625rem out, covers its last 1.625rem: the pill stops a
	   --space-2 short of it. Words that outgrow that wrap to two
	   balanced lines, the ≈ beside the first, every word still read. */
	.resume-link {
		position: absolute;
		z-index: 2;
		inset-block-start: var(--space-2);
		inset-inline-start: var(--space-2);
		max-inline-size: calc(100% - 2 * var(--space-2) - 1.625rem);
		display: inline-flex;
		align-items: flex-start;
		gap: var(--space-1);
		line-height: 1.25;
		text-align: start;
		padding: var(--space-1) var(--space-3);
		border: 1px solid color-mix(in oklab, var(--accent-persimmon) 45%, var(--ink-300));
		border-radius: var(--radius-pill);
		background: color-mix(in oklab, var(--ink-000) 84%, transparent);
		font-size: var(--type-micro);
		font-weight: 600;
		color: var(--bone-100);
		cursor: pointer;
		opacity: 0;
		transform: scale(0.92);
		pointer-events: none;
		transition:
			opacity var(--dur-fast) var(--ease-out-soft),
			transform var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft);
	}
	.resume-cell:hover .resume-link,
	.resume-cell:focus-within .resume-link {
		opacity: 1;
		/* Rides the card's hover lift, as the delete chip does. */
		transform: translateY(-3px);
		pointer-events: auto;
	}
	/* Held while a resume runs: a link then would race the click's cap. */
	.resume-link:disabled {
		cursor: progress;
	}
	/* Focused, it takes the edge it has under the mouse, inside the
	   app's ring (tokens.css). */
	.resume-link:hover:not(:disabled),
	.resume-link:focus-visible {
		border-color: var(--accent-persimmon);
	}
	.resume-link :global(.guess-mark) {
		flex: none;
		/* Centred on the first line's box. */
		margin-block-start: calc((1lh - 14px) / 2);
		color: var(--accent-persimmon);
	}
	.resume-link-words {
		min-inline-size: 0;
		text-wrap: balance;
	}
	@media (prefers-reduced-motion: reduce) {
		.resume-link {
			transition: none;
		}
	}
	.card-link-accent {
		display: contents;
		--accent: var(--accent-persimmon);
	}
	.resume-delete {
		position: absolute;
		/* Anchored half-outside the top-right corner so the chip
		   reads as a deliberate badge attached to the card rather
		   than a button parked inside it. Strip's `padBlock` prop is
		   widened on this row so the popped portion isn't clipped. */
		inset: -0.625rem -0.625rem auto auto;
		inline-size: 2.25rem;
		block-size: 2.25rem;
		display: grid;
		place-items: center;
		padding: 0;
		/* Subtle hairline so the chip has a defined edge against both
		   the poster (dark) and the page bg (also dark). Pairs with
		   the solid lighter fill below. */
		border: 1px solid var(--ink-300);
		border-radius: 999px;
		/* Solid ink-200 (clearly lighter than the page background)
		   plus the border above gives the chip a visible silhouette
		   wherever the popped half ends up sitting. */
		background: var(--ink-200);
		color: var(--bone-100);
		cursor: pointer;
		opacity: 0;
		transform: scale(0.92);
		transition:
			opacity var(--dur-fast) var(--ease-out-soft),
			transform var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
		z-index: 2;
		pointer-events: none;
	}
	.resume-cell:hover .resume-delete,
	.resume-delete:focus-visible {
		opacity: 1;
		/* Mirror the card's hover lift (translateY(-3px) on
		   .resume-card:hover) so the chip rides with the poster
		   instead of letting the gap above it grow by 3px. */
		transform: translateY(-3px);
		pointer-events: auto;
	}
	.resume-delete:hover {
		background: var(--accent-oxblood);
	}
	.resume-delete:focus-visible {
		/* The app's ring, inside the chip: it sits up against the row's
		   top edge, which cut a ring drawn around it. */
		box-shadow: var(--ring-inset);
		/* Hugging the chip in a forced-colours theme (tokens.css). */
		--ring-forced-offset: 0;
	}

	/* The row style switch's place: the head of the rows, flush with
	   their end edge (the strips' gutter). */
	.row-style-slot {
		display: flex;
		justify-content: flex-end;
		padding-inline: var(--space-8);
		margin-block-end: var(--space-4);
	}

	/* The Watch Later status: its phrasings stacked in one grid cell, a
	   hidden one holding the width through a refresh; digits of one
	   width, so the minute tick does not nudge the line either. */
	.wl-status {
		display: inline-grid;
		font-variant-numeric: tabular-nums;
	}
	.wl-phrase {
		grid-area: 1 / 1;
		white-space: nowrap;
	}
	.wl-phrase:not([data-shown]) {
		visibility: hidden;
	}
	.wl-announce,
	.held-announce,
	.history-announce {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
		border: 0;
	}

	/* Empty-state note shown in the Watch Later rail when a provider is
	   connected but the cached Plan-to-Watch is empty. */
	.watch-later-empty {
		margin: 0;
		padding-block: var(--space-3);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-400);
	}

	.resume-card {
		scroll-snap-align: start;
		display: grid;
		grid-template-rows: auto auto;
		/* The three card states are three different elements — button
		   when resumable, div while loading, anchor when the match
		   failed — and only the button brings a UA box with it. Left
		   alone it shrinks to its own content (168px under a short
		   episode title, 256px under a long one) and insets the poster
		   by its padding, while the div and the anchor fill the strip's
		   16rem track. Since the poster is `aspect-ratio: 16 / 9`, a
		   narrower card is also a SHORTER card, which is where most of
		   the resolve-time jump came from — far more than the episode
		   line everyone was looking at. Pin the box so all three are
		   the same rectangle; `text-align` because the UA centres
		   button text and the other two states start-align it. */
		inline-size: 100%;
		padding: 0;
		border: 0;
		font: inherit;
		text-align: start;
		/* Body owns the thumb-to-text gap (matches PosterCard's
		   `padding-block-start: var(--space-3)` shape so resume
		   cards and the rows below align visually). */
		gap: 0;
		color: inherit;
		/* No card border, no card background — the thumb is the card.
		   Title + episode meta sit directly under the rounded thumb
		   on the page background. Hover surfaces an accent halo via
		   box-shadow instead of a border. */
		background: transparent;
		transition: transform var(--dur-med) var(--ease-out-elastic);
	}
	.resume-card:hover {
		transform: translateY(-3px);
	}
	.resume-poster {
		position: relative;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		/* Self-contained rounded rectangle. With the card's border +
		   background gone, the poster IS the card's visual chrome —
		   gives it its own corners so the thumb reads as a deliberate
		   tile, not a flat-bottomed band. */
		border-radius: var(--radius-card);
		background: var(--ink-100);
		transition: box-shadow var(--dur-fast) var(--ease-out-soft);
	}
	.resume-card:hover .resume-poster {
		/* Hover halo replaces the old border-tint cue: an accent-tinted
		   shadow that lifts the thumb, and a 1px accent keyline. */
		box-shadow:
			0 12px 28px -8px color-mix(in oklab, var(--accent) 38%, transparent),
			0 0 0 1px color-mix(in oklab, var(--accent) 60%, transparent);
	}
	/* A card the keyboard focused carries the app's ring: under the mouse
	   its thumb keeps the halo and drops the keyline, a second ring. */
	.resume-card:focus-visible:hover .resume-poster {
		box-shadow: 0 12px 28px -8px color-mix(in oklab, var(--accent) 38%, transparent);
	}
	/* Bottom scrim under the frame-number — keeps the oversized "EP 24"
	   readable against any thumbnail without painting a chip. */
	.resume-poster::after {
		content: '';
		position: absolute;
		inset-block-end: 0;
		inset-inline: 0;
		block-size: 55%;
		background: linear-gradient(
			180deg,
			transparent 0%,
			color-mix(in oklab, var(--ink-000) 75%, transparent) 100%
		);
		pointer-events: none;
		opacity: 0.85;
		transition: opacity var(--dur-fast) var(--ease-out-soft);
		z-index: 1;
	}
	.resume-card:hover .resume-poster::after {
		opacity: 1;
	}
	.resume-poster img {
		/* Over the skeleton, which it covers edge to edge once shown. */
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		object-position: center 30%;
		filter: brightness(0.85);
		/* Hidden until it has decoded (reveal-image.ts sets
		   data-revealed), so it lands whole instead of painting in
		   band by band. */
		opacity: 0;
		transition:
			opacity var(--dur-slow) var(--ease-out-soft),
			filter var(--dur-med) var(--ease-out-soft);
	}
	.resume-poster :global(img[data-revealed]) {
		opacity: 1;
	}
	/* Already in memory when the card drew: it was never not there. */
	.resume-poster :global(img[data-revealed='instant']) {
		transition: filter var(--dur-med) var(--ease-out-soft);
	}
	.resume-card:hover .resume-poster img {
		filter: brightness(1);
	}
	.resume-poster-placeholder {
		display: grid;
		place-items: center;
		inline-size: 100%;
		block-size: 100%;
		font-family: var(--font-body);
		font-weight: 600;
		font-size: var(--type-display-m);
		color: var(--bone-300);
		background: linear-gradient(
			135deg,
			var(--ink-100),
			color-mix(in oklab, var(--accent) 15%, var(--ink-100))
		);
	}
	/* Frame-number style — same recipe as the detail-page episode tiles
	   (no chip background, drop-shadow legibility, hover lifts + tints
	   accent). Sized smaller (28px) than the detail tiles since the
	   resume poster is narrower than the episode-grid thumbs. */
	.resume-ep-tag {
		position: absolute;
		inset-block-end: var(--space-2);
		inset-inline-start: var(--space-3);
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		line-height: 1;
		pointer-events: none;
		filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.65));
		transition:
			transform var(--dur-med) var(--ease-out-elastic),
			filter var(--dur-fast) var(--ease-out-soft),
			opacity var(--dur-slow) var(--ease-out-soft);
		z-index: 2;
	}
	.resume-ep-key {
		font-family: var(--font-body);
		font-size: var(--type-micro);
		font-weight: 600;
		letter-spacing: 0.18em;
		text-transform: uppercase;
		color: color-mix(in oklab, var(--bone-100) 75%, transparent);
		margin-block-end: 1px;
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.resume-ep-num {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: 1.75rem; /* 28px */
		font-weight: 700;
		color: var(--bone-100);
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.resume-card:hover .resume-ep-tag {
		transform: translateY(-3px);
		filter: drop-shadow(0 0 8px color-mix(in oklab, var(--accent) 50%, transparent));
	}
	.resume-card:hover .resume-ep-num {
		color: var(--accent);
	}
	.resume-card:hover .resume-ep-key {
		color: var(--bone-100);
	}
	.resume-body {
		display: grid;
		gap: var(--space-2);
		/* Matches PosterCard's `padding-block-start: var(--space-3)` so
		   resume cards and the rows below them (Trending, Top Rated)
		   share one thumb-to-title rhythm. No bottom padding —
		   between-card spacing is owned by the strip's gap. */
		padding-block-start: var(--space-3);
	}
	/* Anime title above the episode title — small mono eyebrow voice. */
	.resume-show {
		display: -webkit-box;
		-webkit-line-clamp: 1;
		line-clamp: 1;
		-webkit-box-orient: vertical;
		overflow: hidden;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.resume-title {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		font-family: var(--font-body);
		font-weight: 500;
		font-size: 1rem;
		line-height: 1.3;
		color: var(--bone-100);
		/* Always both lines the clamp allows. The clamp caps the line
		   count at two, so this floor makes the height a constant
		   rather than a function of how long the episode title is —
		   which is what lets the placeholder reserve it exactly, and
		   also what stops a rail of mixed title lengths from being
		   ragged with nothing loading at all. */
		min-block-size: 2lh;
	}
	.resume-title-faint {
		color: var(--bone-300);
	}
	/* A card that cannot be played right now: the still steps back the
	   way the show page dims a tile that cannot be played, and the
	   episode line says so in its own two rows, so the card keeps its
	   box. Caps by text-transform: Cyrillic has no small caps in this
	   face, and the line reads as a state in every locale. */
	.resume-title-held {
		display: grid;
		align-content: start;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		line-height: 1.7;
		text-transform: uppercase;
		letter-spacing: var(--tracking-meta);
		font-weight: 500;
		color: var(--bone-300);
	}
	/* What a press does, in the title's own colour. */
	.resume-held-again {
		color: var(--bone-100);
	}
	.resume-card-held .resume-poster :global(img[data-revealed]) {
		opacity: 0.5;
		filter: brightness(0.85) saturate(0.5);
	}
	.resume-card-held:is(:hover, :focus-visible) .resume-poster :global(img[data-revealed]) {
		filter: brightness(1) saturate(0.5);
	}
	.resume-card-held .resume-poster-placeholder {
		background: var(--ink-100);
		color: var(--bone-400);
	}
	.resume-card-held .resume-show {
		color: var(--bone-400);
	}
	.resume-card-held[aria-busy='true'],
	.resume-link[aria-busy='true'] {
		cursor: progress;
	}
	/* Empty, so it needs the line box it is standing in for — both
	   lines of it. `lh` rather than a number so the reservation tracks
	   the type scale instead of drifting away from it. This class also
	   stands in on the one terminal state that renders no episode line
	   at all: a movie whose episode carries no canonical title. */
	.resume-title-reserved {
		block-size: 2lh;
	}

	/* — Continue card skeleton: the tile's own surface with one soft
	     band of light crossing it. The band waits a beat before its
	     first pass, so a card whose artwork is a moment away just reads
	     as an empty tile and never flickers into motion. The one sweep
	     on the page, kept to this strip, whose cards wait on two answers
	     and can sit a moment longer; the poster rows and the search page
	     keep the opacity pulse. */
	.look-skeleton {
		position: absolute;
		inset: 0;
		overflow: hidden;
		background: var(--ink-100);
	}
	.look-skeleton::before {
		content: '';
		position: absolute;
		inset: 0;
		background: linear-gradient(
			100deg,
			transparent 20%,
			color-mix(in oklab, var(--bone-100) 5%, transparent) 50%,
			transparent 80%
		);
		transform: translateX(-100%);
		animation: look-sheen 1.8s var(--ease-in-out) 220ms infinite;
	}
	/* The sweep follows reading direction: mirrors the band and its travel. */
	.look-skeleton:dir(rtl)::before {
		scale: -1 1;
	}
	@keyframes look-sheen {
		to {
			transform: translateX(100%);
		}
	}
	/* Nothing to scrim and nothing to number while the tile is empty. */
	.resume-poster[data-look='pending']::after {
		opacity: 0;
	}
	/* The scrim and the EP number arrive with the artwork they sit on;
	   over the initials a landing still finds them there already. */
	.resume-poster[data-look='image']:not([data-under]):not(:has(:global(img[data-revealed])))::after,
	.resume-poster[data-look='image']:not([data-under]):not(:has(:global(img[data-revealed])))
		.resume-ep-tag {
		opacity: 0;
	}
	/* The scrim lands at the artwork's pace, not the hover's. */
	.resume-poster:not([data-under]):has(:global(img[data-revealed='fade']))::after,
	.resume-poster[data-look='placeholder']:not(.look-instant)::after {
		animation: look-in var(--dur-slow) var(--ease-out-soft);
	}
	.resume-poster:has(:global(img[data-revealed])) .look-skeleton {
		display: none;
	}
	.resume-poster[data-look='placeholder'] .resume-poster-placeholder,
	.resume-poster[data-look='placeholder'] .resume-ep-tag {
		animation: look-in var(--dur-slow) var(--ease-out-soft);
	}
	.resume-poster.look-instant .resume-poster-placeholder,
	.resume-poster.look-instant .resume-ep-tag {
		animation: none;
	}
	@keyframes look-in {
		from {
			opacity: 0;
		}
	}
	/* The text's stand-ins: a short bar on each line, the name's
	   narrower than the episode title's, each in the box its line keeps
	   once it lands. */
	.resume-line-skeleton::before {
		content: '';
		display: block;
		inline-size: 62%;
		block-size: 0.75rem;
		margin-block-start: calc((1lh - 0.75rem) / 2);
		border-radius: 2px;
		background: var(--ink-100);
	}
	/* Holds the one line the name will take. */
	.resume-show.resume-line-skeleton {
		block-size: 1lh;
	}
	.resume-show.resume-line-skeleton::before {
		inline-size: 44%;
		block-size: 0.5rem;
		margin-block-start: calc((1lh - 0.5rem) / 2);
	}
	.resume-sr-name {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	/* Lands with the artwork. */
	.resume-body.look-landed {
		animation: look-in var(--dur-slow) var(--ease-out-soft);
	}
	/* Skeleton line sizes. Classes, not static style attributes: the
	   renderer's content security policy refuses inline style attributes,
	   and Svelte parses a static one as markup. */
	.line.h-3rem {
		block-size: 3rem;
	}
	.line.w-50 {
		inline-size: 50%;
	}
	.line.w-60 {
		inline-size: 60%;
	}
	.line.w-70 {
		inline-size: 70%;
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.hero-pager-track {
			forced-color-adjust: none;
			background: GrayText;
		}
		.hero-pager-dot:hover .hero-pager-track {
			background: CanvasText;
		}
		.hero-pager-dot.active .hero-pager-track {
			background: Highlight;
		}
	}
	/* A forced-colours theme (a Windows contrast theme) paints every
	   fill in its canvas colour, and a placeholder drawn by fills alone
	   would leave the page looking empty while it loads. There each
	   part draws its outline in the theme's grey text colour instead. */
	@media (forced-colors: active) {
		.hero-skel-img,
		.line-skel,
		.look-skeleton,
		.resume-line-skeleton::before {
			border: 1px solid GrayText;
		}
	}
</style>
