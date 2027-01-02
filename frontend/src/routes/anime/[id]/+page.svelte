<!--
  Anime detail v2 — editorial spread, but no longer synopsis-dominant.
  Composition:
    - Hero band ($lib/hero/HeroBand.svelte): the banner, or the blurred
      poster where there is none, + parallax.
    - Masthead: poster hangs into the hero. Right column carries title +
      action row (Play / Download / External) + Sub-Dub + meta-row.
    - 2-column body: left = synopsis (≤60ch, drop cap kept), right =
      Episodes panel (12 placeholder tiles with per-anime accent on hover).
      Vertical accent-tinted hairline divides the columns.
  CLI features represented even when wiring is M2:
    Mode (sub/dub) is the show's own once picked here (local storage), the
    Settings default until then.
    Play / Download / External are wired to TODOs with inline notice.
-->
<script lang="ts">
	import { recordWatch } from '$lib/history/watch-save';
	import { refillEpisodes, refilledImages } from '$lib/refill/apply';
	import { failedImages, firstUnfailed, recordImageFailure } from '$lib/images/failed-images';
	import { fadeOnLoad } from '$lib/images/fade-on-load';
	import HeroBand from '$lib/hero/HeroBand.svelte';
	import WatchOrderArrival from '$lib/watch-order/WatchOrderArrival.svelte';
	import { withFirstHop, type FirstHop } from '$lib/watch-order/arrival';
	import {
		rememberedAnswer,
		settledAnswer,
		visitAnswer,
		type ShowAnswer
	} from '$lib/watch-order/session-memo';
	import { rereadAnswer, visitRead } from '$lib/watch-order/loader';
	import { stripReads } from '$lib/watch-order/strip-reads';
	import { watchOrderSources } from '$lib/watch-order/sources';
	import { numeral } from '$lib/watch-order/meta';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { page } from '$app/state';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		altTitlesFromKitsu,
		yearFromKitsuRef,
		checkAvailability,
		historyByKitsu,
		historyNumber,
		imageProxyUrl,
		kitsuAnimeDetail,
		kitsuFranchiseFirstHop,
		kitsuEpisodes,
		kitsuSearch,
		playStream,
		airingGet,
		settingsGet,
		type AiringStatus,
		type Config,
		type HistoryEntry,
		type KitsuAnimeRef,
		type KitsuEpisode,
		type VersionInfo,
		type VersionKind
	} from '$lib/api';
	import { ctaState } from '$lib/detail/cta-state';
	import {
		asksOtherAudio,
		unavailableMessage,
		watchOtherAudio
	} from '$lib/detail/unavailable-copy';
	import type { OtherAudio } from '$lib/play/error-copy';
	import { subtypeLabel } from '$lib/search/subtype-label';
	import { ratingLabel } from '$lib/rating';
	import { describeSettingsFailure } from '$lib/settings/failure-copy';
	import { describedOr } from '$lib/described-or';
	import { describeError, describePlayFailure as playFailureCopy } from '$lib/play/error-copy';
	import { settleOnThrow } from '$lib/settle-on-throw';
	import { createSettingsPress } from '$lib/play/settings-press';
	import { settlePlay, wordedOrPlain } from '$lib/play/play-settle';
	import { recheckFailed, recheckStillGated } from '$lib/detail/recheck-outcome';
	import { describePlayFailureFromCache } from '$lib/play/other-audio';
	import {
		claimPlay,
		playArgsFor,
		playMode,
		recordPlayed,
		runOwnedPlay,
		type PlayOwner
	} from '$lib/play/owned-play';
	import { openThenRecord } from '$lib/play/record-on-open';
	import { markedEpisode } from '$lib/play/marked-episode';
	import { progressLabel } from '$lib/play/format';
	import { airingPending, asksAiring, epAirState, formatAirDate } from '$lib/detail/episode-airing';
	import { datedAired, withAiredFloor } from '$lib/detail/aired-evidence';
	import {
		capGateAnswerFrom,
		createCapGateProbe,
		type CapGateRefresh
	} from '$lib/detail/cap-gate-probe';
	import { recheckEpisode } from '$lib/detail/recheck-episode';
	import {
		createAvailabilityWriteback,
		type AvailabilityPatch
	} from '$lib/detail/availability-writeback';
	import { startAvailabilityLookup } from '$lib/detail/availability-lookup';
	import { CheckedRows } from '$lib/history/checked-rows.svelte';
	import { latestLookup, readResume } from '$lib/detail/resume-lookup';
	import { toastStore } from '$lib/toasts/store.svelte';
	import { runUnairedClick } from '$lib/detail/unaired-click';
	import { displayCap, heldCap, resumeCap } from '$lib/detail/episode-caps';
	import { GRID_PAGE_SIZE, listedEpisodes } from '$lib/detail/listed-episodes';
	import {
		episodePages,
		followPage,
		jumpPage,
		lastKnown,
		pageAfter,
		pageBefore,
		type PagerList
	} from '$lib/detail/episode-pager';
	import { pagesByNumber } from '$lib/detail/listed-reach';
	import { pageOf, wholeNumbers } from '$lib/detail/listed-rows';
	import { stripRows } from '$lib/detail/strip-rows';
	import { pageBeyond } from '$lib/detail/beyond-page';
	import { BeyondReads } from '$lib/detail/beyond-reads';
	import {
		JumpLook,
		jumpMax as jumpMaxOf,
		namedTotal as namedTotalOf
	} from '$lib/detail/jump-look';
	import { pressJump } from '$lib/detail/jump-press';
	import { fallbackEpisodeNumbers, skeletonTiles } from '$lib/detail/episode-skeleton';
	import { episodesStatus } from '$lib/detail/episodes-status';
	import { tileMeta } from '$lib/detail/tile-meta';
	import { heldTooltip, stillHeldNotice, unairedNotice } from '$lib/detail/held-copy';
	import { dubNoneCopy, failedSwitchShows } from '$lib/play/no-dub';
	import { beyondOffered, heldTop, playableTop } from '$lib/availability/episode-offer';
	import {
		joinedMinutes,
		joinedRange,
		joinsInCopy,
		joinStartingAt,
		tileOf,
		withoutJoinedTails
	} from '$lib/availability/episode-joins';
	import { followAim, jumpAimOf, type JumpAim } from '$lib/availability/jump-aim';
	import { flagOn } from '$lib/flags';
	import { getLocale } from '$lib/paraglide/runtime';
	import { filterAvailable } from '$lib/availability/filter';
	import { spotlightEpisode } from '$lib/detail/episode-spotlight';
	import { settle, settleOut } from '$lib/motion/settle';
	import ErrorOverlay from '$lib/components/ErrorOverlay.svelte';
	import LoadingOverlay from '$lib/components/LoadingOverlay.svelte';
	import PosterCard from '$lib/components/PosterCard.svelte';
	import Strip from '$lib/components/Strip.svelte';
	import { accentFor } from '$lib/design/accent';
	import {
		clearBackgroundForOtherVersions,
		clearBackgroundForShow,
		clearForShow,
		getOrFire,
		makeKey
	} from '$lib/play/play-cache';
	import { fireWarm } from '$lib/play/play-cache-warm';
	import { createShowReleases } from '$lib/play/show-release';
	import { createNavigationClaims } from '$lib/navigation/claims';
	import { pageActions } from '$lib/navigation/held';
	import { actOnAnswer, answerForClick, clickTarget } from '$lib/availability/steps-click';
	import { ClickWait } from '$lib/availability/click-wait.svelte';
	import { openChangeShow, openPicker } from '$lib/detail/change-show';
	import { playHeldOf, pressPlay } from '$lib/detail/play-press';
	import { PageVisits, pageTurn, turnMeasure } from '$lib/detail/page-turn';
	import { playerStepsAsk, warmPlayerSteps } from '$lib/play/player-steps';
	import { openedInside } from '$lib/play/opened-inside';
	import { beginVisit, readUntil, visitSeries, type Visit } from '$lib/navigation/visit';
	import { detailWarmTargets } from '$lib/play/warm-plan';
	import { buildPlayQuery } from '$lib/play/play-url';
	import { playerOpened } from '$lib/play/player-shown';
	import {
		applyChoice,
		selectedVersion,
		storedChoice,
		versionsToOffer,
		versionsInMode
	} from '$lib/versions/version-choice';
	import { storedCaption } from '$lib/play/caption-choice';
	import { audioFor, pickAudio, storedAudio } from '$lib/play/audio-choice';
	import { handleRadioKey } from '$lib/versions/radio-keys';
	import { askedCopy } from '$lib/versions/served-copy';
	import { versionLabel } from '$lib/versions/version-label';
	import { followPlayed } from '$lib/play/played-episode';
	import {
		computePlayLabel,
		expectedPlayLabel,
		isSingleVideo,
		labelEpisode,
		PLAIN_PLAY
	} from '$lib/detail/play-label';
	import { playAsks } from '$lib/detail/play-asks';
	import { playFailureHeadline, playLabelText } from '$lib/detail/unit-words';
	import { isMusicSubtype } from '$lib/history/resolve';
	import {
		audioKey,
		mergeRow,
		rowFor,
		UNKNOWN_ROW,
		type AvailabilityRow
	} from '$lib/availability/row';
	import { StepsBook } from '$lib/availability/steps-book.svelte';
	import { askSteps } from '$lib/availability/steps-ask';
	import type { StepsAsk } from '$lib/availability/steps';
	import { parseHistoryEpisode, wholeEpisodeCount } from '$lib/play/episode-number';
	import { fallbackTileTitle } from '$lib/play/tile-title';
	import { leftPartWay as keptPartWay, markStarted, movePosition } from '$lib/play/watch-position';
	import { joinResumeRefresh, refreshedResume } from '$lib/detail/resume-refresh';
	import { warmResumeEpisode } from '$lib/detail/resume-warm';
	import { withLookup } from '$lib/detail/lookup-join';
	import { settledWithin } from '$lib/detail/resume-join';
	import { rowSettled } from '$lib/detail/row-wait';
	import { syncWatchedToTrackers } from '$lib/account/push-watched';
	import { accountStore } from '$lib/account/store.svelte';
	import { getEntry } from '$lib/account/entry-api';
	import { trackerCallFailed } from '$lib/account/tracker-failure';
	import { entryNeedsReread, listChanges } from '$lib/account/list-changes';
	import { applyReadOutcome, readEntryWithRetry } from '$lib/account/list-entry-read';
	import { freshBearerFor } from '$lib/account/fresh-bearer';
	import ListEntryEditor from '$lib/components/ListEntryEditor.svelte';
	import type { EntryView } from '$lib/account/types';
	import { createEpisodePageCache, resetEpisodePageCache } from '$lib/detail/episode-page-cache';
	import { downloadDefaultDir as downloadDefaultDirApi } from '$lib/api';
	import DownloadConfirm from '$lib/components/DownloadConfirm.svelte';
	import type { DownloadArgs } from '$lib/api';
	import { buildDownloadArgs, withPageChoice } from '$lib/download/build-args';
	import {
		checkStanding,
		countStillOut,
		listStillOut,
		countUnread
	} from '$lib/download/count-wait';
	import { downloadTop } from '$lib/download/download-top';
	import { noneHere } from '$lib/download/none-here';
	import { CheckWait } from '$lib/download/check-wait.svelte';
	import { startWait } from '$lib/download/start-wait';
	import { downloadQuality } from '$lib/download/download-quality';
	import { decideEpisodeFetchAction, parsePageParam } from '$lib/history/url-deeplink';
	import {
		fetchEpisodePage,
		kitsuPagesForUiPage as kitsuPagesOf
	} from '$lib/detail/episode-page-fetch';
	import { keepFocus } from '$lib/search/keep-focus';
	import { guessedQuery, guessedRowOf } from '$lib/history/guessed-context';
	import { LinkSession } from '$lib/history/link-session.svelte';
	import { appLinkDeps, onHistoryLinked } from '$lib/history/link-deps';
	import LinkShowDialog from '$lib/components/LinkShowDialog.svelte';
	import GuessMark from '$lib/components/GuessMark.svelte';
	import { pageTrail } from '$lib/page-trail';
	import { m } from '$lib/paraglide/messages';

	let detail = $state<KitsuAnimeRef | null>(null);
	let config = $state<Config | null>(null);
	const id = $derived(page.params.id ?? '');
	// The show's own Sub or Dub, read whenever the page turns to a show
	// ($lib/play/audio-choice); a show never chosen on plays the
	// Settings value, which is only the default.
	let chosenAudio = $derived<'sub' | 'dub' | undefined>(storedAudio(id));
	const audio = $derived(chosenAudio ?? playMode(config));
	// What the control shows as picked: nothing while neither a choice
	// nor the settings are known.
	const pickedAudio = $derived(chosenAudio ?? (config ? playMode(config) : null));
	const accent = $derived(id ? accentFor(id) : 'var(--accent-ink)');
	let error = $state<{ headline: string; detail: string | null } | null>(null);

	// True when Kitsu marks this show as a one-video work — used by
	// the CTA derivation (`playLabel`), the play-failure error
	// headline, AND the structural hide of the Episodes section
	// below (a movie's "Episodes" strip would show a single tile,
	// which is pure noise). See lib/detail/play-label.ts.
	const singleVideo = $derived(
		isSingleVideo(detail?.subtype ?? null, detail?.episode_count ?? null, detail?.status ?? null)
	);

	// Availability probe — runs after detail loads, and again when the
	// audio changes. null = no answer yet for this show in this audio /
	// network error (lazy fallback handles the click);
	// true = the provider has at least one candidate; false = the show
	// isn't in the provider's catalog (Kitsu indexes Western animation
	// like "Arcane Season 2" too — the play CTA there is a dead end).
	//
	// It is one field of the provider's row for the show
	// ($lib/availability/row), which every accepted answer writes
	// and which is read for the show and audio on screen: an answer
	// about one audio says nothing about the other. A music title is
	// unavailable in both by this page's own rule, asked or not.
	let availabilityRow = $state<AvailabilityRow | null>(null);
	const rowKey = $derived(audioKey(detail?.id, audio));
	const knownRow = $derived(rowFor(availabilityRow, rowKey));
	const availability = $derived(isMusicSubtype(detail?.subtype ?? null) ? false : knownRow.listed);
	// True once the availability probe settled (result, error, or the
	// music-subtype skip). The prefetch warm waits on it: firing while
	// playableEpisodeCount is still null would treat the cap as
	// unbounded and resolve aired-but-uncatalogued padded tiles.
	let availabilityResolved = $state(false);
	// The lookup's check, out for at most a bound from when it is sent
	// ($lib/history/checked-rows.svelte, its one row the page's lookup).
	// Past the bound Play says it could not check, and a press asks again.
	const lookupCheck = new CheckedRows();
	const LOOKUP = 'lookup';
	onDestroy(() => lookupCheck.end());
	/** Whether the lookup has been out past its bound, and is still. */
	const lookupGivenUp = $derived(lookupCheck.givenUp(LOOKUP));
	// Bumped to ask the lookup again.
	let lookupRun = $state(0);
	// Whether the show's answer is all in: answered, and any reading
	// behind the answer read once more or given up
	// ($lib/detail/availability-lookup). A jump's aim waits for it.
	let availabilitySettled = $state(false);
	// How long the download dialog waits on that answer
	// ($lib/download/check-wait).
	const downloadCheckWait = new CheckWait();
	onDestroy(() => downloadCheckWait.end());
	// How long it waits on a read of Kitsu's list, as long.
	const downloadListWait = new CheckWait();
	onDestroy(() => downloadListWait.end());
	$effect(() => {
		const over = !episodesLoading;
		untrack(() => downloadListWait.settled(over));
	});
	// The current lookup's own verdict, for the warm: null while the
	// question is open or after it failed, never one retained from
	// an earlier lookup — `availability` above keeps an earlier answer
	// in the same audio on failure, for the call to action, and the warm
	// acts only on what this lookup said.
	let warmListed = $state<boolean | null>(null);

	// The provider's availableEpisodes for the chosen candidate, populated
	// alongside availability. This is the authoritative "what's
	// streamable RIGHT NOW" number — Kitsu's episode_count lags real
	// airing for ongoing shows (One Piece: Kitsu 1106, the provider 1161).
	const playableEpisodeCount = $derived(knownRow.count);
	// The copy the viewer chose for the show, if one was: the one the
	// page's plays and downloads name.
	let versionChoice = $state<VersionKind | undefined>(undefined);
	// What the video sources' answer says past the count: runs that play
	// past a gap, runs held back, files that hold several episodes
	// ($lib/availability/episode-offer, the files drawn by
	// $lib/availability/episode-joins). `null` with the switch off.
	// The joins are the numbered copy's: another copy draws none.
	const offered = $derived(joinsInCopy(knownRow.offered, askedCopy(id, audio, versionChoice)));
	const tileNumber = (ep: KitsuEpisode) => ep.number ?? ep.relative_number ?? null;
	// The video sources' wording for a tile past what plays.
	const sourcesOn = flagOn('video_sources');

	// The show's versions, when the provider lists it twice ("Versions
	// of one pick" in docs/title-resolution.md), as the availability
	// answer names them. The version remembered for the show
	// (`versionChoice`, above) is the one every play and download
	// request names; nothing remembered leaves the backend's default
	// (`unnamedCopy`).
	let showVersions = $state<VersionInfo[]>([]);
	// The mode the versions were answered in: what they say of each
	// version's mode is that mode's.
	let versionsMode = $state<'sub' | 'dub'>('sub');
	const offeredVersions = $derived.by(() =>
		versionsToOffer(versionsInMode(showVersions, versionsMode, availabilityMode))
	);
	const shownVersion = $derived(selectedVersion(offeredVersions, versionChoice));
	function chooseVersion(kind: VersionKind) {
		// The version already shown is the one requests play; a click on
		// it changes nothing, and must not re-warm under another key.
		if (kind === shownVersion) return;
		versionChoice = applyChoice(id, kind);
		// The strip re-warms under the chosen version's keys; the
		// version left's warms are for a listing nobody will play.
		if (id) clearBackgroundForOtherVersions(id, versionChoice);
	}
	const onVersionKey = (e: KeyboardEvent, index: number) =>
		handleRadioKey(e, index, offeredVersions.length, (i) => chooseVersion(offeredVersions[i].kind));
	/**
	 * Clicking a cap-gated tile re-asks the provider rather than doing
	 * nothing. The playable count is a snapshot — 24h for an ongoing
	 * show — and the catalogue catches up inside that window, so the
	 * tile can be dead for an episode that became streamable hours
	 * ago.
	 *
	 * It BLOCKS, like every other long action here. `actionBusy`
	 * raises the same overlay a play click does, so there is no window
	 * in which a second tile can be clicked. The route can still change
	 * under it — Back, or a link reached from the keyboard, which the
	 * overlay does not hold — and the context the answer is checked
	 * against says so: another show, a page left, or a navigation
	 * started that leaves it (`navigationClaims`). A cleared count
	 * falls straight through into startPlay, which holds the overlay
	 * up — the caption just changes from checking to the usual play
	 * progress.
	 */
	/**
	 * The audio mode the re-ask asks about. The provider catalogues sub and
	 * dub separately and dub lags, so this is part of the question
	 * rather than a detail of it: the probe sends it, and the context
	 * the answer is checked against is keyed on it: the audio can change
	 * while the answer is out. A click made before the settings are in
	 * waits for them rather than ask with the fallback.
	 */
	const capGateMode = (): 'sub' | 'dub' => audio;
	/**
	 * The context once this page is gone.
	 *
	 * Leaving the route entirely — Back, or any history navigation —
	 * destroys the component but not the promise. The show and the
	 * mode it closed over are unchanged, so a guard that compares only
	 * those sees a perfectly current answer and acts on it: `startPlay`
	 * runs, and its `goto` hauls the user back into playback on a page
	 * they left. Nothing about the question changed; there is simply
	 * nobody left asking.
	 *
	 * Cannot collide with a real context, which always carries `:`
	 * separators between its parts.
	 */
	/**
	 * Which visit to this route the answer belongs to.
	 *
	 * The show and the mode describe the ROW being asked about, and
	 * both come back when the user does. SvelteKit reuses this
	 * component across an A→B→A round trip, so nothing is destroyed
	 * and a click abandoned two navigations ago finds the context it
	 * left behind and acts on it. This advances on every id
	 * transition, so a question can only be answered to the page that
	 * asked it.
	 *
	 * Derived from the route param rather than the loaded detail: the
	 * detail is briefly null on any load, and treating that as a
	 * departure would invalidate a probe nobody navigated away from.
	 *
	 * A derived re-evaluates when read, so an A→B→A trip advances it
	 * only because effects on this page read `id` while it was B; the
	 * awaited flows that compare a captured visit after their await
	 * rely on that.
	 */
	const visit = $derived.by(() => {
		void id;
		return (visitCounter += 1);
	});
	let visitCounter = 0;
	const GONE = 'gone';
	let gone = false;
	onDestroy(() => {
		gone = true;
	});
	/**
	 * A navigation the viewer started. The page stays on screen until
	 * it lands, with the same show and visit, and an action answering
	 * in that window that went on to play would cancel the navigation
	 * they asked for with its own `goto`. Actions that end in a play
	 * claim navigation as they start, and their re-checks carry the
	 * epoch in their context ($lib/navigation/claims).
	 *
	 * Only a navigation that leaves this page counts: another path,
	 * which includes another show, or out of the app. One that changes
	 * only the query — the episode pager, which the overlay covers from
	 * the pointer but not from the keyboard, or a link to the URL on
	 * screen — keeps the show on screen, and the action stays the
	 * viewer's.
	 */
	const navigationClaims = createNavigationClaims();
	beforeNavigate((nav) => navigationClaims.started(nav));
	/** The page's clicks that wait, and the actions that pass them over:
	 *  a click holds the page while the visit is the same, the page is
	 *  still here, no navigation away started and no other click or
	 *  action started since ($lib/navigation/held). */
	const actions = pageActions({
		visit: () => visit,
		gone: () => gone,
		claim: () => navigationClaims.claim()
	});
	/**
	 * Write back what the re-ask learned about the show.
	 *
	 * The lookup replaces the backend's whole cached row, so the page
	 * has to take the whole row too — not just the number the click
	 * was about. A delisted show would otherwise keep every tile
	 * enabled, a shrunken cap would leave tiles enabled above it, and
	 * a special catalogued since page load would stay invisible.
	 *
	 * Nulls mean "the answer did not establish this", so they are
	 * skipped rather than written.
	 */
	/**
	 * Who owns which part of the row while a page-load lookup and a
	 * re-ask are both out. The re-ask wins where it answered — it is
	 * newer and it skipped the cache — but only where it answered:
	 * an unconfirmed count leaves that field open to the lookup.
	 */
	const writeback = createAvailabilityWriteback(() =>
		gone ? GONE : `${visit}:${detail?.id ?? ''}:${capGateMode()}`
	);
	function applyAvailabilityPatch(patch: AvailabilityPatch) {
		// The writeback and the re-ask have both checked that the answer
		// is about the show and audio on screen, so it is stamped with
		// them.
		availabilityRow = mergeRow(availabilityRow, rowKey, patch);
		// A patch that carries the verdict is the current lookup's or a
		// re-ask's that won it — either way the warm's too.
		if (patch.available !== undefined) warmListed = patch.available;
		if (patch.versions !== undefined) {
			// A patch lands only in the context it was asked in — this
			// show, this audio — so the versions are this mode's.
			showVersions = patch.versions;
			versionsMode = capGateMode();
		}
	}
	function applyCapGateRefresh(refresh: CapGateRefresh) {
		// A check again is not the answer a jump waited on: it moves no
		// jump.
		jumpAim = null;
		applyAvailabilityPatch(writeback.refresh(refresh));
		// The re-probe paid for a listing: the resume row is read again.
		resumeRefresh.again();
	}
	/** What the page owns for a recheck of `episode` that did not clear
	 *  it ($lib/detail/recheck-outcome). */
	const recheckPage = (episode: number) => ({
		letGo: () => {
			actionBusy = false;
			actionProgress = null;
		},
		tellFailed: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() }),
		tellStillGated: () =>
			toastStore.push({
				kind: 'info',
				message: stillHeldNotice(
					sourcesOn,
					episode,
					joinStartingAt(episode, offered)?.last,
					singleVideo
				)
			}),
		writeBack: applyCapGateRefresh
	});
	const capGate = createCapGateProbe({
		probe: async (signal) => {
			const d = detail;
			if (!d) return null;
			const r = await checkAvailability(
				{
					title: d.canonical_title,
					mode: capGateMode(),
					alt_titles: altTitlesFromKitsu(d),
					episode_count: d.episode_count ?? undefined,
					year: yearFromKitsuRef(d) ?? undefined,
					kitsu_id: d.id,
					subtype: d.subtype ?? undefined,
					status: d.status ?? undefined,
					background: false,
					// Without this the lookup answers from the very row
					// being questioned and never reaches the provider.
					bypass_cache: true
				},
				{ signal }
			);
			// The whole row, not one field of it — an unsettled answer
			// as none, a refusal by name as the show unavailable. The
			// controller decides which parts of a fresh answer are safe
			// to write back.
			return capGateAnswerFrom(r);
		},
		currentContext: () =>
			gone ? GONE : `${visit}:${navigationClaims.epoch}:${detail?.id ?? ''}:${capGateMode()}`,
		onCleared: (episode, _count, refresh) => {
			applyCapGateRefresh(refresh);
			// Overlay stays up; startPlay owns it from here.
			void startPlay(episode);
		},
		// In the order $lib/detail/recheck-outcome sets.
		onStillGated: (episode, refresh) => recheckStillGated(refresh, recheckPage(episode)),
		onFailed: (episode, refresh) => recheckFailed(refresh, recheckPage(episode)),
		// The user is on another show now. Let the page go, say
		// nothing — a message here would be about a title they left.
		onSuperseded: () => {
			actionBusy = false;
			actionProgress = null;
		}
	});

	// What a recheck is about, as a value: when it changes under an
	// in-flight recheck (another show on this route, another mode),
	// the recheck's answer would be discarded, so its probe is stopped
	// rather than left holding a limiter slot.
	// The visit, not the loaded detail, which is briefly null on any
	// load: a recheck nobody navigated away from must not be stopped.
	const capGateKey = $derived(`${visit}:${capGateMode()}`);
	$effect(() => {
		void capGateKey;
		return () => capGate.supersede();
	});

	/**
	 * Tile click for an episode the schedule calls unaired: refresh the
	 * schedule and the episode's page past their caches, then treat the
	 * episode as the fresh answer says ($lib/detail/unaired-click).
	 */
	function onUnairedEpisode(n: number) {
		return settingsPress.run(chosenAudio !== undefined, () => unairedPressed(n));
	}
	async function unairedPressed(n: number) {
		await runUnairedClick({
			show: id ?? null,
			episode: n,
			kitsuPageSize: KITSU_PAGE_SIZE,
			caption: m.detail_ep_unaired_recheck_busy(),
			isBusy: () => actionBusy,
			hold: (caption) => {
				actionBusy = true;
				actions.started();
				actionProgress = caption;
			},
			heldCaption: () => actionProgress,
			release: () => {
				actionBusy = false;
				actionProgress = null;
			},
			fetch: (show, page) =>
				Promise.all([
					airingGet(show, { refresh: true }),
					kitsuEpisodes(show, page, { refresh: true })
				]),
			apply: ([schedule, eps], page) => {
				airingSchedule = schedule;
				kitsuPageCache.set(page, eps);
			},
			isAired: () => !epAirState(n, airing).unaired,
			beyondPlayable: () => beyondOffered(n, playableEpisodeCount, offered),
			currentContext: () => (gone ? GONE : `${visit}:${navigationClaims.epoch}:${id ?? ''}`),
			// Both presses settle their own throws and never reject
			// ($lib/play/settings-press).
			play: () => void onPickEpisode(n),
			recheckProvider: () => void onRecheckEpisode(n),
			notifyStillUnaired: () =>
				toastStore.push({ kind: 'info', message: m.detail_ep_unaired_still() }),
			notifyFailed: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() })
		});
	}

	/** Tile click for an episode the cap is currently hiding. */
	function onRecheckEpisode(n: number) {
		return settingsPress.run(chosenAudio !== undefined, () => recheckPressed(n));
	}
	function recheckPressed(n: number) {
		recheckEpisode(n, {
			isBusy: () => actionBusy,
			hold: () => {
				actionBusy = true;
				actions.started();
				actionProgress = m.detail_ep_recheck_busy();
			},
			request: (episode) => capGate.request(episode),
			release: () => {
				actionBusy = false;
				actionProgress = null;
			},
			failed: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() })
		});
	}

	// Non-integer episode tags the provider has streamable (recap /
	// special episodes — e.g. ["1061.5"] for One Piece). Spliced
	// into the episode strip at their numeric position so the user
	// can navigate to them. Empty when the show has no extras.
	const extraEpisodes = $derived(knownRow.extraEpisodes);

	// The cap used for: resume button (defaultEpisode), Download All
	// total, Download range max, episode-list tile count. Prefers
	// the provider's count; falls back to Kitsu's announced total when
	// the provider isn't known yet (cold cache); null when neither is
	// known and the surface should treat the cap as unbounded.
	const episodeCap = $derived(playableEpisodeCount ?? detail?.episode_count ?? null);

	// Most-recent history entry (if any) whose provider show_id maps
	// to this Kitsu id, via the reverse cache stamped by every
	// successful play. When set, the primary CTA names where it goes on,
	// "Continue · Episode N+1", as the backend answers it from
	// resumeEntry.ep_no; read and none, it reads "Play episode 1".
	let resumeEntry = $state<HistoryEntry | null>(null);
	// Whether the show's resume row has been read: until it is, no row is
	// not yet no history.
	let resumeRead = $state(false);
	// The backend's watch-order answer for the show ($lib/watch-order/loader).
	let watchOrderData = $state<ShowAnswer | null>(null);
	// The franchise walk's first hop, when it came with the details:
	// what the page holds room for while the walk runs
	// ($lib/watch-order/arrival).
	let watchOrderHop = $state<FirstHop | null>(null);
	// The strip's walk and its read again after a history link
	// ($lib/watch-order/strip-reads), on the shown visit's reads. A read
	// again that fails, or could not read the history, keeps what is
	// drawn ($lib/watch-order/loader `rereadAnswer`).
	const strip = stripReads<ShowAnswer>({
		current: () => (watchOrderData?.view ? watchOrderData : null),
		reread: () =>
			showReads
				.keep(visitRead((signal) => watchOrderSources.show(id, signal), showReads.signal))
				.then(rereadAnswer),
		// Whatever the strip draws is what the session remembers for the
		// show of the visit it belongs to (`key`), a link's re-read
		// included, so a later visit's first frame draws the rows the link
		// wrote ($lib/watch-order/session-memo).
		show: (d, key) => (watchOrderData = settledAnswer(key ?? id, d))
	});
	// Only the latest resume lookup started answers ($lib/detail/resume-lookup).
	const resumeLookups = latestLookup();
	/** The resume row of `showId`, read under its visit `reads`
	 *  ($lib/detail/resume-lookup). */
	function readShowResume(showId: string, reads: Visit, detailServed: Promise<unknown>) {
		readResume({
			kitsuId: showId,
			reads,
			latest: resumeLookups(),
			lookup: historyByKitsu,
			detailServed,
			showing: () => id,
			apply: (h) => {
				resumeEntry = h;
				resumeRefresh.row(h);
			},
			settled: () => (resumeRead = true)
		});
	}

	// Episode list — fetched in parallel with the detail. Holds the
	// CURRENT page only (not concatenated) so a 500-episode show doesn't
	// produce a 500-tile vertical wall. Pagination replaces these.
	//
	// Two page sizes exist:
	//   UI_PAGE_SIZE  — visible tile count per UI page. ~3 rows × 4 cols
	//                   on widescreen, 4 × 3 on the narrower body width.
	//                   Smaller than the Kitsu cap so the row count feels
	//                   contained instead of running past the fold.
	//   KITSU_PAGE_SIZE — Kitsu's hard `page[limit]` cap. Backend fetches
	//                   come in multiples of this; the UI window slices
	//                   into them.
	// One UI page therefore maps to 1 or 2 Kitsu pages, kept in an
	// in-memory cache (kitsuPageCache) so prev/next is instant after
	// the first hop. Adjacent UI pages are prefetched after every load.
	// `rawWindowed` holds the unpadded Kitsu rows for the current
	// page; the rendered `episodes` view (declared after the airing
	// state it depends on) pads it reactively.
	let rawWindowed = $state<KitsuEpisode[] | null>(null);
	let episodesError = $state<string | null>(null);
	let episodesPage = $state(1);
	let episodesLoading = $state(false);
	let jumpInput = $state('');
	// Episode tile to scroll-to + briefly highlight after a Jump-to-ep
	// submit. Mirrors the prior Continue Watching deep-link behaviour.
	// Cleared on a 3.2s timeout once the tile is on screen so the
	// accent ring isn't permanent.
	let highlightEp = $state<number | null>(null);
	// The episodes heading takes focus the note's Try again held when it
	// leaves as the episodes land, instead of the page body.
	let episodesHeading = $state<HTMLElement | null>(null);
	const keepEpisodesFocus = (node: HTMLElement) => keepFocus(node, () => episodesHeading);
	// What the grid's status region says: each failed read, a failed
	// Try again included ($lib/detail/episodes-status).
	const episodesSaid = $derived(
		episodesStatus({ loading: episodesLoading, failed: episodesError !== null })
	);
	const UI_PAGE_SIZE = GRID_PAGE_SIZE;
	const KITSU_PAGE_SIZE = 20;
	// Per-show — gets reset in the id-change effect below so a
	// /anime/A → /anime/B navigation doesn't serve A's cached page 1
	// thumbnails for the first paint of B. See lib/detail/episode-page-cache.
	const kitsuPageCache = createEpisodePageCache();

	// Airing schedule (AniList via the backend) for non-finished shows:
	// tiles past `airing.aired` render greyed instead of inviting a
	// doomed source resolution. null = unknown → every tile stays
	// interactive (epAirState never gates on unknown), so a failed
	// fetch degrades to today's behavior.
	let airingSchedule = $state<AiringStatus | null>(null);
	// How far the grid renders tiles: with airing data present the
	// grid extends past the provider's playable count to the announced
	// total, so a season the provider hasn't fully listed still shows its
	// unaired tail as greyed dated tiles. It reaches as well the episodes
	// the answer holds back, which exist and cannot be played now, so
	// they are drawn dimmed past the playable count rather than not at
	// all, and the runs that play past a gap, which the catalogue may not
	// list yet. Actions keep `episodeCap`.
	const stripCap = $derived(
		heldCap(
			// The schedule as read: the aired floor moves its count, never
			// whether it has one, which is all the cap reads of it; and the
			// floor reads the cap.
			displayCap(
				playableTop(playableEpisodeCount, offered),
				detail?.episode_count ?? null,
				airingSchedule
			),
			knownRow.heldUpto
		)
	);

	// The schedule can map to a different entry than this one (a
	// premiere split off as its own finished entry), so the episode
	// rows' own air dates are a floor under its aired count — every
	// gate below reads this, never the schedule alone.
	const airing = $derived(
		withAiredFloor(
			airingSchedule,
			datedAired(pagesByNumber({ read: kitsuPageCache, cap: stripCap }), Date.now())
		)
	);
	// True once the airing question is answered for this show — fetched,
	// failed (stays unknown/ungated), or skipped for finished shows. The
	// prefetch warm waits on it so it can't race ahead of the schedule
	// and burn scraper slots on unaired episodes.
	let airingResolved = $state(false);
	$effect(() => {
		const currentId = id;
		const status = detail?.status;
		airingSchedule = null;
		airingResolved = false;
		if (!currentId || !status) return;
		if (!asksAiring(status)) {
			airingResolved = true;
			return;
		}
		// Asked again for another show or status: the read before is
		// cancelled, and nothing of it is applied ($lib/navigation/visit).
		const reads = beginVisit();
		void reads
			.keep(airingGet(currentId, { signal: reads.signal }))
			.then((a) => {
				airingSchedule = a;
			})
			.catch(() => {
				/* unknown airing data → tiles stay ungated */
			})
			.finally(() => {
				airingResolved = true;
			});
		return reads.end;
	});

	// In-flight beat between mount and the airing answer: tiles and
	// the primary actions stay inert so a quick click can't race the
	// schedule. Resolved-unknown stays ungated.
	const airingIsPending = $derived(airingPending(airingResolved, detail?.status));

	// CTA area render state. 'ready' includes the settled-but-unknown
	// verdict (probe errored, e.g. throttled provider searches) — the
	// old availability===null skeleton had no retry and pulsed forever
	// when the first probe hit a rate limit; the lazy click path
	// surfaces the real error instead.
	const cta = $derived(ctaState(availabilityResolved, availability));

	// What the cache says about the other audio while the notice that
	// replaces Play is up: it names the other audio when that has the
	// title ($lib/detail/unavailable-copy). Re-asked when the title or
	// the audio changes; a late answer to an old question is dropped.
	let noticeOtherAudio = $state<OtherAudio>(null);
	// Whether `availability`'s verdict is the provider refusing the
	// title by name: written with the verdict, by whoever owns it
	// ($lib/detail/availability-writeback).
	const availabilityRefused = $derived(knownRow.refused);
	// A music title is unavailable in both audios by this page's own
	// rule, so it never names the other one, whatever the cache holds.
	$effect(() => {
		const q = { kitsuId: id, mode: availabilityMode };
		const asks = asksOtherAudio({
			unavailable: cta === 'unavailable',
			music: isMusicSubtype(detail?.subtype ?? null),
			refused: availabilityRefused
		});
		noticeOtherAudio = null;
		if (!asks) return;
		return watchOtherAudio(q, (answer) => (noticeOtherAudio = answer));
	});

	/** Padded view of `rawWindowed` for the current page — the same
	 *  reactive shape as the play page's strip. Re-runs when the raw
	 *  fetch lands OR the caps/extras/airing land, so a page fetched
	 *  before availability or the airing schedule resolves still gets
	 *  its placeholder and greyed-unaired tiles: placeholders fill
	 *  episode numbers the provider has but Kitsu doesn't (One Piece:
	 *  Kitsu stops at 1106, the provider has 1161) plus the announced
	 *  unaired tail, and non-integer extras ("1061.5" recaps) splice
	 *  in — `String(number)` round-trips those to the provider fine. */
	const episodes: KitsuEpisode[] | null = $derived.by(() =>
		rawWindowed === null
			? null
			: stripRows(rawWindowed, {
					read: kitsuPageCache,
					page: episodesPage,
					pageSize: UI_PAGE_SIZE,
					cap: stripCap,
					extras: () => extraEpisodes
				})
	);

	// What the pager reads: the pages of Kitsu's list read so far, how far
	// the grid draws without them (stripCap, not the action cap, so it
	// reaches the greyed unaired pages), and how far the show is out while
	// it is on air ($lib/detail/episode-pager).
	const pagerList = $derived<PagerList>({
		read: kitsuPageCache,
		cap: stripCap,
		out: asksAiring(detail?.status)
			? (airing?.aired ??
				datedAired(pagesByNumber({ read: kitsuPageCache, cap: stripCap }), Date.now()))
			: null,
		pageSize: UI_PAGE_SIZE,
		kitsuPageSize: KITSU_PAGE_SIZE,
		tileOf: (n) => tileOf(n, offered)
	});
	const totalEpisodePages = $derived(episodePages(pagerList));
	const morePages = $derived(totalEpisodePages !== 1);
	// Number of episodes Kitsu lists for this show, when the grid is on
	// its one page and the list is known to end there
	// ($lib/detail/listed-episodes). Different from
	// `detail.episode_count` (the announced total).
	const knownAvailableEpisodes = $derived(
		listedEpisodes({ rows: episodesPage === 1 && !morePages ? rawWindowed : null, cap: stripCap })
	);
	const epStart = $derived((episodesPage - 1) * UI_PAGE_SIZE + 1);
	// Whole episodes only: the recaps beside them are not in the run.
	const pageWhole = $derived(episodes ? wholeEpisodeCount(episodes) : 0);
	const epEnd = $derived(wholeNumbers(episodes ?? []).at(-1) ?? epStart);
	// The last episode the page knows of, by the count or by the list. The
	// announced total is not named once either goes past it: how far the
	// list goes is known only as it is read.
	const lastSeen = $derived(lastKnown(pagerList));
	const namedTotal = $derived(namedTotalOf(detail?.episode_count, lastSeen));
	const jumpMax = $derived(jumpMaxOf(detail?.episode_count, lastSeen));
	const pageFull = $derived(pageWhole === UI_PAGE_SIZE);
	const nextPage = $derived(pageAfter(pagerList, episodesPage, pageFull));
	const pagerThere = $derived(pageFull || nextPage !== null || episodesPage > 1);

	// Bounded for any page ($lib/detail/episode-page-fetch).
	const kitsuPagesForUiPage = (uiPage: number) =>
		kitsuPagesOf(uiPage, UI_PAGE_SIZE, KITSU_PAGE_SIZE);

	// The reads the page makes once, whichever show it shows, ended
	// when the page goes; and the reads of the show it shows, ended when
	// the viewer moves to another show or leaves. Each read holds an API
	// connection until it answers, so a read nobody will look at is
	// cancelled, and its answer, or its failure, never reaches the page
	// ($lib/navigation/visit). A refill landing after the show's visit
	// is not fetched either ($lib/refill/refill).
	const pageReads = beginVisit();
	onDestroy(pageReads.end);
	let showReads: Visit = beginVisit();

	// `until`: what cancels the read as well, while it is out.
	async function getKitsuPage(p: number, until?: AbortSignal): Promise<KitsuEpisode[]> {
		if (!id) return [];
		const cached = kitsuPageCache.get(p);
		if (cached) return cached;
		const ask = (signal: AbortSignal) =>
			kitsuEpisodes(id, p, {
				signal,
				// Thumbnails AniList's pacing held back, filled in once
				// they land.
				onRefill: (filled) => {
					refillEpisodes(kitsuPageCache, p, filled, rawWindowed);
				}
			});
		// Reactive, as the grid draws rows straight from the cache too, and
		// a refill sets their thumbnails in place.
		const eps: KitsuEpisode[] = $state(
			await (until ? readUntil(showReads, until, ask) : ask(showReads.signal))
		);
		kitsuPageCache.set(p, eps);
		return eps;
	}

	// The reads of Kitsu's list past the page's own, for the episodes those
	// miss ($lib/detail/beyond-page). They fill the grid and the pager as
	// they land, and one that fails says nothing. The source's count says
	// which are needed, so they wait for its answer as long as Play does.
	const countAwaited = $derived(!availabilityResolved && !availabilitySettled && !lookupGivenUp);
	const beyondPage = $derived(countAwaited ? null : pageBeyond(pagerList, episodesPage));
	const beyondReads = new BeyondReads(() => beyondPage, getKitsuPage);
	// A jump looks for an episode past the ones known first
	// ($lib/detail/jump-look).
	const jumpLook = new JumpLook(() => pagerList, getKitsuPage);
	let jumpBox = $state<HTMLInputElement | null>(null);
	let jumpLooking = $state(false);
	/** The viewer's own doing ends a look. A page that turns for an earlier
	 *  jump leaves it be. */
	function dropLook() {
		jumpLook.end();
		jumpLooking = false;
	}
	onDestroy(() => {
		beyondReads.end();
		jumpLook.end();
	});
	$effect(() => {
		if (beyondPage !== null) untrack(() => beyondReads.again());
	});

	// One read of the grid's page; its order of things is
	// $lib/detail/episode-page-fetch's, and this is where its outcome
	// goes. It lands the grid on the page it asked for, failed or not: a
	// failure shows what Kitsu did answer and that page's playable
	// episodes under the note, and is asked for again only by the viewer
	// (`retryEpisodes`, or coming back to it). A show left meanwhile gets
	// nothing, not even a failure.
	async function fetchEpisodesPage(p: number) {
		if (!id) return;
		beyondReads.end();
		await fetchEpisodePage(p, {
			uiPageSize: UI_PAGE_SIZE,
			kitsuPageSize: KITSU_PAGE_SIZE,
			visit: showReads,
			readKitsuPage: getKitsuPage,
			episodeNumber: (ep) => ep.number ?? ep.relative_number ?? -1,
			setLoading: (loading) => (episodesLoading = loading),
			land: (landing) => {
				rawWindowed = landing.rows;
				episodesPage = landing.page;
				episodesError = landing.failed
					? describedOr(
							'show page: a failed episode page could not be worded',
							describeError,
							landing.reason
						)
					: null;
			},
			// A read that threw before it landed lands as a failed read
			// does, on the page it asked for with no rows: the grid is
			// not left off its page, where the effect would ask again.
			failed: (thrown) => {
				rawWindowed = [];
				episodesPage = Math.max(1, p);
				episodesError = describeError(thrown);
			},
			// The reads past the page settle their own throws and never
			// reject ($lib/detail/beyond-reads).
			warm: (landed) => void beyondReads.open(prefetchAdjacent(landed))
		});
	}

	/** The note's Try again: the page the grid landed on, asked again. */
	function retryEpisodes() {
		if (episodesLoading) return;
		void fetchEpisodesPage(episodesPage);
	}

	// Warm the cache for ±1 UI pages so prev/next feels instant. Quietly
	// swallows failures — the user-driven path surfaces errors itself.
	function prefetchAdjacent(uiPage: number): Promise<unknown> {
		const cap = totalEpisodePages;
		const targets: number[] = [];
		if (cap === null || uiPage + 1 <= cap) targets.push(uiPage + 1);
		if (uiPage - 1 >= 1) targets.push(uiPage - 1);
		const pages = targets.flatMap(kitsuPagesForUiPage).filter((k) => !kitsuPageCache.has(k));
		return Promise.allSettled(pages.map((k) => getKitsuPage(k)));
	}

	// The page last put in the address here, and the one last read from it: a
	// change to any other is the viewer opening the show again
	// ($lib/detail/page-turn).
	const pageVisits = new PageVisits();
	/** Turns the grid to page `p`, unless it is on it already: the page
	 *  drawn, or for a jump's re-aim the page asked for, which a turn
	 *  still loading has moved past the page drawn ($lib/detail/page-turn). */
	function gotoPage(p: number, against: 'drawn' | 'asked' = 'drawn') {
		const turn = pageTurn(
			p,
			{
				against,
				drawn: episodesPage,
				asked: () => parsePageParam(page.url.searchParams, UI_PAGE_SIZE)
			},
			page.url.searchParams.entries()
		);
		if (turn === null) return;
		// Drive the URL — the `?page=` change wakes the $effect above,
		// which calls fetchEpisodesPage. Calling fetchEpisodesPage
		// directly here would race the effect: the effect re-runs on
		// the resulting `episodesPage` write, sees the URL still on
		// page 1, and immediately fetches page 1 again — which lands
		// just after the page-2 tiles finish their entrance animation,
		// so the UI snaps back to page 1.
		pageVisits.turned(turn.page);
		// goto target IS resolve()-produced; the rule pattern-matches a
		// literal `goto(resolve(...))` call and trips on the template
		// literal that interpolates resolve() with the query string.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(`${resolve('/anime/[id]', { id })}?${turn.query}`, {
			replaceState: true,
			keepFocus: true,
			noScroll: true
		});
	}

	function jumpToEpisode(event: SubmitEvent) {
		event.preventDefault();
		if (!jumpBox) return;
		void pressJump({
			box: jumpBox,
			text: jumpInput,
			lastSeen,
			look: jumpLook,
			setLooking: (looking) => (jumpLooking = looking),
			drawn: tick,
			turnTo: turnToJump
		});
	}
	/** Turn to the jump's episode `n`, which the box took. */
	function turnToJump(n: number) {
		// The page of the tile that stands for the episode, a joined file's
		// first, or the last one there is before it.
		const target = jumpPage(pagerList, pageOf(pagerList, n));
		// Set highlightEp first so the effect that watches it picks up the
		// target. If the page changes, the effect re-runs once the new
		// `episodes` array lands; if we're already on the right page, the
		// effect runs on the next microtask.
		highlightEp = n;
		// Only an answer still out can move the episode's tile
		// ($lib/availability/jump-aim `jumpAimOf`).
		jumpAim = jumpAimOf(n, target, availabilitySettled);
		jumpAimKey = rowKey;
		// While a page loads, the one asked for is what the grid lands on
		// ($lib/detail/page-turn `turnMeasure`).
		gotoPage(target, turnMeasure(episodesLoading));
		jumpInput = '';
	}

	// Scroll-to + highlight pulse for the target episode tile. Watches
	// `highlightEp` AND `episodes` so the effect re-runs after the page's
	// fetch completes — that's when the matching <li data-ep-num=…> tile
	// is actually in the DOM. The 3.2s clear timer only starts on the
	// run that successfully finds the tile.
	// The tile the jump's episode stands on: a joined file's first, once
	// the show's answer says so.
	const highlightTile = $derived(highlightEp === null ? null : tileOf(highlightEp, offered));
	// The page the last jump turned to, for its episode: an answer that
	// lands later and puts the episode's tile on another page turns the
	// grid there ($lib/availability/jump-aim). The grid moves only by
	// the viewer's hand, and the pager's arrows drop the aim.
	// It waits for the show's answer while none is in; once one is in, a
	// later one (the other audio, a check again) moves nothing. The aim
	// belongs to the audio it was made in: picking the other one with an
	// answer in drops it, and with none in yet it waits on the new one.
	// While the audio's row holds no answer it waits where it is; once
	// the lookup is over without one (it failed, or established
	// nothing) it turns to where the drawn grid puts the episode, and
	// ends.
	let jumpAim = $state<JumpAim | null>(null);
	let jumpAimKey: string | null = null;
	$effect(() => {
		const aim = jumpAim;
		if (aim === null) return;
		const key = rowKey;
		const tilePage = followPage(pagerList, aim.episode, aim.page);
		const known = knownRow !== UNKNOWN_ROW;
		const settled = availabilitySettled;
		untrack(() => {
			// This runs ahead of the lookup's own reset, so an answer for
			// the audio left behind still reads as in. The reset ends an
			// answered aim too; reading it here keeps the rule from
			// hanging on the order of the two effects.
			const next = followAim({
				aim,
				aimKey: jumpAimKey,
				key,
				answered: availabilityResolved,
				tilePage,
				onPage: null,
				known,
				settled
			});
			jumpAimKey = next.aimKey;
			if (next.turnTo !== null) gotoPage(next.turnTo, 'asked');
			if (next.aim !== aim) jumpAim = next.aim;
		});
	});
	/** The pager's arrows: the viewer browses, and a jump's aim ends. */
	function browseTo(to: number | null) {
		jumpAim = null;
		dropLook();
		if (to !== null) gotoPage(to);
	}
	$effect(() => {
		const target = highlightEp;
		const tile = highlightTile;
		if (target === null || tile === null) return;
		// Track `episodes` reactively so we re-run after the right page
		// loads. Without this, jumping to an episode on a different
		// page would scroll once before the data lands.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		episodes;

		// An episode a joined file holds is spotlighted on the file's tile.
		return spotlightEpisode(tile, () => {
			if (highlightEp === target) highlightEp = null;
		});
	});

	let configError = $state<string | null>(null);

	// The mode as a value rather than as "whatever `config` currently
	// is". Settings resolving from null to `sub` leaves the answer
	// unchanged, and a derived that compares equal does not wake its
	// dependents — so the common case costs one lookup, not two
	// identical ones against a source that rate-limits.
	const availabilityMode = $derived(audio);

	// Availability against the provider. Result gates the Play + Download
	// CTAs so titles outside the catalogue (Western animation, etc.)
	// get a calm notice instead of a click → error overlay (one that
	// names the other audio when the cache has the title there, never
	// for a music title — see $lib/detail/unavailable-copy), and its episode count caps the tiles.
	//
	// Its own effect, reading the mode directly, because the mode can
	// change after the page lands: a show with no audio of its own
	// waits on the settings, which resolve late, so its first lookup
	// goes out with the fallback `sub`; and a pick on the page changes
	// it too. A sub count says nothing about the dub catalogue. Reading the mode inside the
	// load callback made it invisible to the effect, so nothing
	// reissued the question and the page kept no cap at all — every
	// aired dub tile playable until the user navigated. The play route already worked this way.
	//
	// Network errors leave availability null — the lazy click-failure
	// path then handles it.
	$effect(() => {
		const d = detail;
		const mode = availabilityMode;
		void lookupRun;
		if (!d || isMusicSubtype(d.subtype)) return;
		// Untracked below the two reads above: opening the writeback
		// ticket reads the context, the context reads `config`, and that
		// would put the effect back on `config`'s identity instead of on
		// the mode it resolves to.
		const cancel = untrack(() =>
			startAvailabilityLookup(
				{
					title: d.canonical_title,
					altTitles: altTitlesFromKitsu(d),
					episodeCount: d.episode_count ?? undefined,
					year: yearFromKitsuRef(d) ?? undefined,
					kitsuId: d.id,
					status: d.status ?? undefined,
					subtype: d.subtype ?? undefined
				},
				mode,
				{
					check: checkAvailability,
					begin: () => writeback.begin(),
					apply: applyAvailabilityPatch,
					setSettled: (s) => {
						availabilitySettled = s;
						downloadCheckWait.settled(s);
					},
					setResolved: (r) => {
						// A lookup given way to another (the other audio) after
						// it answered ends the jump that waited on it.
						if (!r && availabilityResolved) jumpAim = null;
						availabilityResolved = r;
						if (r) lookupCheck.mark(LOOKUP);
						else lookupCheck.forget(LOOKUP);
						if (r) resumeRefresh.resolved();
						else resumeRefresh.unresolved();
					},
					setListed: (l) => (warmListed = l),
					// Bounded from its sending, as a Continue card's check is.
					onSent: () => {
						lookupCheck.start(LOOKUP);
						downloadCheckWait.sent();
					}
				}
			)
		);
		return () => {
			cancel();
			lookupCheck.forget(LOOKUP);
		};
	});

	// The resume row read again once the lookup answered: it paid for
	// the listing that can put the row's numbering right.
	// The warms whose answer has asked the resume row to be read again.
	const warmsAnswered = new WeakSet<Promise<unknown>>();
	/** How long a click waits on what Play goes on from: the resume row's
	 *  first read or a read of it again, and the lookup it is read with. */
	const RESUME_WAIT_MS = 15_000;
	// Once the row has arrived and the lookup has answered, in either
	// order.
	const resumeRefresh = joinResumeRefresh((entry) => readResumeAgain(entry));
	async function readResumeAgain(entry: HistoryEntry) {
		const showId = id;
		if (!showId) return;
		const atVisit = visit;
		const reads = showReads;
		// No measured cap means no listing stood behind the lookup. The
		// warm comes after the row is read, so only for a page still on
		// this visit: a viewer who left meanwhile has had the show's
		// plays released ($lib/play/show-release).
		const warm =
			playableEpisodeCount === null && detail
				? (ep: number) => (!gone && visit === atVisit ? warmResume(ep, showId) : Promise.resolve())
				: undefined;
		const next = await reads.keep(
			refreshedResume(
				entry,
				showId,
				(rowId) => historyNumber(rowId, { signal: reads.signal }),
				(k, f, t) => movePosition(k, f, t),
				warm
			)
		);
		// The row the refresh read, still the page's: compared by value,
		// since the page keeps its own copy of the row.
		const same = resumeEntry?.id === entry.id && resumeEntry?.ep_no === entry.ep_no;
		if (next && id === showId && same) {
			resumeEntry = next;
			// The next lookup's refresh reads again against this row.
			resumeRefresh.row(next);
		}
	}

	// Whether the row was read before the settings were in, its episode
	// left unwarmed.
	let resumeUnwarmed = false;
	// A resolve of the resume episode that records no watch.
	// `showId` is the show the row was read for, which the play cache
	// is keyed and cleared by.
	function warmResume(ep: number, showId: string) {
		// In the audio Play goes on in, which can be Settings' to say:
		// before they are in, the row is read again once they are.
		if (chosenAudio === undefined && !settingsPress.settled) {
			resumeUnwarmed = true;
			return Promise.resolve();
		}
		const d = detail;
		const title = playTitle();
		if (!d || !title) return Promise.resolve();
		const mode = audio;
		// The version a click on the row would play: its warm puts that
		// copy's numbering right and keeps its stream under the key the
		// click reads.
		const version = versionChoice;
		const args = playArgsFor({
			title,
			episode: ep,
			mode,
			show: d,
			kitsuId: d.id,
			version,
			caption: storedCaption(d.id, mode)
		});
		return warmResumeEpisode({ showId, episode: ep, mode, version }, args, playStream);
	}

	/** The audio is known: the settings are in, or could not be read, or
	 *  the viewer picked one. The row left unwarmed is read again. An
	 *  audio that turned has its lookup out by then, which reads the row
	 *  when it answers. */
	async function warmOnceAudioKnown() {
		await tick();
		if (resumeUnwarmed) resumeRefresh.again();
		resumeUnwarmed = false;
	}

	// Synopsis collapse/expand. Default collapsed (long synopses are
	// dominant otherwise); expands on user request.
	let synopsisExpanded = $state(false);

	// Similar titles strip (below the body). Searches Kitsu by the first
	// 1-2 words of the canonical_title and filters out the current anime.
	// Cheap and effective for franchise neighbours; richer
	// recommendations come once AniList wires up (M3+).
	let similar = $state<KitsuAnimeRef[] | null>(null);

	// Inline status banner for an action that reports something without
	// navigating — a refused probe, a title the catalogue does not carry.
	// Kept tight; not a modal.
	let actionNotice = $state<string | null>(null);
	/** Separate state from `actionNotice` so the inline status banner
	 *  (used for transient hints like "downloads land later") doesn't
	 *  share a slot with hard play-call failures. The failure shows in
	 *  a fixed-position overlay regardless of scroll. */
	let playFailure = $state<{ episode: number; message: string } | null>(null);
	// A play of an episode with no dub, with the video sources on: told
	// so, with one click to the subtitles ($lib/play/no-dub).
	let noDubOffer = $state<{ episode: number; place: number | undefined } | null>(null);
	// True while a play request is in flight. Buttons
	// disable themselves to keep the user from double-clicking into a second resolve
	// into a stack of concurrent spawns.
	let actionBusy = $state(false);
	// A click waiting on the settings, or on what Play goes on from.
	let resumeWaiting = $state(false);
	/** Play and the tiles, pressed before the settings are in, on a show
	 *  with no Sub or Dub of its own: they play in the Settings default,
	 *  so they wait for it ($lib/play/settings-press). Change, which
	 *  names the episode Play names, waits the same way. */
	const settingsPress = createSettingsPress({
		busy: () => actionBusy || resumeWaiting,
		hold: (busy) => (resumeWaiting = busy),
		claim: claimVisit,
		gaveUp: () => toastStore.push({ kind: 'error', message: m.settings_load_failed() })
	});
	/** Whether an action starting now still belongs to this visit: a
	 *  navigation away started since leaves it behind too. */
	function claimVisit(): () => boolean {
		const atVisit = visit;
		const here = navigationClaims.claim();
		return () => visit === atVisit && !gone && here();
	}
	let actionProgress = $state<string | null>(null);

	// The show's live list entry, folded from EVERY connected tracker so the
	// editor opens on the real status/progress (the deviation safety) and the
	// action-row button reflects it. A Save fans out to ALL connected trackers
	// (see ListEntryEditor → set-entry), so we must seed from all of them too:
	// reading only one provider that lacks the title would seed Add/Planning/0
	// and let a Save clobber another tracker that already has progress.
	// pickSeedEntry keeps the furthest-along entry. Reloaded when the show id
	// or the connected set changes.
	let listEntry = $state<EntryView | null>(null);
	// True while the providers' live entries are being read. The editor stays
	// disabled in this window so a Save can't fire against a not-yet-known
	// entry (which would seed Planning/0 and overwrite the real status).
	let listEntryLoading = $state(false);
	// True when the read couldn't establish the real tracker state (a bearer
	// couldn't be refreshed, or a getEntry threw). A null listEntry then means
	// "unknown", not "not on the list", so the editor stays disabled rather
	// than offering an Add that could overwrite an existing entry. Any single
	// provider failing trips this — a partial read could miss the very tracker
	// whose progress a Save would otherwise clobber.
	let listEntryError = $state(false);
	// Why the control is disabled, when the read ended on something worth
	// saying: the tracker's rate limit and the wait it asked for. Null for
	// a plain failure, which disables the control as before.
	let listEntryNotice = $state<string | null>(null);
	// Bumped on every read so a newer read (navigation or a post-write
	// reconcile) supersedes any in-flight one — including one waiting
	// out a retry, which checks the sequence again when its wait ends.
	let listEntryReadSeq = 0;
	// Each read's requests, cancelled once a newer read supersedes it or
	// the page goes ($lib/navigation/visit).
	const listEntryReads = visitSeries();
	onDestroy(listEntryReads.end);

	// Read every connected tracker and fold to the seed entry, retrying a
	// transient failure on the plan in `read-retry` so a passing failure
	// self-heals; the loop itself is `readEntryWithRetry`. Two modes:
	//  - loud (navigation): reset to null + show loading + disable on hard
	//    failure, so a Save can't fire against a not-yet-known entry.
	//  - quiet (post-write reconcile): refresh in the background without a
	//    loading/disabled flicker; on failure keep the optimistic value (the
	//    write already toasted) and let the next read reconcile.
	function readListEntry(quiet: boolean) {
		// A read still loading — one the page opened with, waiting out a
		// rate limit — ends only through the read that supersedes it, so a
		// quiet reconcile that comes meanwhile takes over loud.
		if (quiet && listEntryLoading) quiet = false;
		const seq = ++listEntryReadSeq;
		const reads = listEntryReads.next();
		const kitsuId = id;
		const connected = accountStore.connected;
		if (!quiet) {
			// The route reuses this component across shows; a stale entry must not
			// linger while the async read is in flight or if it fails.
			listEntry = null;
			listEntryError = false;
			listEntryNotice = null;
		}
		if (!kitsuId || connected.length === 0) {
			if (!quiet) listEntryLoading = false;
			return;
		}
		if (!quiet) listEntryLoading = true;
		const providers = [...connected];
		void readEntryWithRetry({
			// Promise.all rejects on the first failure, so any unreadable
			// provider ends the attempt rather than seeding from a partial
			// picture.
			readAll: () =>
				Promise.all(
					providers.map(async (p) => {
						const bearer = await freshBearerFor(p);
						if (!bearer) throw new Error(`no bearer for ${p}`);
						return getEntry(p, bearer, kitsuId, { signal: reads.signal }).catch((e: unknown) => {
							// Said, and a refused bearer handed to the sign-in; the
							// retry plan still reads the failure.
							void trackerCallFailed(p, 'entry read', e, bearer);
							throw e;
						});
					})
				),
			isCurrent: () => seq === listEntryReadSeq,
			sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
		}).then((outcome) =>
			// Out of retries. On a fresh read: unknown entry, not absent — the
			// editor stays disabled rather than offering a stale Add, and says
			// why when the tracker's rate limit is the reason. Quiet: give up
			// silently, keep whatever the editor optimistically set; the write
			// itself already reported success/failure ($lib/account/list-entry-read).
			applyReadOutcome(outcome, quiet, {
				answered: (entry) => {
					listEntry = entry;
					listEntryError = false;
					listEntryNotice = null;
					listEntryLoading = false;
				},
				failed: (notice) => {
					listEntryError = true;
					listEntryNotice = notice;
					listEntryLoading = false;
				}
			})
		);
	}

	$effect(() => {
		// Track id + the connected set; re-read (loud) whenever they change.
		void id;
		void accountStore.connected;
		readListEntry(false);
		return () => {
			listEntryReadSeq += 1; // cancel any in-flight read on teardown
			listEntryReads.end();
		};
	});

	// A watched episode's progress write for this show that settles while
	// the page is open — one held back by the tracker can land minutes
	// after the play — is read again quietly, as the editor reconciles its
	// own save. `id` is read when the change comes, not tracked.
	$effect(() =>
		listChanges.subscribe((change) => {
			if (entryNeedsReread(change, id || null)) readListEntry(true);
		})
	);

	// Episodes-fallback derivations live in script so they can be used in
	// the markup without {@const} (which only accepts Svelte-block parents).
	// The page's own numbers, not the first page's ($lib/detail/episode-skeleton).
	const epPlaceholderNumbers = $derived(
		fallbackEpisodeNumbers(detail?.episode_count ?? null, episodesPage, UI_PAGE_SIZE)
	);
	const showEpPlaceholders = $derived(episodes !== null && episodes.length === 0);

	/** Tile label for an unaired episode: air date on the very next
	 *  one, the generic "Unaired" otherwise. */
	function unairedLabel(airsAt: number | null): string {
		return airsAt
			? m.detail_ep_airs({ date: formatAirDate(airsAt, getLocale()) })
			: m.detail_ep_unaired();
	}

	// The audio toggle's labels, called at render like the quality
	// labels below. Portuguese and Spanish spell the audio out, and
	// English and Russian show SUB and DUB.
	const AUDIO_LABELS: Record<string, () => string> = {
		sub: m.app_audio_sub,
		dub: m.app_audio_dub
	};

	// Cancel the plays of every show this page showed on unmount —
	// warms and clicks alike. Prevents abandoned resolves from holding
	// provider slots after the user navigates away — clearForShow
	// aborts each entry's signal which closes the SSE EventSource and
	// rejects the promise.
	// Each show is recorded as the route names it: by the time the
	// page is destroyed the route names where the user went
	// ($lib/play/show-release).
	const showReleases = createShowReleases(clearForShow);
	$effect.pre(() => showReleases.showing(() => id));
	onDestroy(showReleases.leave);

	// Re-fetch detail + similar when the URL `id` changes. SvelteKit
	// reuses this component for /anime/[a] → /anime/[b] navigations
	// without remounting, so onMount alone wouldn't refire — the
	// "Similar titles" cards used to refresh the page silently with
	// stale data. Reset render state at the top so we don't briefly
	// show the prior show's hero before the new fetch lands.
	$effect(() => {
		const currentId = id;
		if (!currentId) {
			error = { headline: m.detail_error_no_id_headline(), detail: m.detail_error_no_id_detail() };
			return;
		}
		detail = null;
		rawWindowed = null;
		episodesError = null;
		// A fetch of the show left is never answered here (its reads end
		// with it), so nothing else would clear the flag it set, and the
		// next show's first fetch waits on it.
		episodesLoading = false;
		similar = null;
		error = null;
		// The dialog is about the show left.
		downloadModalOpen = false;
		availabilityRow = null;
		availabilityResolved = false;
		availabilitySettled = false;
		jumpAim = null;
		highlightEp = null;
		warmListed = null;
		showVersions = [];
		versionChoice = storedChoice(currentId);
		resumeEntry = null;
		resumeRead = false;
		// A show seen earlier this session draws its last answer with
		// its first frame, and is read again behind it.
		const remembered = rememberedAnswer(currentId);
		watchOrderData = remembered;
		watchOrderHop = null;
		resumeRefresh.reset();
		resumeUnwarmed = false;
		resetEpisodePageCache(kitsuPageCache);
		const reads = beginVisit();
		showReads = reads;
		beyondReads.end();
		dropLook();
		const detailServed = kitsuAnimeDetail(currentId, {
			signal: reads.signal,
			// A banner AniList's pacing held back, put on the hero once
			// it lands.
			onRefill: (fresh) => {
				const images = refilledImages(detail, fresh);
				if (images && detail && id === currentId) Object.assign(detail, images);
			}
		});
		readShowResume(currentId, reads, detailServed);
		// The watch-order strip: the read never rejects, and a franchise
		// that cannot be read shows no strip ($lib/watch-order/loader),
		// unless an earlier read this session could
		// ($lib/watch-order/session-memo). The visit's end cancels it,
		// and the first hop below, so a walk Kitsu is slow to answer does
		// not hold an API connection for nobody, and an ended visit's
		// answer is never drawn (visitAnswer); a history link answered
		// meanwhile reads it again once it lands ($lib/watch-order/strip-reads).
		const walked = visitRead(
			(signal) => watchOrderSources.show(currentId, signal),
			reads.signal
		).then((w) => {
			const shown = visitAnswer(currentId, w, reads.signal);
			return shown && id === currentId ? shown : null;
		});
		strip.walk(walked, currentId);
		// The details wait a moment for the walk's first hop, so the
		// room the strip will take is held from the page's first frame.
		// A show whose answer is remembered needs no hop: its strip draws
		// with the page. Nothing is held once the walk has answered, so
		// the wait ends then too.
		const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
		const detailShown =
			remembered !== null
				? withFirstHop(detailServed, new Promise<FirstHop>(() => {}), wait, Promise.resolve())
				: withFirstHop(
						detailServed,
						kitsuFranchiseFirstHop(currentId, { signal: reads.signal }),
						wait,
						walked
					);
		void reads
			.keep(detailShown)
			.then(({ details: d, hop }) => {
				// Navigation raced ahead: another show, or another page
				// altogether (the player keeps the same id), whose trail
				// this show must not name.
				if (id !== currentId) return;
				watchOrderHop = hop;
				detail = d;
				if (isMusicSubtype(d.subtype)) {
					// Music videos (a YOASOBI MV, say): the provider serves
					// few of the many music videos Kitsu lists, so the app
					// offers none (see isMusicSubtype). Mark the show
					// unavailable up front instead of letting the probe
					// fuzzy-match an unrelated anime and play the wrong show. The lookup
					// effect below stands down for these.
					availabilityResolved = true;
					availabilitySettled = true;
				}
				// Override the layout's URL-only default with the
				// loaded title so the breadcrumb reads the show
				// instead of "Anime" — whether the layout's reset for
				// this navigation has run yet or not.
				pageTrail.name(page.url.pathname, [
					{ label: m.breadcrumb_home(), href: '/' },
					{ label: d.canonical_title ?? m.breadcrumb_anime(), show: true }
				]);
				const seed = (d.canonical_title ?? '').split(/\s+/).slice(0, 2).join(' ').trim();
				if (seed.length >= 2) {
					// Pipe similar-titles through the same availability filter
					// the home rows use. Cache-only / fire-and-forget — drops
					// kitsu hits we already know aren't on the streaming source,
					// warms uncached entries for the next visit. Without this
					// the strip happily renders dead shows whose detail pages
					// only dead-end on the Watch click.
					void reads
						.keep(
							kitsuSearch(seed, { signal: reads.signal }).then((hits) => {
								const trimmed = hits.filter((h) => h.id !== d.id).slice(0, 12);
								// A list of other shows: each kept unless no audio
								// has it, whatever this show's audio or the
								// Settings audio ($lib/availability/any-audio).
								return filterAvailable(trimmed, { signal: reads.signal });
							})
						)
						.then((filtered) => {
							if (id !== currentId) return;
							similar = filtered;
						})
						.catch(() => {
							similar = [];
						});
				} else {
					similar = [];
				}
			})
			.catch((e) => {
				if (id !== currentId) return;
				error = {
					headline: m.detail_error_load_headline(),
					detail: describedOr('show page: a failed read could not be worded', describeError, e)
				};
			});
		// The component outlives a move to another show, so the show
		// left drops its warms here — nobody is waiting on them. A
		// click's own play runs on and records its show's watch. Only
		// when the id moved: this effect also re-runs on the same show.
		return () => {
			reads.end();
			if (id !== currentId) clearBackgroundForShow(currentId);
		};
	});

	onMount(() => {
		settingsPress.follow(
			pageReads
				.keep(settingsGet({ signal: pageReads.signal }))
				.then((c) => (config = c))
				.catch(
					(e) =>
						(configError = describedOr(
							'show page: a failed settings read could not be worded',
							describeSettingsFailure,
							e
						))
				)
				.then(warmOnceAudioKnown)
		);
	});

	// Background prefetch: as soon as we have the show title + the
	// show's audio mode, fire a play() for the default
	// episode in the background so the eventual hero-button click is
	// instant. The play-cache dedupes against the click handler — both
	// share the same promise, so there's never a duplicate
	// spawn. Failures are swallowed here; the click handler surfaces
	// them when the user actually wants to play.
	$effect(() => {
		const title = detail?.canonical_title;
		if (!id || !title || !config) return;
		// Music videos are held unavailable (see isMusicSubtype); most are
		// not in the provider's catalogue, and prefetching one resolves with
		// the music title and can fuzzy-match an unrelated show, warming the
		// play cache with the wrong candidate. The Play/Download UI is already
		// gated off for these (availability=false), so skip the warm too.
		if (isMusicSubtype(detail?.subtype ?? null)) return;
		// Wait for the airing answer before warming anything — firing
		// on mount with airing still unknown would resolve the whole
		// visible schedule, greyed-out future episodes included. airingPending (not raw
		// airingResolved) so a show without a Kitsu status — where no
		// airing fetch ever starts — doesn't deadlock the warm.
		if (airingIsPending) return;
		// ...and for the availability probe: until it settles,
		// playableEpisodeCount is null and beyondPlayable reads the
		// cap as unbounded, so the warm would resolve
		// aired-but-uncatalogued padded tiles.
		if (!availabilityResolved) return;
		// ...and for the page's first read of the history row: until it is
		// in, where Play goes is answered as for a show never watched, and
		// the warm would resolve an episode Play does not open. A read that
		// fails is over, and the warm goes on as for such a show.
		if (!resumeRead) return;
		// ...and for where Play goes, as the backend answers it: the hero
		// target. The warm runs again once it is in.
		const heroEpisode = pageSteps.now('page')?.resume.episode;
		if (heroEpisode === undefined) return;
		const mode = audio;
		// Read here so a new choice re-warms under its own keys; the
		// other version's warmed sessions are never served for it.
		const version = versionChoice;

		// Fan out a prefetch for every visible AIRED episode tile in
		// the strip. The play-cache dedupes simultaneous calls —
		// clicking any tile while the strip is still resolving shares
		// the same in-flight promise. The default-episode prefetch
		// (ep 1) falls out of the same loop; if `episodes` hasn't
		// loaded yet we still warm ep 1 so the hero "Play" button is
		// instant.
		// Aired per AniList AND catalogued by the provider — the grid can
		// render aired-but-uncatalogued tiles (displayCap), and warming
		// those is the same doomed resolution the availability probe
		// already capped out.
		// Which tiles to warm — and how wide, given the caching
		// setting — is the module's decision; the page only feeds it
		// the runtime inputs.
		const targets = detailWarmTargets({
			cacheResolutions: config.cache_resolutions,
			visible: episodes ? episodes.map((e) => e.number ?? e.relative_number ?? null) : null,
			heroEpisode,
			airing,
			playableCount: playableEpisodeCount,
			listed: warmListed
		});
		for (const ep of targets) {
			// Built now, not when the warm's slot frees up: a warm queued
			// behind others must describe the show it was queued for even
			// if the page has moved to another by then. A prefetch must
			// NOT update Continue Watching — the calls resolve in arbitrary
			// order, so whichever finished last would overwrite the user's
			// actual click. The Kitsu id rides along so the backend can
			// record the (provider show_id → kitsu_id) reverse mapping even
			// if the user only ever prefetches.
			const args = playArgsFor({
				title,
				episode: ep,
				mode,
				show: detail,
				kitsuId: id,
				prefetch: true,
				version,
				caption: storedCaption(id, mode)
			});
			const warmedVisit = visit;
			// Asked from this visit: a warm that failed is not walked again
			// for a redraw of what this effect reads ($lib/play/play-cache-warm).
			const warm = fireWarm(
				makeKey(id, ep, mode, version, undefined, args.caption),
				(emit, signal) => playStream(args, emit, signal),
				`visit-${warmedVisit}`
			);
			if (!warm) continue;
			// The warm paid for a listing: the resume row is read again —
			// once per warm, not on every re-run that finds it cached.
			if (!warmsAnswered.has(warm)) {
				warmsAnswered.add(warm);
				void warm.then(
					() => {
						if (visit === warmedVisit) resumeRefresh.again();
					},
					() => {}
				);
			}
			void warm.catch(() => {
				/* the click handler will see the error if it ever fires;
				 *  unmount-cancel rejects with "aborted" which we swallow */
			});
		}
	});

	// Drive the episode page off the URL ?page= param. Re-runs on
	// every URL change so navigation between two /anime/[id] entries
	// with different query strings works (SvelteKit reuses the
	// component when the route id is the same; a plain onMount fires
	// only once). The decision rule lives in $lib/history/url-deeplink.
	$effect(() => {
		if (!id) return;
		const targetPage = parsePageParam(page.url.searchParams, UI_PAGE_SIZE);
		if (pageVisits.read(targetPage)) untrack(dropLook);
		const action = decideEpisodeFetchAction({
			episodes,
			episodesPage,
			episodesLoading,
			targetPage
		});
		if (action !== 'noop') void fetchEpisodesPage(targetPage);
	});

	/** Play-call failure copy: the shared mapper with this surface's
	 *  one deliberate difference — the definitive catalogue-miss
	 *  phrasing (this page also gates the Play CTA proactively) — and
	 *  the other audio's answer from the availability cache. */
	function describePlayFailure(
		e: unknown,
		kitsuId: string,
		mode: string,
		episode: number
	): Promise<string> {
		// A lookup that throws still words the play's own failure, without
		// the other audio's answer.
		return wordedOrPlain(
			() =>
				describePlayFailureFromCache(
					e,
					{ kitsuId, mode, episode },
					{ noResults: m.detail_error_play_no_results, single: singleVideo }
				),
			() => wordFailure(e)
		);
	}
	/** The same copy without the other audio's answer, for a play that
	 *  threw before its failure was worded. */
	function wordFailure(e: unknown): string {
		return playFailureCopy(e, {
			otherAudio: null,
			noResults: m.detail_error_play_no_results,
			single: singleVideo
		});
	}

	// The watch-order strip, its place in the masthead eyebrow, and what
	// "Similar titles" leaves out, all the backend's answer
	// (`$lib/api` `ShowView`), read in the order setting it reads itself.
	const watchView = $derived(watchOrderData?.view ?? null);
	const watchModel = $derived(watchView?.strip ?? null);
	// A show with no strip whose franchise page still lists more than
	// the show (its films, side stories, recaps) gets the strip's link
	// to that page on its own.
	const watchLink = $derived(watchView?.link ?? null);
	// "Similar titles" waits for the strip's read, so it never shows a
	// card the strip then takes away.
	const similarShown = $derived(
		watchOrderData
			? (similar ?? []).filter((s) => !(watchModel ?? watchLink)?.similar_hidden.includes(s.id))
			: []
	);

	// The masthead's poster, by the address the app holds: the first
	// size that is set and has not failed to load on this visit. With
	// none left the frame draws its titled placeholder, as it does for
	// a show with no poster.
	function posterFor(d: KitsuAnimeRef): string | null {
		return firstUnfailed(
			[d.poster_image?.large, d.poster_image?.medium, d.poster_image?.original],
			failedImages
		);
	}
	function yearOf(d: KitsuAnimeRef): string | null {
		return d.start_date ? d.start_date.slice(0, 4) : null;
	}
	function statusLabel(s: string | null): string {
		if (!s) return m.detail_status_unknown();
		if (s === 'current') return m.detail_status_current();
		if (s === 'finished') return m.detail_status_finished();
		if (s === 'upcoming') return m.detail_status_upcoming();
		return s;
	}
	// Sub or Dub is the show's own once picked here, remembered per show
	// ($lib/play/audio-choice); the settings are not written.
	function setMode(mode: 'sub' | 'dub') {
		if (!id) return;
		// What the storage kept: the player reads the show's audio back
		// from it, so a pick the storage refused changes nothing here.
		chosenAudio = pickAudio(id, mode);
		if (chosenAudio !== undefined) void warmOnceAudioKnown();
	}

	function notify(msg: string) {
		actionNotice = msg;
		// auto-dismiss after a beat so it doesn't stack.
		setTimeout(() => {
			if (actionNotice === msg) actionNotice = null;
		}, 4000);
	}

	// Title we feed to the provider's search. The backend searches on
	// it and then disambiguates the results itself — `pick_candidate`
	// weighs episode count, year, subtype and title — so what this
	// side owes it is a stable, canonical query rather than a lucky
	// one. KitsuAnimeRef.canonical_title is non-null
	// per the type, but the detail isn't populated until kitsuAnimeDetail
	// resolves — guard for the null pre-load state.
	function playTitle(): string {
		return detail?.canonical_title ?? '';
	}

	/** Where Play goes, as the backend answers it for what the page
	 *  holds ($lib/availability/steps-book.svelte): with no history,
	 *  episode 1; mid-show, the one after the last watched; at the cap,
	 *  the last watched again (Replay); left part-way, back to it. The
	 *  cap clamps to the aired count so a user watched through the aired
	 *  episodes gets Replay of the last aired one instead of Continue
	 *  into an unaired episode, and reaches the runs that play past a
	 *  gap ($lib/availability/episode-offer), as the player's steps do.
	 *  It asks on through the episodes held back too, as Home's Continue
	 *  card does ($lib/history/continue-held), so Play names the episode
	 *  the card names, held or not. */
	const pageSteps = new StepsBook(askSteps);
	onDestroy(() => pageSteps.end());
	/** The copy a steps question about the show in `mode` names. */
	function copyNamed(mode: string | null): { version?: string } {
		const version = askedCopy(id, mode, versionChoice);
		return version ? { version } : {};
	}
	/** The count Play asks the show's steps with. On through the
	 *  episodes held back, as Continue's card asks: Play names the
	 *  episode the history leads to even while it cannot be played right
	 *  now, and checks it again on a click. Stopped at the aired count
	 *  after that (`resumeCap`, the rule Home's Continue card and its
	 *  click ask by too). */
	function stepsCap(): number | null {
		return resumeCap(playableEpisodeCount, detail?.episode_count ?? null, airing, (cap) =>
			heldTop(cap, offered)
		);
	}
	function stepsAsk(): StepsAsk {
		const last = resumeEntry ? parseHistoryEpisode(resumeEntry.ep_no) : null;
		return {
			cap: stepsCap(),
			last_watched: last,
			left_part_way: leftPartWay(last),
			// The show and its audio: a file that holds several episodes
			// is stepped past.
			kitsu_id: id,
			mode: audio,
			// With the video sources on, the copy the show was last served in
			// while the choice at that play stands; else the one the page's
			// play names: a copy other
			// than the numbered one is stepped as without the files the
			// sources keep ($lib/versions/served-copy).
			...copyNamed(audio)
		};
	}
	// Asked once the check has come back, and not before: an answer to a
	// question with a count the page then replaces can name another
	// episode ($lib/detail/play-asks).
	$effect(() => {
		pageSteps.update(playAsks(playKnown, stepsAsk));
	});

	/** The control whose click waits for where Play goes, shown busy
	 *  meanwhile. */
	const clickWait = new ClickWait<'play' | 'change'>();
	/** Hero CTA target, for a click on `control` made now (`holds`): the
	 *  backend's answer for the page as it is now, the kept position read
	 *  again — at once when that is answered, so the click acts in its own
	 *  turn as it always did, else once it is, the control busy meanwhile;
	 *  `NOT_ANSWERED` when it could not be asked, and nothing for a click
	 *  that no longer holds the page ($lib/availability/steps-click). */
	function playTarget(control: 'play' | 'change', holds: () => boolean) {
		return clickTarget(() => {
			pageSteps.update(playAsks(playKnown, stepsAsk));
			return answerForClick(
				pageSteps.now('page')?.resume.episode,
				() => pageSteps.when('page').then((steps) => steps?.resume.episode),
				holds,
				() => clickWait.begin(control)
			);
		});
	}
	/** A click that needed where Play goes, which could not be asked: it
	 *  says so, and the next click asks again. */
	function notifyUnchecked() {
		toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() });
	}

	/** Whether the last watched episode was left part-way, its position
	 *  kept: Play goes back to it instead of on to the next. */
	function leftPartWay(last: number | null): boolean {
		return last !== null && Number.isFinite(last) && keptPartWay(id, last);
	}

	/** Label for the primary action button, resolved by
	 *  `computePlayLabel`: single-video shows (movies, one-episode
	 *  finished OVAs/specials) read "Watch" / "Watch again" /
	 *  "Continue" with no episode number; multi-episode shows read
	 *  "Play episode 1" / "Continue · Episode N" / "Replay · Episode N"
	 *  from the resume entry and the backend's answer, and a plain
	 *  "Play" while either is not in or the answer could not be had.
	 *  Both read the plain "Play" while the history row is still being read. */
	// Named only from the answer to the question the page holds now:
	// while a question is out, one with other inputs (another audio,
	// count or history row) or the same one asked again because its
	// answer lapsed, Play reads a plain "Play", busy, and names nothing
	// from the answer before ($lib/availability/steps-book `now`).
	const playState = $derived(
		computePlayLabel({
			isSingleVideo: singleVideo,
			resumeEntry,
			// Nothing from an answer that lapsed while it is asked again:
			// that question may not give it again.
			defaultEpisode: pageSteps.now('page')?.resume.episode ?? null,
			// Past its short waits, the question could not be asked: Play
			// says it could not check, naming no episode.
			unanswered: pageSteps.failed(),
			historyUnread: !resumeRead,
			leftPartWay: leftPartWay(resumeEntry ? parseHistoryEpisode(resumeEntry.ep_no) : null),
			// The video Play opens, named as one where it holds several,
			// as its tile is ($lib/detail/unit-words).
			unitLast: (episode) => joinStartingAt(episode, offered)?.last ?? null
		}) ?? PLAIN_PLAY
	);
	const playLabel = $derived(playLabelText(playState));
	/** What Play is laid out with while where it goes is asked, its
	 *  words not drawn: the placeholder before the check, and the plain
	 *  "Play" the button says between the check and the answer. On a
	 *  show the history has watched it then names the episode, wider.
	 *  Laid out with that label, the row wraps where the button will,
	 *  and nothing under it moves when the label lands
	 *  ($lib/detail/play-label `expectedPlayLabel`). */
	const placeholderPlayText = $derived.by(() => {
		if (playUnaired || playState.kind !== 'play') return playText;
		const expected = expectedPlayLabel({
			isSingleVideo: singleVideo,
			resumeEntry,
			leftPartWay: leftPartWay(resumeEntry ? parseHistoryEpisode(resumeEntry.ep_no) : null),
			// The count Play's steps are asked with, so the label laid out
			// is the one that answer names.
			episodeCount: stepsCap()
		});
		return expected ? playLabelText(expected) : playText;
	});

	/** Whether the episode Play names cannot be played right now: drawn
	 *  on the button as its tile draws it, and checked again on a click.
	 *  Read from the label the button shows and the row now in, so the
	 *  mark is never one worked out for another audio's row or another
	 *  answer: a label that names no episode yet marks none. */
	const playHeld = $derived.by(() =>
		playHeldOf(sourcesOn, playUnaired, labelEpisode(playState), (n) =>
			beyondOffered(n, playableEpisodeCount, offered)
		)
	);

	function startPlay(ep: number, place?: number, asked?: 'sub') {
		// The show and visit this play is for, taken at the click
		// ($lib/play/owned-play): a late answer is judged against them,
		// and records the show the viewer clicked.
		const here = navigationClaims.claim();
		const owner = claimPlay(
			id,
			() => visit,
			() => gone || !here()
		);
		// Nobody holds the play's promise, and it may hold the overlay (a
		// recheck that cleared hands its own over): $lib/play/play-settle.
		return settlePlay(ep, () => playFor(owner, ep, place, asked), {
			letGo: () => {
				actionBusy = false;
				actionProgress = null;
			},
			isCurrent: owner.isCurrent,
			showFailure: (episode, message) => (playFailure = { episode, message }),
			word: wordFailure
		});
	}

	async function playFor(owner: PlayOwner, ep: number, place?: number, asked?: 'sub') {
		const title = playTitle();
		if (!title) {
			notify(m.detail_notify_no_title());
			return;
		}
		// The page's audio, or the subtitles the viewer took for an
		// episode with no dub; the dub stays the show's choice.
		const mode = asked ?? audio;
		const version = versionChoice;
		// A click still waiting for where it goes yields to this play.
		actions.started();
		// Where the player goes from the episode, asked now, so it names
		// its steps as it opens ($lib/play/player-steps).
		void warmPlayerSteps(
			playerStepsAsk(null, [], ep, { kitsuId: id, mode, version: copyNamed(mode).version })
		);
		const show = detail;
		const playArgs = playArgsFor({
			title,
			episode: ep,
			mode,
			show,
			kitsuId: owner.showId,
			version,
			caption: storedCaption(owner.showId, mode)
		});
		// The episode is marked started as it is chosen; its watch is
		// recorded only once the player opened on it.
		markStarted(owner.showId, ep);
		// LoadingOverlay binds to actionBusy; it stays up until goto
		// fires (which unmounts this page), until a failure's message is
		// worded (it waits on a cache lookup, so no second play starts
		// under a failure that has not landed), or until the answer turns
		// out to belong to a visit the viewer left.
		actionBusy = true;
		actionNotice = null;
		actionProgress = null;
		// Hits the play-cache: a prefetch from onMount or an earlier
		// click against the same (show, ep, mode, version)
		// completes instantly here. The streaming variant feeds progress
		// events into the overlay so the user sees `<provider> ✓` ticks.
		const outcome = await runOwnedPlay(
			owner,
			() =>
				getOrFire(
					makeKey(owner.showId, ep, mode, version, undefined, playArgs.caption, undefined, place),
					// The backend writes no history as it resolves: the
					// watch is recorded below, once the player opened.
					(emit, signal) => playStream({ ...playArgs, place, record_later: true }, emit, signal),
					(p) => {
						actionProgress = progressLabel(p);
					}
				),
			(e) => describePlayFailure(e, owner.showId, mode, ep)
		);
		// A play the viewer moved on from opens no player, and is not
		// recorded: only a play whose player opened is.
		if (outcome.kind === 'played' && outcome.current) {
			actionNotice = null;
			// The episode the session plays: the request may have named it
			// by a number it no longer carries.
			const played = followPlayed(owner.showId, outcome.session, ep);
			// `kind` rides along so the player page knows whether to
			// mount hls.js or a plain `<video src>`. The no-resolve
			// lint rule only recognises a literal `goto(resolve(...))`.
			/* eslint-disable svelte/no-navigation-without-resolve */
			const opened = await openThenRecord(
				() =>
					goto(
						resolve('/play/[id]', { id: owner.showId }) +
							buildPlayQuery(outcome.session, played, storedChoice(owner.showId) ?? null, {
								subbed: asked === 'sub',
								// The show's audio, once known: the player keeps it.
								showAudio: pickedAudio ?? undefined
							})
					),
				() =>
					playerOpened(
						page,
						resolve('/play/[id]', { id: owner.showId }),
						outcome.session.session_id
					),
				// Stamp Continue Watching, once the player opened on the
				// episode. Completion is decided against the FULL finite
				// series total (Kitsu's mode-independent count), NOT
				// episodeCap — in dub mode the playable cap is only the
				// dubbed slice — and only for a finished series.
				() =>
					void recordPlayed(
						{
							args: {
								...playArgs,
								episode: markedEpisode(playArgs.episode, outcome.session.episode)
							},
							showId: owner.showId,
							episode: played,
							show,
							mirror: true,
							unverified: outcome.session.episode_unverified
						},
						{ markWatched: recordWatch, syncTrackers: syncWatchedToTrackers }
					)
			);
			/* eslint-enable svelte/no-navigation-without-resolve */
			if (opened) return;
		}
		actionBusy = false;
		actionProgress = null;
		// Fixed-position overlay rather than an inline banner — the
		// user just clicked their primary action and it failed, scrolled
		// out of view of the page header, so the message needs to follow
		// them. They dismiss explicitly. An abandoned failure says
		// nothing: it is about a visit the viewer left.
		if (outcome.kind !== 'failed') return;
		if (failedSwitchShows(outcome.error, { mode, sourcesOn }) === 'no-dub')
			noDubOffer = { episode: ep, place };
		else playFailure = { episode: ep, message: outcome.message };
	}

	// Not-yet-premiered shows can exist as searchable provider stubs,
	// so availability === true while zero episodes have aired. The
	// tiles and prefetch are gated by epAirState, but Continue with no
	// history is episode 1 regardless of the cap — block the primary CTA
	// too.
	const nothingAiredYet = $derived(
		resumeCap(playableEpisodeCount, detail?.episode_count ?? null, airing, (cap) =>
			playableTop(cap, offered)
		) === 0
	);
	/** The same for Play, which also names an episode held back: a show
	 *  whose every aired episode is held (a film no source carries yet)
	 *  has something for Play to name and check again, while Download
	 *  still has nothing to fetch. Download counts the runs that play
	 *  past a gap, which its window reaches. Only Play's test says the
	 *  show has not aired. */
	const playUnaired = $derived(
		resumeCap(playableEpisodeCount, detail?.episode_count ?? null, airing, (cap) =>
			heldTop(cap, offered)
		) === 0
	);

	/** The primary button's words: when the show airs, before anything
	 *  has, and its play label after. The row's placeholder sets them
	 *  too, so it wraps where the buttons will; the answer it waits for
	 *  can still change them, where it changes the count they name. */
	const playText = $derived(playUnaired ? unairedLabel(airing?.next_airing_at ?? null) : playLabel);
	/** Where Play goes could not be asked: the button says so. */
	// Any label, a show never started's or a film's too: a click asks.
	const playUnchecked = $derived(!playUnaired && pageSteps.failed());
	/** Play waits for where it goes: before its answer, or on a click. */
	const playBusy = $derived(playState.kind === 'play' || clickWait.is('play'));

	/** What Play goes on from, while it is out: the source's answer, asked
	 *  again when the settings a press waited for turned the audio, and
	 *  the resume row being read again. */
	const resumeKnown = withLookup(resumeRefresh, () => !availabilityResolved);

	/** Play's wait: that, and while the page's first read of the history
	 *  row is out, as Change's is (`resumeRightFirstRead`). A press before
	 *  that read lands would go on as for a show never watched. A read
	 *  that fails is over, and the press goes on as for one. */
	const resumeFirstRead = withLookup(resumeKnown, () => !resumeRead);

	/** The same as `resumeKnown`, for Change, which waits for the
	 *  settings only as Play's episode does (`playKnown`): a row left
	 *  unwarmed until they are in is not right yet either. */
	const resumeRight = withLookup(resumeRefresh, () => !availabilityResolved || resumeUnwarmed);
	/** Change's wait: that, and the first read, as Play's is
	 *  (`resumeFirstRead`). */
	const resumeRightFirstRead = withLookup(resumeRight, () => !resumeRead);

	/** Waits, busy, while what Play goes on from is out, for at most a
	 *  bound; whether the press may go on ($lib/detail/row-wait). */
	function resumeRowSettled(known: typeof resumeKnown): Promise<boolean> {
		return rowSettled({
			claim: claimVisit,
			waiting: (on) => (resumeWaiting = on),
			settled: (current) => settledWithin(known, RESUME_WAIT_MS, current),
			busy: () => actionBusy,
			timedOut: notifyUnchecked
		});
	}

	/** Whether what Play asks with before it names an episode is in: the
	 *  audio it plays in (the show's own, else the settings', or Sub once
	 *  their read failed), the source's answer, and what has aired of a
	 *  show still airing. Change's picker opens only on the same, so it
	 *  names the episode Play's rule gives, from the row the page resumes
	 *  or else the card's line. */
	const playKnown = $derived(
		(chosenAudio !== undefined || config !== null || configError !== null) &&
			availabilityResolved &&
			!airingIsPending
	);

	/** Change is offered once Play is: once the source's answer is in
	 *  and what has aired of a show still airing has been read. */
	const changeOffered = $derived(availabilityResolved && !airingIsPending);
	/** Change pressed: as Play, before the settings are in on a show with
	 *  no Sub or Dub of its own it waits for them, busy, and past the
	 *  wait gives up and says so ($lib/play/settings-press). */
	function onChange() {
		return settingsPress.run(chosenAudio !== undefined, startLinkPicker);
	}

	/** Open the change-show picker, once Play could name its episode:
	 *  naming the one Play opens when the page resumes a row, else asking
	 *  where the card's line goes as Play would (Play then offers
	 *  episode 1). */
	function startLinkPicker() {
		// Once the page has what Play reads, the row Play goes on from
		// read if it is being read again ($lib/detail/change-show).
		return openChangeShow({
			playKnown: () => playKnown,
			refreshing: resumeRightFirstRead.refreshing,
			rowSettled: () => resumeRowSettled(resumeRightFirstRead),
			// The episode Play would open, asked for first when it is not
			// in yet, Change busy meanwhile ($lib/availability/steps-click);
			// the order is $lib/detail/change-show `openPicker`.
			open: () =>
				openPicker({
					click: () => actions.click(),
					resumes: () => resumeEntry !== null,
					wait: () => clickWait.begin('change'),
					start: (episode, end) => void linkSession.start(episode, end),
					ask: (holds, named) =>
						void actOnAnswer(playTarget('change', holds), named, () => named(null))
				})
		});
	}

	// Change, which focus goes back to when the picker closes with
	// nothing focused as it opened, as can follow a press that waited
	// under the busy overlay.
	let changeButton = $state<HTMLButtonElement | null>(null);

	/** Nobody holds a press's promise: a step that throws is logged, and
	 *  the press does nothing ($lib/settle-on-throw). The wait lets go of
	 *  its own busy look, and the play settles its own. */
	function onPlay() {
		if (playUnaired || airingIsPending) return;
		return settingsPress.run(chosenAudio !== undefined, () =>
			settleOnThrow('show page: Play could not start', playPressed)
		);
	}
	// The settings the press waited for can have turned the audio: the
	// listing the wait brought can say the source has no such show in it
	// (the notice has replaced Play), and Play has nothing to act on while
	// its check is still out ($lib/detail/play-asks). The episode may be
	// asked for first: the click acts on its answer only while it still
	// holds the page, and says so when it could not be asked. A place
	// kept inside a file that holds several episodes opens that file
	// where the episode begins ($lib/play/opened-inside). The order is
	// $lib/detail/play-press.
	function playPressed() {
		return pressPlay({
			held: () => playUnaired || airingIsPending,
			refreshing: () => resumeFirstRead.refreshing(),
			rowSettled: () => resumeRowSettled(resumeFirstRead),
			known: () => playKnown,
			unlisted: () => availability === false,
			ask: (from) => actOnAnswer(playTarget('play', actions.click()), from, notifyUnchecked),
			beyond: (episode) => sourcesOn && beyondOffered(episode, playableEpisodeCount, offered),
			recheck: (episode) => void onRecheckEpisode(episode),
			steps: () => pageSteps.now('page'),
			openedInside: (steps) =>
				openedInside(id, resumeEntry ? parseHistoryEpisode(resumeEntry.ep_no) : null, steps),
			start: (episode, place) => void startPlay(episode, place)
		});
	}
	// Download flow — opens DownloadConfirm modal. The dialog lets the
	// user pick a folder (defaulting to the backend's download_dir
	// resolver) before kicking off the downloader. Active downloads then
	// surface in the global topbar dock + bottom progress strip.
	let downloadModalOpen = $state(false);
	/** How the reads of Kitsu's list stand for the download dialog, which
	 *  waits on them for a bound ($lib/download/count-wait). */
	const downloadList = $derived({
		landed: rawWindowed !== null,
		failed: episodesError !== null,
		loading: episodesLoading,
		givenUp: downloadListWait.givenUp
	});
	/** The last episode the download dialog offers. With the sources on
	 *  it reaches the runs that play past a gap: a range across a hole
	 *  no source holds yet skips it and goes on. */
	const downloadLast = $derived(
		downloadTop({
			playable: playableTop(playableEpisodeCount, offered),
			rows: kitsuPageCache.get(1) ?? null,
			announced: detail?.episode_count ?? null,
			cap: stripCap,
			airing,
			playing: null,
			inOther: false,
			sourcesOn,
			listOut: listStillOut(downloadList)
		})
	);
	/** How the check of the show's episodes stands for the dialog, which
	 *  waits on it for a bound ($lib/download/count-wait). */
	const downloadCheck = $derived(
		checkStanding({
			answered: availabilityResolved,
			settled: availabilitySettled,
			givenUp: downloadCheckWait.givenUp,
			listed: warmListed
		})
	);
	/** Whether the count the download dialog goes by can still move
	 *  ($lib/download/count-wait). */
	const downloadCountAwaited = $derived(
		countStillOut({
			settled: !downloadCheck.moving,
			none: downloadCheck.none,
			count: downloadLast,
			list: downloadList
		})
	);
	// The args Download built at its click. The dialog is handed them with
	// the audio and quality the page reads now, so one opened before the
	// Settings land starts what they name, not what the page read at the
	// click ($lib/download/build-args `withPageChoice`).
	let builtDownloadArgs = $state<DownloadArgs | null>(null);
	const downloadArgs = $derived(
		builtDownloadArgs &&
			withPageChoice(builtDownloadArgs, audio, downloadQuality(config), storedCaption(id, audio))
	);
	/** What Start download waits for ($lib/download/start-wait): the
	 *  listing is the check of the show's episodes the dialog waits on. */
	const downloadWait = (counted: boolean) =>
		startWait(
			{ settings: settingsPress, listingOut: () => downloadCheck.out, claim: claimVisit },
			counted
		);
	// Download, drawn anew when the listing is looked up again.
	let downloadButton = $state<HTMLButtonElement | null>(null);
	let downloadDefaultDir = $state('');
	void pageReads
		.keep(downloadDefaultDirApi({ signal: pageReads.signal }))
		.then((d) => {
			if (d) downloadDefaultDir = d;
		})
		.catch(() => {});

	/** Whether Download is a button: the check answered, or is out past the
	 *  bound Play waits on it for. The dialog then stands as after a check
	 *  that failed ($lib/download/count-wait `checkStanding`). */
	const downloadThere = $derived(cta === 'ready' || (cta === 'loading' && lookupGivenUp));

	function onDownload() {
		return settleOnThrow('show page: Download could not start', downloadPressed);
	}
	function downloadPressed() {
		if (!detail || nothingAiredYet || airingIsPending || !downloadThere) return;
		// The dialog here hides "This episode": it opens on All, or on
		// Range, which asks for its own opening range and waits on that
		// ($lib/download/range-seed). No episode of Play's shows in it, so
		// the click opens it at once rather than wait for where Play goes.
		// The click counts: a Play or Change click still waiting is passed
		// over.
		actions.click();
		// `episode_count` must stay Kitsu's announced total — that's
		// what the backend picker compares against the provider's planned
		// `episodeCount`. The modal's range cap ($lib/download/download-top)
		// is a separate concern, passed via DownloadConfirm's
		// `availableEpisodes` prop.
		builtDownloadArgs = buildDownloadArgs({
			detail,
			episode: 1,
			mode: audio,
			quality: downloadQuality(config),
			kitsuId: id,
			version: versionChoice,
			caption: storedCaption(id, audio)
		});
		downloadModalOpen = true;
	}
	// A page a guessed Continue card opened says, in one quiet line,
	// which history title it was matched from, and lets the user name
	// the show the card really is ($lib/history/link-session.svelte.ts).
	const guessedRow = $derived(guessedRowOf(page.url.searchParams));
	const linkSession = new LinkSession({
		...appLinkDeps(),
		notify: (notice) => toastStore.push(notice),
		/* eslint-disable svelte/no-navigation-without-resolve -- resolve() plus the guessed card's query */
		showPage: (kitsuId, row) =>
			void goto(resolve('/anime/[id]', { id: kitsuId }) + guessedQuery(row !== null, row), {
				replaceState: true
			}),
		/* eslint-enable svelte/no-navigation-without-resolve */
		// The shown show's own Sub or Dub, else the Settings default —
		// asked of the show the link was made for, which the page may have
		// moved on from when the link answers.
		audioInForce: (shown) => audioFor(shown, config ? playMode(config) : null),
		here: () => page.url.pathname,
		// The page's own links are heard below, as every other one is.
		refresh: () => {},
		// The video the episode starts, as the page draws its tile: the
		// picker names it so too ($lib/history/link-unit).
		unitLast: (kitsuId, episode) =>
			kitsuId === id ? (joinStartingAt(episode, offered)?.last ?? null) : null,
		// The count, audio and copy the page's Play asks its steps with: a
		// line on a page that resumes no row is asked where it goes as
		// Play would ask it.
		stepsAs: (kitsuId) =>
			kitsuId === id ? { cap: stepsCap(), mode: audio, ...copyNamed(audio) } : {}
	});
	/** Change waits for the episode its picker names, Play's or the
	 *  card's line's, until the picker opens. */
	const changeBusy = $derived(clickWait.is('change'));
	// Every link answered while the page is on screen, made here or on a
	// page since left ($lib/history/link-deps.ts), reads the show's
	// history again: the page's Continue follows the rows the link wrote.
	// The re-read is the shown show's, cancelled with its other reads.
	const stopHearing = onHistoryLinked(() => {
		const reads = showReads;
		readShowResume(id, reads, kitsuAnimeDetail(id, { signal: reads.signal }));
		// The strip counts the rows the link wrote too: it is read
		// again ($lib/watch-order/strip-reads).
		strip.linked();
	});
	// The page going cancels the show question's reads still out; a link
	// still out is saved all the same.
	onDestroy(() => {
		stopHearing();
		linkSession.endReads();
	});
	$effect(() => void linkSession.arrive(guessedRow, id));

	function onPickEpisode(n: number) {
		// Honour the availability gate — episode tiles call this too,
		// not just the masthead Play CTA. Without this guard a click
		// on a tile fires startPlay → resolve → NoResults overlay.
		if (availability === false) return;
		return settingsPress.run(chosenAudio !== undefined, () => pickPressed(n));
	}
	function pickPressed(n: number) {
		// The listing can have come in while the press waited.
		if (availability === false) return;
		void startPlay(n);
	}
</script>

<svelte:head>
	<title
		>{m.app_page_title_detail({
			title: detail?.canonical_title ?? m.app_page_title_loading()
		})}</title
	>
</svelte:head>

<main class="page" style:--accent={accent}>
	{#if error}
		<div class="state state-error" role="alert">
			<p class="state-headline">{error.headline}</p>
			{#if error.detail}<p class="state-detail">{error.detail}</p>{/if}
		</div>
	{:else if detail === null}
		<!-- Skeleton -->
		<HeroBand art={null} />
		<div class="content">
			<section class="masthead">
				<div class="poster-frame poster-skeleton"></div>
				<div class="masthead-text">
					<div class="line line-skeleton w-70 h-2_5rem"></div>
					<div class="line line-skeleton w-40 h-1rem"></div>
					<div class="line line-skeleton w-90 h-0_8rem"></div>
					<div class="line line-skeleton w-80 h-0_8rem"></div>
					<div class="line line-skeleton w-60 h-0_8rem"></div>
				</div>
			</section>
		</div>
	{:else}
		{@const posterArt = posterFor(detail)}
		{@const poster = imageProxyUrl(posterArt)}
		{@const rating = ratingLabel(detail.average_rating)}
		{@const year = yearOf(detail)}

		<HeroBand art={detail} />

		<div class="content">
			<section class="masthead">
				<div class="poster-frame">
					{#if poster}
						<img class="poster-img" src={poster} alt="" use:recordImageFailure={posterArt} />
					{:else}
						<span class="poster-placeholder" aria-hidden="true">
							<span class="poster-placeholder-title">{detail.canonical_title}</span>
						</span>
					{/if}
				</div>

				<div class="masthead-text">
					<p class="eyebrow">
						<span class="eyebrow-key">{subtypeLabel(detail.subtype)}</span>
						<span class="eyebrow-rule" aria-hidden="true"></span>
						<span class="eyebrow-value">{statusLabel(detail.status)}</span>
						{#if watchModel?.eyebrow}
							<span class="eyebrow-rule" aria-hidden="true"></span>
							<span class="eyebrow-value"
								>{m.watchorder_strip_position({
									position: numeral(watchModel.eyebrow.position),
									total: numeral(watchModel.eyebrow.total)
								})}</span
							>
						{/if}
					</p>

					<h1 class="title" class:title-noted={guessedRow !== null}>{detail.canonical_title}</h1>
					{#if guessedRow !== null && !(linkSession.settled && !linkSession.offer)}
						<!-- Held open from the first paint when a guessed card opened
						     the page, so the line arriving moves nothing below it. -->
						<p class="guess-note" aria-busy={linkSession.settled ? undefined : 'true'}>
							{#if linkSession.offer}
								<GuessMark size={16} />
								<span class="guess-note-text" title={linkSession.offer.entry.title}
									>{m.detail_link_matched({ title: linkSession.offer.entry.title })}</span
								>
								<span class="guess-note-ask">{m.detail_link_not_this()}</span>
								<button
									bind:this={changeButton}
									type="button"
									class="guess-note-change"
									disabled={!changeOffered || resumeWaiting}
									aria-busy={changeBusy ? 'true' : undefined}
									onclick={() => void onChange()}>{m.detail_link_change()}</button
								>
							{/if}
						</p>
					{/if}

					<!-- Action row: primary play, secondary download. Gated
					     by the availability probe — until it lands, render
					     a placeholder so we never flash CTAs labeled with
					     stale Kitsu counts. False → the unavailable notice
					     ("not in catalogue", or the other audio when the cache
					     has the title there and it is not a music title). True → real Play/Download with the
					     provider-truth count threaded through. -->
					<!-- Availability-specific, non-editor content: the unavailable
					     notice when the show can't be streamed in the chosen audio. -->
					{#if cta === 'unavailable'}
						<p class="unavailable" role="status">
							<span aria-hidden="true">⏵</span>
							{unavailableMessage(availabilityMode, noticeOtherAudio)}
						</p>
					{/if}

					<!-- The actions row: Play/Download (only when the show is streamable)
					     plus the tracker list editor. The editor needs only the Kitsu id
					     + provider mapping, so a connected user can manage a list entry
					     even for a title the provider can't stream — and it's rendered exactly
					     ONCE here, never once per availability branch, so an availability
					     flip can't remount it and drop an in-flight save or a pending
					     partial-save retry.
					     While the probe is in flight, the row holds the buttons it
					     will hold, with their own labels, drawn as placeholder fills:
					     they wrap where the buttons will, in any language and font,
					     so nothing under the row moves when they land. -->
					{#if cta !== 'unavailable' || (accountStore.hasAny && detail)}
						<div
							class="actions"
							class:actions-loading={cta === 'loading'}
							aria-label={m.detail_actions_aria_label()}
						>
							{#if cta === 'loading'}
								{#if lookupGivenUp}
									<!-- The page's check of the show has been out past its
									     bound: Play says it could not check, naming no
									     episode, and a press asks again. -->
									<button
										type="button"
										class="btn btn-glass btn-held"
										style:--btn-glow="var(--accent)"
										onclick={() => (lookupRun += 1)}
									>
										<span aria-hidden="true">▸</span>
										<span class="play-words">
											<span>{playText}</span>
											<span class="play-held"
												>{m.detail_play_unchecked()} · {m.detail_ep_held_again()}</span
											>
										</span>
									</button>
								{:else}
									<!-- Busy is said here, around the placeholders alone: the
								     list editor beside them is a live control while they
								     wait. The group is laid out as if it were not there, so
								     the placeholders wrap in the row as the buttons will. -->
									<span
										class="action-skels"
										role="group"
										aria-label={m.detail_actions_loading_aria_label()}
										aria-busy="true"
									>
										<span class="btn action-skel" aria-hidden="true">
											<span aria-hidden="true">▸</span>
											{#if playHeld}
												<span class="play-words">
													<span>{playText}</span>
													<span class="play-held"
														>{m.detail_ep_held()} · {m.detail_ep_held_again()}</span
													>
												</span>
											{:else if playUnchecked}
												<span class="play-words">
													<span>{playText}</span>
													<span class="play-held"
														>{m.detail_play_unchecked()} · {m.detail_ep_held_again()}</span
													>
												</span>
											{:else}
												<span class:play-reserve={sourcesOn}>{placeholderPlayText}</span>
											{/if}
										</span>
										<span class="btn action-skel" aria-hidden="true">
											<span aria-hidden="true">↓</span>
											<span>{m.detail_download_button()}</span>
										</span>
									</span>
								{/if}
							{:else if cta === 'ready'}
								<button
									type="button"
									class="btn btn-glass"
									class:btn-held={playHeld}
									style:--btn-glow="var(--accent)"
									onclick={onPlay}
									disabled={actionBusy || resumeWaiting || playUnaired || airingIsPending}
									title={playUnaired ? unairedNotice(singleVideo) : undefined}
									aria-busy={playBusy ? 'true' : undefined}
								>
									<span aria-hidden="true">▸</span>
									{#if playHeld}
										<!-- The episode Play names cannot be played right now: said
										     as its tile says it, and a press checks it again. -->
										<span class="play-words">
											<span>{playText}</span>
											<span class="play-held"
												>{m.detail_ep_held()} · {m.detail_ep_held_again()}</span
											>
										</span>
									{:else if playUnchecked}
										<!-- Where Play goes could not be asked: said in the same
										     place, and a press asks again. -->
										<span class="play-words">
											<span>{playText}</span>
											<span class="play-held"
												>{m.detail_play_unchecked()} · {m.detail_ep_held_again()}</span
											>
										</span>
									{:else if placeholderPlayText !== playText}
										<!-- A plain "Play" while where it goes is asked, laid out
										     with the label it most likely names, so the row stays
										     when that lands. -->
										<span class="play-sized" class:play-reserve={sourcesOn}>
											<span>{playText}</span>
											<span class="play-sizer" aria-hidden="true" data-words={placeholderPlayText}
											></span>
										</span>
									{:else}
										<span class:play-reserve={sourcesOn}>{playText}</span>
									{/if}
								</button>
							{/if}
							{#if downloadThere}
								<!-- One button whichever way it came to be there, so a check
								     landing late leaves it, and the focus on it, in place. -->
								<button
									type="button"
									class="btn btn-outline"
									bind:this={downloadButton}
									onclick={onDownload}
									disabled={nothingAiredYet || airingIsPending}
									title={playUnaired ? unairedNotice(singleVideo) : undefined}
								>
									<span aria-hidden="true">↓</span>
									<span>{m.detail_download_button()}</span>
								</button>
							{/if}
							{#if accountStore.hasAny && detail}
								<ListEntryEditor
									kitsuId={id}
									total={detail.episode_count ?? null}
									cap={episodeCap}
									current={listEntry}
									airing={detail.status != null && detail.status !== 'finished'}
									disabled={listEntryLoading || listEntryError}
									notice={listEntryNotice}
									onReconcile={() => readListEntry(true)}
								/>
							{/if}
						</div>
					{/if}

					<!-- Sub/Dub control: the show's own choice once picked, the
					     Settings default until then. The label says when the
					     show has a choice of its own. -->
					<div class="controls">
						<div class="seg-group" role="group" aria-label={m.detail_audio_group_aria_label()}>
							<span class="seg-label"
								>{m.detail_audio_group_label()}{#if chosenAudio}<span class="seg-scope"
										>&nbsp;·&nbsp;{m.detail_audio_note_show()}</span
									>{/if}</span
							>
							<div class="seg">
								{#each ['sub', 'dub'] as mode (mode)}
									<button
										type="button"
										class="seg-btn"
										class:active={pickedAudio === mode}
										aria-pressed={pickedAudio === mode}
										disabled={!id}
										onclick={() => setMode(mode as 'sub' | 'dub')}
									>
										{AUDIO_LABELS[mode]()}
									</button>
								{/each}
							</div>
						</div>

						{#if offeredVersions.length > 0}
							<!-- Shown only for a show the provider lists twice. A
							     choice of one of N, so a radio group: one tab stop,
							     the arrows move the choice. -->
							<div class="seg-group">
								<span class="seg-label">{m.detail_version_group_label()}</span>
								<div class="seg" role="radiogroup" aria-label={m.detail_version_group_aria_label()}>
									{#each offeredVersions as v, i (v.kind)}
										<button
											type="button"
											class="seg-btn"
											class:active={shownVersion === v.kind}
											role="radio"
											aria-checked={shownVersion === v.kind}
											tabindex={shownVersion === v.kind ? 0 : -1}
											onclick={() => chooseVersion(v.kind)}
											onkeydown={(e) => onVersionKey(e, i)}
										>
											{versionLabel(v.kind)}
										</button>
									{/each}
								</div>
							</div>
						{/if}

						{#if configError}
							<span class="seg-error" role="alert"
								>{m.detail_settings_error_prefix({ reason: configError })}</span
							>
						{/if}
					</div>

					<ul class="meta-row" aria-label={m.detail_meta_row_aria_label()}>
						{#if year}
							<li class="meta-pill">
								<span class="meta-key">{m.detail_meta_year_key()}</span>
								<span class="meta-val num">{year}</span>
							</li>
						{/if}
						{#if detail.episode_count}
							<li class="meta-pill">
								<span class="meta-key">{m.detail_meta_episodes_key()}</span>
								<span class="meta-val num">{detail.episode_count}</span>
							</li>
						{/if}
						{#if rating}
							<li class="meta-pill">
								<span class="meta-key">{m.detail_meta_rating_key()}</span>
								<span class="meta-val num">
									<span class="star" aria-hidden="true">★</span>{rating}<span class="meta-faint"
										>{m.detail_meta_rating_suffix()}</span
									>
								</span>
							</li>
						{/if}
						{#if detail.age_rating}
							<li class="meta-pill">
								<span class="meta-key">{m.detail_meta_age_key()}</span>
								<span class="meta-val">{detail.age_rating}</span>
							</li>
						{/if}
						{#if detail.popularity_rank}
							<li class="meta-pill">
								<span class="meta-key">{m.detail_meta_rank_key()}</span>
								<span class="meta-val num">#{detail.popularity_rank}</span>
							</li>
						{/if}
					</ul>
				</div>
			</section>

			{#if actionNotice}
				<div class="action-notice" role="status">
					<span class="action-notice-key">{m.detail_action_notice_key()}</span>
					<span class="action-notice-rule" aria-hidden="true"></span>
					<span>{actionNotice}</span>
				</div>
			{/if}

			{#key id}
				<WatchOrderArrival
					model={watchModel}
					link={watchLink}
					order={watchView?.order ?? 'linked'}
					hop={watchOrderHop}
					answered={watchOrderData !== null}
					{id}
				/>
			{/key}

			<!-- Body: synopsis + episodes stacked vertically. The previous
		     side-by-side layout looked unbalanced when one was much taller
		     than the other (long synopsis + 12-ep show, or short synopsis
		     + 1100-ep show). Stacked, both panels use the full editorial
		     column width and visually breathe. -->
			<section class="body">
				<div class="body-col body-col-prose">
					<h2 class="section-eyebrow">{m.detail_synopsis_heading()}</h2>
					{#if detail.synopsis}
						<div class="prose-wrap" class:expanded={synopsisExpanded}>
							<p class="prose">{detail.synopsis}</p>
							{#if detail.synopsis.length > 360}
								<!-- Only render the fade when the prose actually clips
								     past the 9.5rem max-block-size — short synopses fit
								     in the box and the gradient over empty space reads
								     as a stray blur. -->
								<div class="prose-fade" aria-hidden="true"></div>
							{/if}
						</div>
						{#if detail.synopsis.length > 360}
							<button
								type="button"
								class="prose-toggle"
								onclick={() => (synopsisExpanded = !synopsisExpanded)}
								aria-expanded={synopsisExpanded}
							>
								{synopsisExpanded
									? m.detail_synopsis_toggle_less()
									: m.detail_synopsis_toggle_more()}
							</button>
						{/if}
					{:else}
						<p class="prose-empty">{m.detail_synopsis_empty()}</p>
					{/if}
				</div>

				{#if !singleVideo}
					<!-- Single-video shows (movies, finished one-ep
					     OVAs/specials) collapse to "the show IS the video":
					     a one-tile Episodes section adds zero information
					     and just stretches the page. Hide the entire block;
					     the play CTA above already says "Watch". -->
					<div class="body-col body-col-episodes">
						<!-- Episodes toolbar — same layout as /play/[id] for cross-
					     page consistency: heading + range on the left, jump
					     pill + prev/next chevrons on the right. The
					     editorial scrubber experiment was removed in favour
					     of this simpler shape; both pages now read the
					     same. -->
						<div class="ep-toolbar">
							<div class="ep-toolbar-left">
								<h2 class="ep-section-heading" tabindex="-1" bind:this={episodesHeading}>
									{m.detail_episodes_heading()}
								</h2>
								<span class="ep-range">
									{#if episodes && episodes.length > 0 && detail.episode_count}
										{#if knownAvailableEpisodes !== null && knownAvailableEpisodes < detail.episode_count}
											<!-- Currently-airing shows: phrase the gap as
										     "{N} aired so far · {M} expected" so the count is
										     read as a release-progress indicator. Other gaps
										     (Kitsu missing data on a finished show) read as
										     "{N} of {M} listed". -->
											{#if detail.status === 'current'}
												{m.detail_episodes_range_aired_so_far({
													count: String(knownAvailableEpisodes)
												})}
												<span class="ep-range-faint"
													>{m.detail_episodes_range_expected_suffix({
														count: String(detail.episode_count)
													})}</span
												>
											{:else if detail.status === 'upcoming'}
												{m.detail_episodes_range_aired({ count: String(knownAvailableEpisodes) })}
												<span class="ep-range-faint"
													>{m.detail_episodes_range_announced_suffix({
														count: String(detail.episode_count)
													})}</span
												>
											{:else}
												{m.detail_episodes_range_of({
													aired: String(knownAvailableEpisodes),
													total: String(detail.episode_count)
												})}
												<span class="ep-range-faint">{m.detail_episodes_range_listed_suffix()}</span
												>
											{/if}
										{:else if morePages}
											{namedTotal === null
												? m.detail_episodes_range_page({ page: String(episodesPage) })
												: m.detail_episodes_range_pagination({
														epStart: String(epStart),
														epEnd: String(epEnd),
														total: String(namedTotal)
													})}
										{:else}
											{m.detail_episodes_range_all({ count: String(detail.episode_count) })}
										{/if}
									{:else if episodes && episodes.length > 0}
										{m.detail_episodes_range_page({ page: String(episodesPage) })}
									{:else if episodesError || episodes !== null}
										<!-- Failed, or answered with none (a page past the
										     end): not loading any more. -->
										{m.detail_episodes_range_unavailable()}
									{:else}
										{m.detail_episodes_range_loading()}
									{/if}
								</span>
							</div>

							{#if pagerThere}
								<div class="ep-toolbar-right">
									<form class="ep-jump" novalidate onsubmit={jumpToEpisode}>
										<span class="ep-jump-key" aria-hidden="true"
											>{m.detail_episodes_jump_label()}</span
										>
										<span class="ep-jump-pill">
											<input
												class="jump-input"
												bind:this={jumpBox}
												type="number"
												min="1"
												max={jumpMax}
												step="1"
												placeholder={m.detail_episodes_jump_placeholder()}
												aria-label={m.detail_episodes_jump_placeholder()}
												bind:value={jumpInput}
												oninput={dropLook}
											/>
											<button
												type="submit"
												class="ep-jump-go"
												disabled={!jumpInput || episodesLoading || jumpLooking}
												aria-label={m.detail_episodes_jump_submit_aria_label()}
											>
												<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
													<path
														d="M9 5l7 7-7 7"
														fill="none"
														stroke="currentColor"
														stroke-width="2.5"
														stroke-linecap="round"
														stroke-linejoin="round"
													/>
												</svg>
											</button>
										</span>
									</form>
									<div
										class="ep-pager-mini"
										role="group"
										aria-label={m.detail_episodes_pager_aria_label()}
									>
										<button
											type="button"
											class="ep-pager-mini-btn"
											onclick={() => browseTo(pageBefore(pagerList, episodesPage))}
											disabled={episodesPage <= 1 || episodesLoading}
											aria-label={m.detail_episodes_pager_previous_aria_label()}
										>
											<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
												<path
													d="M15 5l-7 7 7 7"
													fill="none"
													stroke="currentColor"
													stroke-width="2.5"
													stroke-linecap="round"
													stroke-linejoin="round"
												/>
											</svg>
										</button>
										<button
											type="button"
											class="ep-pager-mini-btn"
											onclick={() => browseTo(nextPage)}
											disabled={nextPage === null || episodesLoading}
											aria-label={m.detail_episodes_pager_next_aria_label()}
										>
											<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
												<path
													d="M9 5l7 7-7 7"
													fill="none"
													stroke="currentColor"
													stroke-width="2.5"
													stroke-linecap="round"
													stroke-linejoin="round"
												/>
											</svg>
										</button>
									</div>
								</div>
							{/if}
						</div>
						<!--
				  No {#key episodesPage} wrapping the <ul>: that destroyed
				  the parent on every page change, taking the children with
				  it before their out: transitions could run, which is why
				  the previous build looked like an instant swap. Now the
				  <ul> stays mounted; the keyed each block (key=ep.id) does
				  the diff. Old LIs run out:settleOut, new LIs run
				  in:settle, with a stagger via per-index delay so episodes
				  land left-to-right, top-to-bottom.
				-->
						<ul class="ep-grid" aria-busy={episodes === null ? 'true' : undefined}>
							{#if episodes === null}
								<!-- Skeleton while fetch is in flight -->
								{#each Array.from({ length: skeletonTiles(stripCap, parsePageParam(page.url.searchParams, UI_PAGE_SIZE), UI_PAGE_SIZE) }, (_, k) => k) as i (i)}
									<li>
										<div class="ep-tile ep-tile-skel" aria-hidden="true">
											<div class="ep-thumb ep-thumb-skel"></div>
											<div class="ep-foot-skel"></div>
										</div>
									</li>
								{/each}
							{:else if episodes.length > 0}
								<!-- Real Kitsu data path; per-tile staggered enter for a
						     premium feel — tiles flow in left-to-right, top-to-bottom. -->
								<!-- A file that holds several episodes is one tile, at its
								     first: the others draw none of their own. -->
								{#each withoutJoinedTails(episodes, tileNumber, offered) as ep, i (ep.id)}
									{@const still = firstUnfailed([ep.thumbnail?.original], failedImages)}
									{@const thumb = imageProxyUrl(still)}
									{@const num = ep.number ?? ep.relative_number ?? null}
									{@const air =
										num !== null ? epAirState(num, airing) : { unaired: false as const }}
									{@const capGated =
										!air.unaired &&
										num !== null &&
										beyondOffered(num, playableEpisodeCount, offered)}
									{@const join = num === null ? null : joinStartingAt(num, offered)}
									{@const meta = tileMeta({
										unaired: air.unaired,
										hasThumb: Boolean(thumb),
										notListed: capGated && availability !== false,
										held: sourcesOn,
										length: join ? joinedMinutes(join) : (ep.length ?? null)
									})}
									<li
										class:ep-highlight={num !== null && num === highlightTile}
										data-ep-num={num ?? ''}
										in:settle={{ duration: 620, delay: i * 45 }}
										out:settleOut={{ duration: 320, delay: i * 18 }}
									>
										<button
											type="button"
											class="ep-tile"
											class:ep-tile-disabled={availability === false}
											class:ep-tile-recheck={capGated && availability !== false}
											class:ep-tile-unaired={air.unaired}
											aria-disabled={availability === false || airingIsPending}
											data-joined={join ? joinedRange(join) : undefined}
											title={air.unaired
												? m.detail_ep_unaired_recheck_tooltip()
												: availability === false
													? m.detail_ep_disabled_tooltip()
													: capGated
														? heldTooltip(sourcesOn)
														: join
															? m.detail_ep_joined_tooltip({ range: joinedRange(join) })
															: undefined}
											onclick={() => {
												// `aria-disabled` is advisory — it does not stop a click, and a
												// delisting leaves the tile cap-gated because it arrives without
												// a count. Without this the re-ask branch below would ask
												// the provider again about a show it just said it does not have.
												if (availability === false) return;
												if (airingIsPending) return;
												// Unaired is the schedule's word, and cached: ask again.
												if (air.unaired) return void onUnairedEpisode(num ?? 0);
												// Cap-gated is not "disabled": the count is a
												// mount-time snapshot, so re-ask before refusing.
												if (capGated) void onRecheckEpisode(num ?? 0);
												else void onPickEpisode(num ?? 0);
											}}
										>
											<span class="ep-thumb">
												{#if thumb}
													<img
														class="img-fade"
														use:fadeOnLoad
														src={thumb}
														alt=""
														loading="lazy"
														decoding="async"
														use:recordImageFailure={still}
													/>
												{:else if air.unaired}
													<span class="ep-thumb-placeholder ep-thumb-airs" aria-hidden="true">
														{unairedLabel(air.airsAt)}
													</span>
												{:else}
													<span class="ep-thumb-placeholder" aria-hidden="true">
														{num ? num.toString().padStart(2, '0') : '·'}
													</span>
												{/if}
												<span class="ep-frame-num" aria-hidden="true">
													<span class="ep-frame-num-key">{m.detail_episode_frame_num_key()}</span>
													<span class="ep-frame-num-val"
														>{join ? joinedRange(join) : (num ?? '?')}</span
													>
												</span>
											</span>
											<span class="ep-foot">
												<span class="ep-title">
													{ep.canonical_title ??
														fallbackTileTitle(
															num,
															(n) => m.detail_episode_title_fallback({ num: n }),
															(n) => m.detail_episode_extra_title_fallback({ num: n })
														)}
												</span>
												<span class="ep-meta">
													{#if meta?.kind === 'unaired' && air.unaired}
														<span class="ep-unaired-label">{unairedLabel(air.airsAt)}</span>
													{:else if meta?.kind === 'not-listed'}
														<span class="ep-not-listed-label">{m.detail_ep_not_listed()}</span>
													{:else if meta?.kind === 'held'}
														<span class="ep-not-listed-label ep-held-label">
															<span>{m.detail_ep_held()}</span>
															<span class="ep-held-again">{m.detail_ep_held_again()}</span>
														</span>
													{:else if meta?.kind === 'length'}<span
															>{m.detail_episode_length_suffix({
																minutes: String(meta.minutes)
															})}</span
														>{/if}
												</span>
											</span>
										</button>
									</li>
								{/each}
							{:else if showEpPlaceholders}
								<!-- Fallback: no episodes to show and nothing to pad them
						     with (no count known, or a read that failed). Numbered
						     tiles for the page's own episodes, up to the announced
						     count when there is one, so the user isn't blocked from
						     poking the panel ($lib/detail/episode-skeleton). -->
								<!-- A file that holds several episodes is one tile here too. -->
								{#each withoutJoinedTails(epPlaceholderNumbers, (k) => k, offered) as n, i (n)}
									{@const air = epAirState(n, airing)}
									{@const join = joinStartingAt(n, offered)}
									{@const capGated =
										!air.unaired && beyondOffered(n, playableEpisodeCount, offered)}
									<!-- With the sources on, a held episode and a joined file
									     say what they say on the main grid. -->
									{@const heldHere = sourcesOn && capGated && availability !== false}
									{@const fileMinutes = join ? joinedMinutes(join) : null}
									<li
										class:ep-highlight={n === highlightTile}
										data-ep-num={n}
										in:settle={{ duration: 580, delay: i * 40 }}
										out:settleOut={{ duration: 300, delay: i * 16 }}
									>
										<button
											type="button"
											class="ep-tile"
											class:ep-tile-disabled={availability === false}
											class:ep-tile-recheck={capGated && availability !== false}
											class:ep-tile-unaired={air.unaired}
											aria-disabled={availability === false || airingIsPending}
											data-joined={join ? joinedRange(join) : undefined}
											title={air.unaired
												? m.detail_ep_unaired_recheck_tooltip()
												: availability === false
													? m.detail_ep_disabled_tooltip()
													: capGated
														? heldTooltip(sourcesOn)
														: join
															? m.detail_ep_joined_tooltip({ range: joinedRange(join) })
															: undefined}
											onclick={() => {
												// `aria-disabled` is advisory — it does not stop a click, and a
												// delisting leaves the tile cap-gated because it arrives without
												// a count. Without this the re-ask branch below would ask
												// the provider again about a show it just said it does not have.
												if (availability === false) return;
												if (airingIsPending) return;
												if (air.unaired) return void onUnairedEpisode(n);
												if (capGated) void onRecheckEpisode(n);
												else void onPickEpisode(n);
											}}
										>
											<span class="ep-thumb">
												{#if air.unaired}
													<span class="ep-thumb-placeholder ep-thumb-airs" aria-hidden="true">
														{unairedLabel(air.airsAt)}
													</span>
												{:else}
													<span class="ep-thumb-placeholder" aria-hidden="true">
														{n.toString().padStart(2, '0')}
													</span>
												{/if}
												<span class="ep-tag" aria-hidden="true">
													<span class="ep-tag-key">{m.detail_episode_frame_num_key()}</span>
													<span class="ep-tag-num">{join ? joinedRange(join) : n}</span>
												</span>
											</span>
											<span class="ep-foot">
												<span class="ep-title"
													>{m.detail_episode_placeholder_title({ num: String(n) })}</span
												>
												<span class="ep-meta">
													{#if heldHere}
														<span class="ep-not-listed-label ep-held-label">
															<span>{m.detail_ep_held()}</span>
															<span class="ep-held-again">{m.detail_ep_held_again()}</span>
														</span>
													{:else if fileMinutes}{m.detail_episode_length_suffix({
															minutes: String(fileMinutes)
														})}{:else}{m.detail_episode_placeholder_meta()}{/if}
												</span>
											</span>
										</button>
									</li>
								{/each}
							{/if}
						</ul>
						<!-- Mounted with the grid, so a screen reader hears each
						     failed read: the note below reads the same after a Try
						     again that fails again. -->
						<p class="ep-grid-status" role="status" aria-live="polite" aria-atomic="true">
							{#if episodesSaid === 'failed'}{m.detail_episodes_error_message()}{/if}
						</p>
						{#if episodesError}
							<p class="ep-grid-foot ep-grid-foot-warn">
								{m.detail_episodes_error_message()}
							</p>
							<!-- Asked again only from here, or by coming back to
							     the page: the page never asks again on its own. The
							     button leaves as the episodes land; focus it held
							     goes to the section's heading. -->
							<button
								type="button"
								class="ep-grid-retry"
								aria-disabled={episodesLoading ? 'true' : undefined}
								use:keepEpisodesFocus
								onclick={retryEpisodes}
							>
								{m.detail_episodes_retry()}
							</button>
						{:else if episodes === null || episodes.length > 0}
							<!-- Under the placeholder too: the credit's line is then
							     already there when the episodes land, and what follows
							     the list stays where it stood. -->
							<p class="ep-grid-foot">{m.detail_episodes_source_credit()}</p>
						{/if}
					</div>
				{/if}
			</section>

			<!-- Similar titles strip — placeholder for AniList recommendations.
		     Today: re-uses kitsuSearch with the canonical title's first
		     1-2 words to surface franchise neighbours / look-alikes. -->
			{#if similarShown.length > 0}
				<section class="similar">
					<Strip
						eyebrow={m.detail_similar_strip_eyebrow()}
						caption={m.detail_similar_strip_caption()}
					>
						{#each similarShown as hit (hit.id)}
							<PosterCard anime={hit} />
						{/each}
					</Strip>
				</section>
			{/if}
		</div>
	{/if}
	{#if linkSession.offer}
		<LinkShowDialog
			open={linkSession.open}
			returnFocus={() => changeButton}
			savedTitle={linkSession.offer.entry.title}
			episode={linkSession.episode}
			unitRange={linkSession.unit.range}
			unitLast={linkSession.unit.last}
			currentLabel={m.detail_link_shown_now()}
			candidates={linkSession.candidates}
			failed={linkSession.failed}
			chosen={linkSession.chosen}
			warnings={linkSession.warnings}
			rowCount={linkSession.group?.length ?? null}
			busy={linkSession.busy}
			error={linkSession.error}
			onSearch={(q) => void linkSession.search(q)}
			onChoose={(c) => linkSession.choose(c)}
			onConfirm={() => void linkSession.confirm()}
			onCancel={() => linkSession.cancel()}
		/>
	{/if}
</main>

<LoadingOverlay modal visible={actionBusy || resumeWaiting} progress={actionProgress} />

{#if playFailure}
	<ErrorOverlay
		headline={playFailureHeadline(
			singleVideo,
			playFailure.episode,
			joinStartingAt(playFailure.episode, offered)?.last ?? null
		)}
		body={playFailure.message}
		onDismiss={() => (playFailure = null)}
	/>
{/if}

{#if noDubOffer}
	<!-- Not a failure: what is so, and the one way on. -->
	<ErrorOverlay
		headline={dubNoneCopy(singleVideo).headline}
		body={dubNoneCopy(singleVideo).body}
		onDismiss={() => (noDubOffer = null)}
		pickLabel={m.play_dub_none_watch_subbed()}
		onPick={() => {
			const offer = noDubOffer;
			noDubOffer = null;
			if (offer) void startPlay(offer.episode, offer.place, 'sub');
		}}
	/>
{/if}

<DownloadConfirm
	bind:open={downloadModalOpen}
	args={downloadArgs}
	single={singleVideo}
	defaultDir={downloadDefaultDir}
	availableEpisodes={downloadLast}
	showThisEpisode={false}
	countPending={downloadCheck.out || airingIsPending}
	countAwaited={downloadCountAwaited}
	countUnchecked={countUnread({
		unchecked: downloadCheck.unchecked,
		list: {
			read: kitsuPageCache.has(1),
			failed: episodesError !== null,
			givenUp: downloadListWait.givenUp
		}
	})}
	noneHere={noneHere({
		none: downloadCheck.none,
		mode: audio,
		otherAudio: noticeOtherAudio,
		showThisEpisode: false
	})}
	waitToStart={downloadWait}
	returnFocus={() => downloadButton}
	onClose={() => (downloadModalOpen = false)}
/>

<style>
	.page {
		/* Route root spans the full main-area so the hero can paint
		   edge-to-edge on ultrawides. The capped reading column lives
		   on `.content` below. */
		padding-block-end: var(--space-8);
		/* Page-enter animation — a soft fade + lift so navigating into a
		   detail page doesn't feel like a hard cut. Under reduced motion
		   tokens.css takes it off. */
		animation: detail-page-enter var(--dur-slow) var(--ease-out-soft) both;
	}

	/* Capped reading column for everything below the hero. The banner
	   stays cinematic (full main-area), while the content stays
	   deliberate at 90rem so titles, synopsis and episode tiles don't
	   sprawl across an ultrawide. */
	.content {
		max-inline-size: 90rem;
		margin-inline: auto;
	}
	@keyframes detail-page-enter {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	/* — Masthead: poster hangs into hero. */
	.masthead {
		display: grid;
		grid-template-columns: minmax(12rem, 16rem) 1fr;
		gap: var(--space-7);
		padding-inline: var(--space-6);
		/* Pull deep into the hero's faded zone — the bottom ~30% of
		   the banner fades via mask-image, and the masthead text
		   should sit inside that fade so the banner reads as
		   continuing behind the metadata, not just stopping above
		   it. The rise matches the fade region at typical viewports. */
		margin-block-start: calc(-1 * var(--hero-masthead-rise));
		align-items: end;
		position: relative;
	}
	@media (max-inline-size: 720px) {
		.masthead {
			grid-template-columns: 1fr;
			margin-block-start: calc(-1 * var(--space-8));
		}
	}
	.poster-frame {
		/* At the masthead's top, whatever stands beside it: text taller
		   than the poster (a narrow window, a long title, a longer
		   language) grows down past its foot rather than dropping it.
		   The placeholder's text is shorter than any page's, so a
		   poster aligned to the text's foot dropped as the page landed. */
		align-self: start;
		position: relative;
		aspect-ratio: var(--poster-aspect);
		background: var(--ink-100);
		border-radius: var(--radius-card);
		overflow: hidden;
		box-shadow:
			0 1px 0 1px color-mix(in oklab, var(--accent) 40%, transparent),
			var(--shadow-card-hover);
		transform: translateY(calc(-1 * var(--space-6)));
		animation: poster-in var(--dur-slow) var(--ease-out-elastic) both;
	}
	@keyframes poster-in {
		from {
			opacity: 0;
			transform: translateY(0) scale(0.96);
		}
		to {
			opacity: 1;
			transform: translateY(calc(-1 * var(--space-6))) scale(1);
		}
	}
	.poster-img {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	.poster-placeholder {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		padding: var(--space-4);
		background: linear-gradient(180deg, var(--ink-100), var(--ink-050));
	}
	.poster-placeholder-title {
		font-family: var(--font-body);
		font-weight: 600;
		font-size: var(--type-display-m);
		color: var(--bone-200);
		text-align: center;
	}

	.masthead-text {
		padding-block-end: var(--space-2);
	}

	.eyebrow {
		margin: 0 0 var(--space-3);
	}
	.eyebrow-rule {
		/* masthead eyebrow rides the per-show accent for theming punch. */
		background: var(--accent);
	}

	.title {
		margin: 0 0 var(--space-5);
		font-family: var(--font-display);
		font-size: clamp(2rem, 4.4vw, var(--type-display-xl));
		line-height: var(--leading-tight);
		letter-spacing: var(--tracking-display);
		color: var(--bone-100);
		font-style: italic;
		animation: text-in var(--dur-med) var(--ease-out-soft) both;
		animation-delay: 60ms;
	}
	@keyframes text-in {
		from {
			opacity: 0;
			transform: translateY(6px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	/* The history line a guessed card's page carries: it takes its
	   room from the title's own margin, held from the first paint. */
	.title-noted {
		margin-block-end: var(--space-2);
	}
	.guess-note {
		display: flex;
		align-items: baseline;
		column-gap: var(--space-2);
		min-inline-size: 0;
		min-block-size: calc(var(--type-meta) * var(--leading-prose));
		margin: 0 0 var(--space-5);
		font-size: var(--type-meta);
		line-height: var(--leading-prose);
		color: var(--bone-300);
	}
	/* One line, whatever the title: the saved title gives way, the ask
	   and its button never do, and nothing below moves when it lands. */
	.guess-note > * {
		animation: text-in var(--dur-med) var(--ease-out-soft) both;
	}
	/* The app's one mark for a guess ($lib/components/GuessMark). */
	.guess-note :global(.guess-mark) {
		align-self: center;
		color: color-mix(in oklab, var(--accent) 85%, var(--bone-100));
	}
	.guess-note-text {
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.guess-note-ask {
		flex: none;
		color: var(--bone-400);
	}
	.guess-note-change {
		flex: none;
		padding: 2px 0;
		margin-block: -2px;
		border: 0;
		background: none;
		font: inherit;
		color: var(--bone-200);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--accent) 70%, transparent);
		text-underline-offset: 0.2em;
		cursor: pointer;
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.guess-note-change:not(:disabled):hover,
	.guess-note-change:focus-visible {
		color: var(--bone-100);
		text-decoration-color: var(--accent);
	}
	/* Until the page has what Play reads, and while a press waits for
	   the row Play goes on from: the picker names an episode by them. */
	.guess-note-change:disabled {
		color: var(--bone-400);
		cursor: progress;
	}

	/* — Action row. */
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		margin-block-end: var(--space-5);
	}
	/* The busy group around the buttons' placeholders, laid out as if
	   it were not there: the placeholders are the row's items, as the
	   buttons will be. */
	.action-skels {
		display: contents;
	}
	/* A button's placeholder: the button's own box and words, the words
	   not drawn, filled as the page's other placeholders are. */
	.btn.action-skel {
		border-color: transparent;
		pointer-events: none;
		background: linear-gradient(
			90deg,
			color-mix(in oklab, var(--ink-200) 40%, transparent),
			color-mix(in oklab, var(--ink-300) 50%, transparent),
			color-mix(in oklab, var(--ink-200) 40%, transparent)
		);
		background-size: 200% 100%;
		animation: action-skel-pulse 1.4s ease-in-out infinite;
	}
	.action-skel > * {
		visibility: hidden;
	}
	@keyframes action-skel-pulse {
		0% {
			background-position: 0% 50%;
		}
		100% {
			background-position: -200% 50%;
		}
	}
	.unavailable {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		margin: 0 0 var(--space-5);
		padding: var(--space-3) var(--space-4);
		background: color-mix(in oklab, var(--ink-100) 60%, transparent);
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-card);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-200);
	}
	.unavailable > [aria-hidden] {
		color: var(--bone-400);
		font-family: var(--font-mono);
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
	/* btn-primary is no longer used here — Play episode 1 uses
	   .btn-glass with --btn-glow=var(--accent). Removed to satisfy the
	   unused-selector check; restore if a future button needs the flat
	   accent background. */
	.btn-outline {
		color: var(--bone-100);
		border-color: var(--bone-300);
	}
	.btn-outline:hover {
		border-color: var(--bone-100);
	}
	/* — Segmented controls (sub/dub, version). */
	.controls {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-5);
		align-items: center;
		margin-block-end: var(--space-5);
	}
	.seg-group {
		display: inline-flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
	}
	.seg-label {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.seg {
		display: inline-flex;
		border: 1px solid var(--ink-300);
		border-radius: 2px;
		overflow: hidden;
	}
	.seg-btn {
		padding: var(--space-2) var(--space-4);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
		background: transparent;
		border: 0;
		border-inline-end: 1px solid var(--ink-300);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.seg-btn:last-child {
		border-inline-end: 0;
	}
	/* Inside the button's box: the track clips what overflows it. The
	   chosen button, whose fill is the accent, rings the same: the
	   ring's dark band parts its blue from the fill. */
	.seg-btn:focus-visible {
		box-shadow: var(--ring-inset);
		/* A forced-colours theme's outline (tokens.css), inside too. */
		--ring-forced-offset: -4px;
	}
	.seg-btn:hover:not(:disabled):not(.active) {
		color: var(--bone-100);
	}
	.seg-btn.active {
		background: var(--accent);
		color: var(--ink-000);
	}
	.seg-btn:disabled {
		opacity: 0.5;
		cursor: progress;
	}
	.seg-scope {
		color: var(--accent, var(--bone-300));
	}
	.seg-error {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		color: var(--accent-oxblood);
	}

	/* — Meta row: stat strip with fixed min-width per pill so
	   "Year / Episodes / Rating / Age / Rank" lay out as a tabular
	   row, not a stretchy flex line. Separators are 1px accent-
	   tinted rules — more intentional than the previous near-
	   invisible ink-200 hairline. */
	.meta-row {
		margin: 0;
		padding: var(--space-4) 0 0;
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4) 0; /* row gap only — column spacing comes from per-pill padding */
		border-block-start: 1px solid var(--accent);
	}
	.meta-pill {
		display: inline-flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-1);
		flex: 0 0 auto;
		min-inline-size: 7rem;
		padding-inline: var(--space-5);
		text-align: center;
		/* Each pill carries a leading separator. The first pill in the
		   strip drops it (selector below). When the strip wraps, the
		   first pill of subsequent rows keeps its leading rule, which
		   acts as a row-start anchor — visually fine for an editorial
		   stat strip. */
		border-inline-start: 1px solid color-mix(in oklab, var(--accent) 35%, var(--ink-200));
	}
	.meta-pill:first-child {
		padding-inline-start: 0;
		border-inline-start: 0;
	}
	.meta-key {
		font-family: var(--font-body);
		font-size: 0.75rem; /* 12px */
		font-weight: 600;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.meta-val {
		font-family: var(--font-body);
		font-size: var(--type-body-l);
		font-weight: 500;
		color: var(--bone-100);
	}
	.meta-val.num {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		letter-spacing: 0;
	}
	.meta-faint {
		color: var(--bone-300);
		font-size: var(--type-meta);
		margin-inline-start: 2px;
	}
	.star {
		color: var(--accent);
		margin-inline-end: 4px;
	}

	/* — Action notice (inline status banner under masthead). */
	.action-notice {
		margin: var(--space-6) var(--space-6) 0;
		padding: var(--space-3) var(--space-4);
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-100);
		background: color-mix(in oklab, var(--accent) 6%, var(--ink-050));
		border-inline-start: 2px solid var(--accent);
		animation: text-in var(--dur-med) var(--ease-out-soft) both;
	}
	/* "NOTE" stays a small uppercase badge — that's a label, not a sentence. */
	.action-notice-key {
		font-family: var(--font-body);
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.action-notice-rule {
		inline-size: 1.5rem;
		block-size: 1px;
		background: color-mix(in oklab, var(--bone-100) 30%, transparent);
	}

	/* — Body: vertical stack of synopsis → episodes. The earlier 2-col
	     layout produced an imbalance whenever one block was much taller
	     than the other. Stacked, both panels span the full editorial
	     column width and never compete for vertical alignment.
	     Container is the wide cap (matches the hero above), so widescreens
	     don't leave huge empty side margins. The synopsis used to cap
	     at 70ch for prose readability, but that left a ragged disjoint
	     against the much-wider episode grid below. Now both blocks share
	     the full body width — synopsis is short enough that the wider
	     line length doesn't hurt comprehension, and the collapsed
	     preview shows more text in the same vertical space. */
	.body {
		display: flex;
		flex-direction: column;
		gap: var(--space-8);
		max-inline-size: var(--content-max-wide);
		margin: var(--space-7) auto 0;
		padding-inline: var(--space-8);
	}

	.body-col-prose {
		inline-size: 100%;
	}
	.section-eyebrow {
		margin: 0 0 var(--space-4);
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-200);
		font-weight: 600;
	}
	/* Synopsis — collapsed by default to a 5-line preview with a soft
	   gradient fade at the bottom; expands on user click. The font is
	   bumped a notch (display-m, was body-l) so the prose feels like a
	   proper editorial spread instead of body chrome. */
	.prose-wrap {
		position: relative;
		max-block-size: 9.5rem;
		overflow: hidden;
		transition: max-block-size var(--dur-slow) var(--ease-out-soft);
	}
	.prose-wrap.expanded {
		max-block-size: 200rem;
	}
	.prose {
		margin: 0;
		font-family: var(--font-body);
		font-size: var(--type-body-l);
		line-height: 1.55;
		color: color-mix(in oklab, var(--bone-100) 85%, transparent);
	}
	.prose-fade {
		position: absolute;
		inset-block-end: 0;
		inset-inline: 0;
		block-size: 4rem;
		background: linear-gradient(180deg, transparent 0%, var(--ink-000) 90%);
		pointer-events: none;
		transition: opacity var(--dur-fast) var(--ease-out-soft);
	}
	.prose-wrap.expanded .prose-fade {
		opacity: 0;
	}
	.prose-toggle {
		margin-block-start: var(--space-3);
		padding: 4px 0;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-200);
		border-block-end: 1px solid var(--bone-300);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft);
	}
	.prose-toggle:hover {
		color: var(--bone-100);
		border-block-end-color: var(--bone-100);
	}
	.prose-empty {
		margin: 0;
		font-family: var(--font-body);
		color: var(--bone-300);
	}

	/* — Episodes panel. Auto-fill grid that adapts to the viewport:
	     ~3-4 columns at standard widths, 4-5 at widescreen. Tiles always
	     ≥ 18rem wide so thumbnails stay readable and titles fit. */
	.body-col-episodes {
		inline-size: 100%;
	}
	.ep-grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
		gap: var(--space-4);
	}
	/* Tile is now thumbnail-led: 16:9 image at top, mono-numeral overlay
	   tag in the corner, title + duration in the foot. Forward-compatible
	   with future episodes with no thumbnail (placeholder gradient
	   showing the episode number). */
	.ep-tile {
		inline-size: 100%;
		display: grid;
		grid-template-rows: auto 1fr;
		gap: 0;
		padding: 0;
		text-align: start;
		background: var(--ink-050);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-card);
		overflow: hidden;
		/* Origin sits low so scale-up on hover lifts upward toward the
		   poster + thumbnail rather than pushing into the next row. */
		transform-origin: 50% 80%;
		opacity: 1;
		/* Default opacity transition is the SLOW return — when the
		   highlight class is removed from the parent grid, sibling
		   tiles fade back to full over 1.4s, so the spotlight ends
		   with a graceful unwind, not a hard cut. The fast dim-in
		   duration is set on the active rule below. */
		transition:
			transform var(--dur-med) var(--ease-out-elastic),
			border-color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-med) var(--ease-out-soft),
			opacity var(--spotlight-fade, 1.4s) var(--ease-out-soft);
	}
	.ep-tile:hover:not(.ep-tile-disabled) {
		/* More expressed pop: lift, scale, accent-tinted shadow halo. */
		transform: translateY(-4px) scale(1.04);
		z-index: 1;
		border-color: color-mix(in oklab, var(--accent) 80%, var(--ink-300));
		box-shadow:
			0 12px 28px -6px color-mix(in oklab, var(--accent) 28%, transparent),
			0 4px 10px -4px rgb(0 0 0 / 0.45);
	}

	/* Under the mouse, a tile the keyboard focused keeps the app's ring
	   in front of its hover shadow, which replaced it. */
	.ep-tile:focus-visible:hover:not(.ep-tile-disabled) {
		box-shadow:
			var(--ring),
			0 12px 28px -6px color-mix(in oklab, var(--accent) 28%, transparent),
			0 4px 10px -4px rgb(0 0 0 / 0.45);
	}

	.ep-tile:hover:not(.ep-tile-disabled) .ep-thumb img {
		filter: brightness(1);
	}

	/* Availability gate — when the provider doesn't index the show, the
	   tiles still render (Kitsu metadata) but as read-only thumbs. */
	/* Dimmed through the filter, not `opacity`: a spotlight's rule sets
	   the other tiles' opacity, under reduced motion to full, and the
	   tile's opacity carries the spotlight's slow fade back, which an
	   episode turning unplayable does not take. */
	.ep-tile-disabled {
		cursor: not-allowed;
		filter: opacity(0.55) saturate(0.6);
	}

	/* Aired, but above the episode count the provider last reported. Its
	   picture dims as far as an uncatalogued tile's — the episode
	   genuinely is not streamable yet — but it keeps the pointer and the
	   hover lift, because clicking it re-asks the provider. `not-allowed`
	   here would deny the one affordance the tile exists to offer. */
	.ep-tile-recheck {
		cursor: pointer;
	}

	/* Unaired episodes: visible so the season's shape stays readable,
	   and dimmer than a recheck tile — the schedule says the episode is
	   not out. But the schedule is cached, so a click checks it again:
	   the tile keeps the pointer and the hover lift, like
	   `.ep-tile-recheck`. */
	.ep-tile-unaired {
		cursor: pointer;
	}

	/* Both stay clickable, so their words stay readable: the picture
	   dims and the title steps down a tier, where fading the whole tile
	   took the title to 3.9:1 and the meta line under it to 1.9:1. A
	   tile that is also disabled keeps fading whole through
	   `.ep-tile-disabled`, so these rules leave it alone. Hover lifts
	   the brightness as on any tile but keeps the desaturation. */
	.ep-tile-recheck:not(.ep-tile-disabled) .ep-thumb img {
		opacity: 0.55;
		filter: brightness(0.85) saturate(0.6);
	}
	.ep-tile-unaired:not(.ep-tile-disabled) .ep-thumb img {
		opacity: 0.45;
		filter: brightness(0.85) saturate(0.35);
	}
	.ep-tile-recheck:not(.ep-tile-disabled):hover .ep-thumb img {
		filter: brightness(1) saturate(0.6);
	}
	.ep-tile-unaired:not(.ep-tile-disabled):hover .ep-thumb img {
		filter: brightness(1) saturate(0.35);
	}
	.ep-tile-recheck:not(.ep-tile-disabled) .ep-title,
	.ep-tile-unaired:not(.ep-tile-disabled) .ep-title {
		color: var(--bone-300);
	}
	/* With no picture to dim, the placeholder loses its accent warmth
	   and its words step down to the faintest tier, which still clears
	   AA on ink-100 (5.4:1). The frame number follows them; it sits on
	   the darkest part of the scrim. */
	.ep-tile-recheck:not(.ep-tile-disabled) .ep-thumb-placeholder,
	.ep-tile-unaired:not(.ep-tile-disabled) .ep-thumb-placeholder {
		background: var(--ink-100);
		color: var(--bone-400);
	}
	.ep-tile-recheck:not(.ep-tile-disabled, :hover)
		.ep-thumb:has(.ep-thumb-placeholder)
		:is(.ep-frame-num-key, .ep-frame-num-val),
	.ep-tile-unaired:not(.ep-tile-disabled, :hover)
		.ep-thumb:has(.ep-thumb-placeholder)
		:is(.ep-frame-num-key, .ep-frame-num-val) {
		color: var(--bone-400);
	}
	/* Capitals, the text's own and not asked of the face: many faces
	   carry small capitals for Latin letters alone, so on those (the
	   machine's, before the app shipped its own) the Russian label
	   stayed lower-case beside an English one in small capitals. They are the size of the line they
	   stand on, the scale's smallest step, like the length on the tile
	   beside them: set at two thirds of it they were 8px, too small to
	   read. The space between letters is the line's. */
	.ep-unaired-label,
	.ep-not-listed-label {
		text-transform: uppercase;
	}
	/* A tile that cannot be played right now says so, and says what a
	   click does, both always written: a dimmed tile alone reads as
	   dead. What is so is the line's faint tier; what a click does
	   takes the title's. */
	.ep-held-label {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.ep-held-again {
		color: var(--bone-200);
	}
	/* Center-of-tile variant: the airs info takes the number's place
	   (the episode number stays visible in the corner tag). Sized to
	   read at a glance without shouting like the display-size digits. */
	.ep-thumb-airs {
		font-family: inherit;
		font-size: 1.05rem;
		font-weight: 600;
		letter-spacing: 0.03em;
		line-height: 1.3;
		text-align: center;
		padding-inline: 0.75rem;
		text-wrap: balance;
	}

	/* Spotlight: while the grid contains a highlighted tile, every
	   non-highlighted tile dims to 0.35. Dim-in is fast (0.4s) so the
	   spotlight engages decisively; the dim-out is the longer 1.4s
	   transition on `.ep-tile` itself, so when the highlight class
	   clears the surrounding tiles fade back up gradually instead of
	   snapping. The rule sets only the opacity's duration, which
	   `.ep-tile`'s own list reads, rather than a list of its own: a
	   transition list is replaced whole, and a dimmed tile keeps easing
	   its hover lift and edge. */
	.ep-grid:has(li.ep-highlight) li:not(.ep-highlight) .ep-tile {
		opacity: 0.35;
		--spotlight-fade: 0.4s;
	}

	/* Jump highlight: when the user submits the Jump field, the matching
	   tile pulses an accent ring twice and stays ringed for ~3.2s so the
	   user sees "this is the one you asked for." Class is auto-removed
	   by the script. Mirrors the prior Continue Watching deep-link cue. */
	.ep-grid li.ep-highlight .ep-tile {
		border-color: color-mix(in oklab, var(--accent) 90%, var(--bone-100));
		box-shadow:
			0 0 0 2px color-mix(in oklab, var(--accent) 80%, transparent),
			0 16px 32px -8px color-mix(in oklab, var(--accent) 38%, transparent);
		animation: ep-highlight-pulse 1.6s ease-out 2;
	}
	/* The jumped-to tile, focused while it is highlighted: the app's
	   ring and no pulse. The highlight's shadow and its pulses are a
	   ring in the show's colour where the app's goes, and an animation
	   outranks a focus rule. Its edge goes back to a tile's own too:
	   in the show's colour it is a second line inside the ring. The
	   tiles around it stay dimmed, which still says which one it is. */
	.ep-grid li.ep-highlight .ep-tile:focus-visible {
		border-color: var(--ink-200);
		box-shadow: var(--ring);
		animation: none;
	}
	@keyframes ep-highlight-pulse {
		0% {
			box-shadow:
				0 0 0 0 color-mix(in oklab, var(--accent) 70%, transparent),
				0 0 0 0 color-mix(in oklab, var(--accent) 30%, transparent);
		}
		35% {
			box-shadow:
				0 0 0 4px color-mix(in oklab, var(--accent) 70%, transparent),
				0 0 24px 4px color-mix(in oklab, var(--accent) 35%, transparent);
		}
		100% {
			box-shadow:
				0 0 0 2px color-mix(in oklab, var(--accent) 70%, transparent),
				0 16px 32px -8px color-mix(in oklab, var(--accent) 30%, transparent);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ep-grid:has(li.ep-highlight) li:not(.ep-highlight) .ep-tile {
			opacity: 1;
		}
	}

	.ep-thumb {
		position: relative;
		display: block;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		background: var(--ink-100);
	}
	/* Bottom scrim under the frame-number — keeps the oversized "EP 24"
	   readable on bright thumbnails without painting a chip. Pseudo-
	   element sits between the img and the frame-num via the .ep-thumb
	   layering. */
	.ep-thumb::after {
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
	}
	.ep-tile:hover .ep-thumb::after {
		opacity: 1;
	}
	.ep-thumb img {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		filter: brightness(0.85);
		/* Opacity: the fade in on load (.img-fade, tokens.css). */
		transition:
			filter var(--dur-med) var(--ease-out-soft),
			opacity var(--dur-med) var(--ease-out-soft);
	}
	.ep-thumb-placeholder {
		display: grid;
		place-items: center;
		inline-size: 100%;
		block-size: 100%;
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: var(--type-display-m);
		color: var(--bone-300);
		background: linear-gradient(
			135deg,
			var(--ink-100),
			color-mix(in oklab, var(--accent) 18%, var(--ink-100))
		);
	}
	/* Episode frame-number — film-print style. The number lives in the
	   bottom-left of the thumb, oversized mono numeral, no chip
	   background. A subtle gradient scrim on the thumb keeps it legible
	   against any image. On hover the numeral lifts + tints accent —
	   reads as part of the card composition, not a tag glued on. */
	.ep-frame-num {
		position: absolute;
		inset-block-end: var(--space-3);
		inset-inline-start: var(--space-3);
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		line-height: 1;
		pointer-events: none;
		filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.65));
		transition:
			transform var(--dur-med) var(--ease-out-elastic),
			filter var(--dur-fast) var(--ease-out-soft);
		z-index: 1;
	}
	.ep-frame-num-key {
		font-family: var(--font-body);
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.18em;
		text-transform: uppercase;
		color: color-mix(in oklab, var(--bone-100) 75%, transparent);
		margin-block-end: 2px;
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.ep-frame-num-val {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: 2.25rem; /* 36px */
		font-weight: 700;
		color: var(--bone-100);
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.ep-tile:hover .ep-frame-num {
		transform: translateY(-4px);
		filter: drop-shadow(0 0 8px color-mix(in oklab, var(--accent) 50%, transparent));
	}
	.ep-tile:hover .ep-frame-num-val {
		color: var(--accent);
	}
	.ep-tile:hover .ep-frame-num-key {
		color: var(--bone-100);
	}
	.ep-foot {
		display: grid;
		gap: var(--space-1);
		padding: var(--space-3) var(--space-4);
		min-block-size: 5rem;
	}
	.ep-title {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		font-family: var(--font-body);
		font-size: 0.9375rem; /* 15px */
		font-weight: 500;
		line-height: 1.3;
		color: var(--bone-100);
	}
	.ep-meta {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-meta);
		color: var(--bone-400);
	}

	/* Skeleton + empty states for the episodes panel. */
	.ep-tile-skel {
		cursor: default;
	}
	.ep-thumb-skel {
		aspect-ratio: 16 / 9;
		background: var(--ink-100);
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	/* As tall as a tile's foot (`.ep-foot`) with its one-line title,
	   so the placeholder's rows end where the page's do. */
	.ep-foot-skel {
		min-block-size: 5rem;
		background: var(--ink-050);
	}

	/* Caption beneath the grid — sentence chrome (body sans, normal case)
	   so it reads as a footnote, not a tiny mono uppercase eyebrow. The
	   earlier styling buried the warning state in particular. */
	.ep-grid-foot {
		margin-block-start: var(--space-4);
		margin-block-end: 0;
		font-family: var(--font-body);
		font-size: var(--type-meta);
		font-weight: 500;
		color: var(--bone-300);
	}
	.ep-grid-foot-warn {
		color: var(--accent-oxblood);
		font-weight: 500;
	}
	/* The status region is heard, not seen: the note says the same on
	   screen. */
	.ep-grid-status {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	/* The note's Try again: the search folio's paging action, at the
	   foot of the grid. */
	.ep-grid-retry {
		margin-block-start: var(--space-3);
		padding: 6px var(--space-4);
		background: transparent;
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-pill);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		font-weight: 500;
		color: var(--bone-100);
		cursor: pointer;
		transition:
			border-color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.ep-grid-retry:hover {
		border-color: var(--bone-300);
	}
	.ep-grid-retry[aria-disabled='true'] {
		color: var(--bone-400);
		cursor: progress;
	}

	/* Episode panel controls: jump-to-N input + prev/next pager. Sits
	   between the section header and the grid. Replaces the additive
	   load-more pattern (which made 500-episode shows render a vertical
	   wall on the page). */
	/* Single horizontal toolbar — jump on the left, range + pager on the
	   right. Avoids the previous "debug UI" feel of three rows of
	   scattered controls. Below 600px it stacks so nothing crushes. */
	.ep-toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-4);
		/* As tall as the jump field (`.ep-jump-pill`), which arrives with
		   the first page of episodes: the heading and the list under it
		   then stay where they stood. */
		min-block-size: 2rem;
		margin-block-end: var(--space-5);
	}
	@media (max-inline-size: 600px) {
		.ep-toolbar {
			flex-direction: column;
			align-items: stretch;
		}
	}
	.ep-toolbar-left,
	.ep-toolbar-right {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.ep-toolbar-right {
		gap: var(--space-4);
	}

	/* Jump control — same vocabulary as the page-state display:
	   uppercase eyebrow label outside, marquee-style numerals inside
	   the pill, the app's ring on focus, embedded chevron submit. */
	.ep-jump {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
	}
	.ep-jump-key {
		font-family: var(--font-body);
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--bone-300);
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.ep-jump:focus-within .ep-jump-key {
		color: var(--bone-200);
	}
	.ep-jump-pill {
		display: inline-flex;
		align-items: center;
		inline-size: 8.5rem;
		block-size: 2rem;
		padding-inline-start: var(--space-3);
		padding-inline-end: 4px;
		border-radius: var(--radius-pill);
		background: color-mix(in oklab, var(--bone-100) 7%, transparent);
		border: 1px solid color-mix(in oklab, var(--bone-100) 28%, transparent);
		transition:
			border-color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-med) var(--ease-out-soft);
	}
	/* Holding focus, the pill keeps its resting edge and takes no
	   glow: the app's ring (below) is what marks it, in the app's
	   colour on every show's page. */
	.ep-jump-pill:focus-within {
		background: color-mix(in oklab, var(--bone-100) 10%, transparent);
	}
	/* The app's ring on the pill while its field has focus: the field
	   turns its own off. The Go button inside it rings itself. */
	.ep-jump-pill:has(.jump-input:focus-visible) {
		box-shadow: var(--ring);
	}
	.jump-input {
		flex: 1;
		min-inline-size: 0; /* let the input shrink inside the pill */
		padding: 0;
		background: transparent;
		border: 0;
		outline: 0;
		color: var(--bone-100);
		/* Numerals match the page-state marquee voice — bold mono so
		   typed input feels like data on a projector display. */
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: var(--type-body);
		font-weight: 600;
	}
	.jump-input::placeholder {
		font-family: var(--font-body);
		font-weight: 400;
		font-size: var(--type-meta);
		letter-spacing: 0;
		color: color-mix(in oklab, var(--bone-100) 55%, transparent);
	}
	.jump-input::-webkit-inner-spin-button,
	.jump-input::-webkit-outer-spin-button {
		appearance: none;
	}
	/* The pill carries the app's ring for the field (above), so the
	   bare input's own is turned off — otherwise it shows through as
	   a second ring inside the pill. */
	.jump-input:focus,
	.jump-input:focus-visible {
		outline: 0;
		box-shadow: none;
	}
	/* Submit chevron embedded inside the pill, right edge. Reads as
	   "press to go" — solves the "where does Enter take me" problem
	   without an extra control taking up space. */
	.ep-jump-go {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 24px;
		block-size: 24px;
		padding: 0;
		border: 0;
		border-radius: var(--radius-pill);
		background: transparent;
		color: var(--bone-300);
		cursor: pointer;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			transform var(--dur-med) var(--ease-out-elastic);
	}
	.ep-jump-go:hover:not(:disabled),
	.ep-jump-go:focus-visible {
		color: var(--accent);
		background: color-mix(in oklab, var(--accent) 14%, transparent);
		transform: translateX(2px);
		outline: 0;
	}
	.ep-jump-go:disabled {
		color: color-mix(in oklab, var(--bone-100) 24%, transparent);
		cursor: not-allowed;
	}
	/* When the input has a value, brighten the chevron so the user
	   knows pressing Enter (or clicking) will do something. The
	   :has() selector pulls "filled" state across siblings without
	   needing a JS-driven class. */
	.ep-jump-pill:has(.jump-input:not(:placeholder-shown)) .ep-jump-go:not(:disabled) {
		color: var(--accent);
	}

	/* Toolbar pieces — heading + range on the left, paginator on the
	   right. Same shape as /play/[id]'s ep-toolbar so the two pages
	   read as the same control vocabulary. */
	.ep-section-heading {
		margin: 0;
		font-family: var(--font-body);
		font-size: 1.25rem; /* 20px — section, not display */
		font-weight: 600;
		line-height: 1.1;
		color: var(--bone-100);
		letter-spacing: -0.01em;
	}
	.ep-range {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: var(--type-meta);
		font-weight: 500;
		letter-spacing: var(--tracking-meta);
		color: var(--bone-200);
	}
	.ep-range-faint {
		color: var(--bone-400);
	}

	/* Prev/next chevron mini-buttons — small bordered chips with
	   weighted SVG arrows. Hover lifts to accent + halo + chevron
	   slides in its pointing direction. */
	.ep-pager-mini {
		display: inline-flex;
		gap: var(--space-1);
	}
	.ep-pager-mini-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 2rem;
		block-size: 2rem;
		padding: 0;
		border: 1px solid color-mix(in oklab, var(--bone-100) 22%, transparent);
		border-radius: var(--radius-control);
		background: transparent;
		color: var(--bone-100);
		cursor: pointer;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-fast) var(--ease-out-soft);
	}
	.ep-pager-mini-btn svg {
		transition: transform var(--dur-med) var(--ease-out-elastic);
	}
	.ep-pager-mini-btn:hover:not(:disabled) {
		color: var(--accent);
		border-color: color-mix(in oklab, var(--accent) 80%, transparent);
		background: color-mix(in oklab, var(--accent) 10%, transparent);
		box-shadow: 0 0 12px color-mix(in oklab, var(--accent) 30%, transparent);
	}
	/* Under the mouse, a button the keyboard focused keeps the app's ring
	   in front of its hover glow, which replaced it. */
	.ep-pager-mini-btn:focus-visible:hover:not(:disabled) {
		box-shadow:
			var(--ring),
			0 0 12px color-mix(in oklab, var(--accent) 30%, transparent);
	}
	.ep-pager-mini-btn:first-child:hover:not(:disabled) svg {
		transform: translateX(-2px);
	}
	.ep-pager-mini-btn:last-child:hover:not(:disabled) svg {
		transform: translateX(2px);
	}
	.ep-pager-mini-btn:disabled {
		color: var(--bone-400);
		border-color: color-mix(in oklab, var(--bone-100) 8%, transparent);
		cursor: not-allowed;
	}

	/* — Similar titles strip below the body. Inherits Strip's gutter
	     (--strip-pad = --space-8) so the row aligns with the page rhythm. */
	.similar {
		margin-block-start: var(--space-8);
	}

	/* — Skeletons. */
	.poster-skeleton {
		aspect-ratio: var(--poster-aspect);
		background: var(--ink-100);
		border-radius: var(--radius-card);
		transform: translateY(calc(-1 * var(--space-6)));
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	.line {
		block-size: 0.75rem;
		background: var(--ink-100);
		border-radius: 2px;
		margin-block-start: var(--space-3);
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

	/* — States. */
	.state {
		margin: var(--space-7) var(--space-6) 0;
		padding: var(--space-6);
		border-inline-start: 2px solid var(--ink-300);
	}
	.state-error {
		border-inline-start-color: var(--accent-oxblood);
	}
	.state-headline {
		margin: 0 0 var(--space-2);
		font-family: var(--font-body);
		font-size: var(--type-display-m);
		font-weight: 600;
		color: var(--bone-100);
		letter-spacing: -0.01em;
	}
	.state-detail {
		margin: 0;
		font-family: var(--font-body);
		font-size: var(--type-body);
		color: var(--bone-300);
		max-inline-size: 60ch;
	}

	/* Skeleton line sizes. Classes, not static style attributes: the
	   renderer's content security policy refuses inline style attributes,
	   and Svelte parses a static one as markup. */
	.line.h-0_8rem {
		block-size: 0.8rem;
	}
	.line.h-1rem {
		block-size: 1rem;
	}
	.line.h-2_5rem {
		block-size: 2.5rem;
	}
	.line.w-40 {
		inline-size: 40%;
	}
	.line.w-60 {
		inline-size: 60%;
	}
	.line.w-70 {
		inline-size: 70%;
	}
	.line.w-80 {
		inline-size: 80%;
	}
	.line.w-90 {
		inline-size: 90%;
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.seg-btn.active {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			border-color: Highlight;
		}
		/* Its keyboard ring is drawn in the app's colours, which the
		   opt-out would bring back; the theme's own outline shows
		   focus (tokens.css). */
		.seg-btn.active:focus-visible {
			box-shadow: none;
		}
	}
	/* A forced-colours theme (a Windows contrast theme) paints every
	   fill in its canvas colour, and a placeholder drawn by fills alone
	   would leave the page looking empty while it loads. There each
	   part draws its outline in the theme's grey text colour instead. */
	@media (forced-colors: active) {
		.poster-skeleton,
		.line-skeleton,
		.btn.action-skel,
		.ep-thumb-skel,
		.ep-foot-skel {
			border: 1px solid GrayText;
		}
	}
	/* Play naming an episode that cannot be played right now: its words
	   over the tile's held line, the button a step back as the tile is. */
	.play-words {
		display: inline-flex;
		flex-direction: column;
		align-items: flex-start;
		line-height: 1.15;
		text-align: start;
	}
	/* With the video sources on, a Play may turn out held and say so on
	   a second line. Every Play, and its placeholder, keeps room for that
	   line, so the row is as tall either way and nothing under it moves
	   when the answer lands: the label's line and the held line, at the
	   leading of .play-words. */
	.play-reserve {
		display: inline-flex;
		align-items: center;
		min-block-size: calc((1em + 0.75em) * 1.15);
	}
	/* The plain "Play" and the label laid out under it share one cell:
	   the button is as wide as the wider, and draws only "Play". The
	   label is generated content, so it is no part of the button's text
	   for anything that reads it. Set after .play-reserve, whose
	   display this one overrides; the reserved height still holds. */
	.play-sized {
		display: inline-grid;
		align-items: center;
	}
	.play-sized > * {
		grid-area: 1 / 1;
	}
	.play-sizer {
		visibility: hidden;
	}
	.play-sizer::before {
		content: attr(data-words);
	}
	.play-held {
		font-size: 0.75em;
		font-weight: 500;
		opacity: 0.8;
	}
	.btn-held {
		opacity: 0.86;
	}
	/* A control waiting for where the steps go: the pointer says so, as a
	   Continue card's does while it checks again. */
	.btn[aria-busy='true'],
	.guess-note-change[aria-busy='true'] {
		cursor: progress;
	}
</style>
