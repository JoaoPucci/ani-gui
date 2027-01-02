<!--
  Player route — full-bleed page that hosts the active stream session
  for a given Kitsu show. Reuses the show context (poster, title) and
  the episode strip + similar titles from the detail page so the page
  doesn't feel empty around the player.

  URL shape:  /play/<kitsu_id>?session=<sid>&episode=<n>
    - kitsu_id:  drives the show context (poster, title, episodes,
                 similar titles) via the existing Kitsu endpoints.
    - session:   the StreamSession id. The master playlist URL is
                 reconstructed client-side from the stream lane + the id;
                 hls.js loads that URL through the local proxy.
    - episode:   currently-playing episode number. Highlighted in the
                 strip below the player; consumed by the prev/next
                 affordances in the header.

  Layout:
    1. Header strip: poster thumb + show title (links back to detail) +
       Episode N · {episode title} + previous / next episode buttons.
    2. <video> hero, full body width, ~16:9 frame.
    3. Episode strip with the currently-playing tile accented.
    4. Similar-titles strip (same Kitsu-search-based seed the detail
       page uses).

  Browser refresh: the URL alone carries enough context to rebuild
  the page. The Rust session is in-memory, so a server restart will
  invalidate the session — surfaced via the player's error state when
  hls.js fails to load the master playlist.
-->
<script lang="ts">
	import { recordFinished, recordWatch } from '$lib/history/watch-save';
	import { handOff } from '$lib/history/handoff-watch';
	import { showNameOf } from '$lib/account/show-name';
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte';
	import { page } from '$app/state';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Hls from 'hls.js';
	import { spotlightEpisode } from '$lib/detail/episode-spotlight';
	import { settle } from '$lib/motion/settle';
	import { fade } from '$lib/motion/transitions';
	import UpNextCard from '$lib/watch-order/UpNextCard.svelte';
	import { latestRead } from '$lib/watch-order/latest-read';
	import { visitRead, type WatchOrderAnswer } from '$lib/watch-order/loader';
	import { followLink } from '$lib/watch-order/link-reread';
	import { watchOrderSources } from '$lib/watch-order/sources';
	import { atVideoEnd, stepOpen, upNextShown as upNextShownFor } from '$lib/play/up-next-window';
	import {
		altTitlesFromKitsu,
		yearFromKitsuRef,
		airingGet,
		aniskipGet,
		downloadDefaultDir as downloadDefaultDirApi,
		evictPlayCache,
		imageProxyUrl,
		windowLaneBase,
		checkAvailability,
		kitsuAnimeDetail,
		kitsuEpisodes,
		kitsuSearch,
		playStream,
		dubCheckNow,
		refillLanded,
		guessSettleNow,
		playExternal,
		playSyncplay,
		settingsGet,
		playSource,
		type AiringStatus,
		type Config,
		type DownloadArgs,
		type KitsuAnimeRef,
		type SwitchEpisode,
		type KitsuEpisode,
		type MediaKind,
		type SkipInterval,
		type UpNextView,
		historySwitchEpisode
	} from '$lib/api';
	import { airingPending, asksAiring, epAirState, formatAirDate } from '$lib/detail/episode-airing';
	import { datedAired, withAiredFloor } from '$lib/detail/aired-evidence';
	import { airedCap, displayCap, heldCap } from '$lib/detail/episode-caps';
	import { tileMeta } from '$lib/detail/tile-meta';
	import { heldTooltip, stillHeldNotice } from '$lib/detail/held-copy';
	import { beyondOffered, playableTop } from '$lib/availability/episode-offer';
	import {
		joinedMinutes,
		joinedRange,
		joinsInCopy,
		joinStartingAt,
		tileOf,
		withoutJoinedTails
	} from '$lib/availability/episode-joins';
	import { followAim, jumpAimOf, type JumpAim } from '$lib/availability/jump-aim';
	import {
		capGateAnswerFrom,
		createCapGateProbe,
		type CapGateRefresh
	} from '$lib/detail/cap-gate-probe';
	import { recheckEpisode } from '$lib/detail/recheck-episode';
	import { recheckFailed, recheckStillGated } from '$lib/detail/recheck-outcome';
	import {
		createAvailabilityWriteback,
		type AvailabilityPatch
	} from '$lib/detail/availability-writeback';
	import { startAvailabilityLookup } from '$lib/detail/availability-lookup';
	import { getLocale } from '$lib/paraglide/runtime';
	import { captionChoiceOf, storedCaption } from '$lib/play/caption-choice';
	import { audioFor, storedAudio } from '$lib/play/audio-choice';
	import { carrySwitchAudio, takeSwitchAudio } from '$lib/play/switch-audio';
	import { rememberPickMoved } from '$lib/play/caption-repick';
	import { expectCaptions, noteCaptionChange, showingCaption } from '$lib/play/caption-watch';
	import { accentFor } from '$lib/design/accent';
	import { thisEpisodeAudio } from '$lib/download/audio-label';
	import { buildDownloadArgs, withPageChoice } from '$lib/download/build-args';
	import { CheckWait } from '$lib/download/check-wait.svelte';
	import {
		checkStanding,
		countStillOut,
		listStillOut,
		countUnread
	} from '$lib/download/count-wait';
	import { downloadTop } from '$lib/download/download-top';
	import { asksForOther, noneHere } from '$lib/download/none-here';
	import { watchOtherAudio } from '$lib/detail/unavailable-copy';
	import { startWait } from '$lib/download/start-wait';
	import { downloadQuality } from '$lib/download/download-quality';
	import { buildMediaUrl } from '$lib/play/media-url';
	import { speedRate } from '$lib/play/speed-label';
	import type { CaptionTarget } from '$lib/play/caption-pick';
	import { createCaptionSync } from '$lib/play/caption-sync';
	import { pickCaptions } from '$lib/play/caption-plain';
	import type { CaptionSync } from '$lib/play/caption-sync-tracks';
	import { captionEntries } from '$lib/play/caption-label';
	import { captionOrder } from '$lib/play/caption-order';
	import { menuHeight, menuKeyStep, revealScroll } from '$lib/play/caption-menu-fit';
	import { handoffArgs } from '$lib/play/handoff-args';
	import { followSession, noteRecorded } from '$lib/play/guess-session';
	import { knownNow } from '$lib/play/guess-known';
	import { createSettledRecord } from '$lib/play/settled-record';
	import { handoffOpen } from '$lib/play/handoff-open';
	import { storedChoice } from '$lib/versions/version-choice';
	import {
		buildPlayQuery,
		choiceAskedOf,
		dubCheckOf,
		servedCopyOf,
		startedAudioOf,
		subbedOf,
		unverifiedOf
	} from '$lib/play/play-url';
	import { knownShowAudio } from '$lib/play/show-audio';
	import { playerOpened, showPlayer } from '$lib/play/player-shown';
	import { coversOf, splitOf } from '$lib/play/play-url-covers';
	import {
		dismissed as dubSlipDismissed,
		lookForDub,
		type DubSlip as DubSlipState
	} from '$lib/play/dub-caught';
	import { CaughtWatch, dubSlipDrawn, dubSlipSaid } from '$lib/play/dub-slip';
	import {
		PLAYED,
		SKIPPED,
		dubNoneCopy,
		failedSwitchShows,
		type SwitchAsk,
		type SwitchAsked,
		type SwitchEnd
	} from '$lib/play/no-dub';
	import { switchFallingBack } from '$lib/play/no-dub-fallback';
	import { lookPlay } from '$lib/play/dub-look-play';
	import { askedCopy, rememberServedOnce } from '$lib/versions/served-copy';
	import { flagOn } from '$lib/flags';
	import type { PlayingFile } from '$lib/play/finished-file';
	import { fileEndOf, noteFileEnd, whenFileEndAnswered } from '$lib/play/settled-finish';
	import { fileFinished as fileFinishedFlow, recordSettled } from '$lib/play/file-end';
	import { followPlayed } from '$lib/play/played-episode';
	import { pickActiveSkip } from '$lib/play/aniskip-active';
	import { createAniskipFetchTrigger, lengthReady } from '$lib/play/aniskip-fetch-trigger';
	import { shouldShowSkipButton } from '$lib/play/skip-button-window';
	import { decidePlayerKeyAction } from '$lib/play/keyboard';
	import { stepsEnabled, switchGate, switchRefuses, type StepFacts } from '$lib/play/step-enabled';
	import { heldStep } from '$lib/play/held-step';
	import { isModalOpen } from '$lib/components/modal-layer';
	import { tooltipWhenCut } from '$lib/cut-tooltip';
	import { createVolumeReveal } from '$lib/play/volume-reveal';
	import { syncWatchedToTrackers } from '$lib/account/push-watched';
	import {
		shouldHideControlsInFullscreen,
		FULLSCREEN_IDLE_HIDE_MS
	} from '$lib/play/fullscreen-idle';
	import { clearBackgroundForShow, clearForShow, getOrFire, makeKey } from '$lib/play/play-cache';
	import { fireWarm } from '$lib/play/play-cache-warm';
	import { createVisits } from '$lib/play/warm-stand';
	import { createShowReleases } from '$lib/play/show-release';
	import { createNavigationClaims } from '$lib/navigation/claims';
	import { actWhenHeld, pageActions } from '$lib/navigation/held';
	import { playerStepsAsk, stepsAudio, warmPlayerSteps } from '$lib/play/player-steps';
	import { beginVisit, readUntil, visitSeries, type Visit } from '$lib/navigation/visit';
	import { createPlayerVideo, placePlayerVideo, releasePlayerVideo } from '$lib/play/player-video';
	import { createSourceScope } from '$lib/play/source-scope';
	import { clearPosition, keptEpisodes, markStarted } from '$lib/play/watch-position';
	import { SwitchPreview } from '$lib/play/switch-preview.svelte';
	import { SourceLabel } from '$lib/play/source-label.svelte';
	import { switchStep } from '$lib/play/switch-opening';
	import { switchAudioOf, switchEpisodeAsk, type SwitchAudio } from '$lib/play/switch-plan';
	import { openedInside } from '$lib/play/opened-inside';
	import { holdsOf, placeAt, type Place, type ServedFile } from '$lib/play/file-place';
	import { pickSwitches, playingUnit, unitHolds, unitRange } from '$lib/play/playing-unit';
	import { JoinsHold } from '$lib/play/joins-hold';
	import { armSidecarTracks } from '$lib/play/sidecar-tracks';
	import { StripPager } from '$lib/play/strip-pager';
	import { fetchStripPage } from '$lib/play/strip-page-fetch';
	import { playPageWarmTargets, stepOnWarmed, stepShut } from '$lib/play/warm-plan';
	import {
		exhaustedStallOverlayMessage,
		fragmentLoopOverlayMessage,
		stallNudgeToast,
		stallRecoveryToast
	} from '$lib/play/stall-notice';
	import { armSourceScopedListeners } from '$lib/play/arm-source-listeners';
	import { bufferAheadSeconds } from '$lib/play/buffer-ahead';
	import { scheduleHeldRetry } from '$lib/play/held-retry';
	import { runwaySeconds, recoveryAfterEviction } from '$lib/play/stale-stream';
	import { HOLD_RUNWAY_MARGIN_S } from '$lib/play/stall-machine';
	import { FragmentLoopGuard, fragmentLoopKey } from '$lib/play/fragment-loop-guard';
	import { HLS_STALL_LOAD_POLICY } from '$lib/play/hls-load-policy';
	import { HLS_BUFFER_POLICY } from '$lib/play/hls-buffer-policy';
	import { armQuality, type QualityControl } from '$lib/play/arm-quality';
	import { qualityMenu, type QualityView } from '$lib/play/quality-menu';
	import { moreMenuQuality } from '$lib/play/more-menu-quality';
	import {
		closedDrill,
		drillArrow,
		drillStep,
		type DrillEvent,
		type DrillFocus,
		type DrillMenu
	} from '$lib/play/drill-menu';
	import { plainKey } from '$lib/play/menu-arrow';
	import { focusedIndex, onMenuTabOrType, refocusMenu, stepMenuFocus } from '$lib/menu/menu-dom';
	import { playerSession } from '$lib/play/quality-session';
	import { recoveryResume } from '$lib/play/resume-after-recovery';
	import { recoveryPoint } from '$lib/play/recovery-place';
	import { stallMachine } from '$lib/play/stall-machine';
	import { createEpisodePageCache, resetEpisodePageCache } from '$lib/detail/episode-page-cache';
	import { refillEpisodes } from '$lib/refill/apply';
	import { failedImages, firstUnfailed, recordImageFailure } from '$lib/images/failed-images';
	import { fadeOnLoad } from '$lib/images/fade-on-load';
	import { formatTime, progressLabel, skipLabel } from '$lib/play/format';
	import { clientXToFraction, displayedScrubFraction } from '$lib/play/scrubber';
	import { shouldThrottleSeek } from '$lib/play/seek-throttle';
	import { isStaleDragCallback } from '$lib/play/drag-generation';
	import { parseEpisodeNumber, stripColumns, wholeEpisodeCount } from '$lib/play/episode-number';
	import { StepsBook } from '$lib/availability/steps-book.svelte';
	import { askSteps } from '$lib/availability/steps-ask';
	import type { Steps } from '$lib/availability/steps';
	import { ClickWait } from '$lib/availability/click-wait.svelte';
	import { pressStep, stepsWaiting, type StepWay } from '$lib/play/step-press';
	import { kitsuPagesForUiPage as kitsuPagesOf } from '$lib/detail/episode-page-fetch';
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
	import { fallbackTileTitle } from '$lib/play/tile-title';
	import { describeError, describePlayFailure } from '$lib/play/error-copy';
	import { describedOr } from '$lib/described-or';
	import type { EpisodeSwitch } from '$lib/play/episode-switch';
	import { endOfSwitch } from '$lib/play/switch-end';
	import { runRecovery, type Recovery } from '$lib/play/recovery-settle';
	import { launchHandoff } from '$lib/play/handoff-launch';
	import { wordedOrPlain } from '$lib/play/play-settle';
	import { describePlayFailureFromCache, otherAudioForFailure } from '$lib/play/other-audio';
	import {
		deadEnd,
		standingIn,
		deadEndMessage,
		watchDeadEndOtherAudio,
		type EpisodeStanding
	} from '$lib/play/reload-offer';
	import type { OtherAudio } from '$lib/play/error-copy';
	import { isMusicSubtype } from '$lib/history/resolve';
	import {
		claimPlay,
		playArgsFor,
		playedRecord,
		playMode,
		recordPlayed,
		runOwnedPlay
	} from '$lib/play/owned-play';
	import { openThenRecord } from '$lib/play/record-on-open';
	import { markedEpisode } from '$lib/play/marked-episode';
	import { describeExternalLaunchFailure } from '$lib/play/external-launch-copy';
	import { externalLaunchSuccessToast } from '$lib/play/external-toast';
	import { externalOpenLabel } from '$lib/play/external-label';
	import {
		canRecoverFromStaleStream,
		shouldAttemptStaleStreamRetry,
		shouldResetStaleStreamBudget
	} from '$lib/play/stale-stream';
	import {
		describeSyncplayLaunchFailure,
		isSyncplaySpawnFailure,
		syncplayLaunchSuccessToast
	} from '$lib/play/syncplay-toast';
	import { isSingleVideo } from '$lib/detail/play-label';
	import { toastStore } from '$lib/toasts/store.svelte';
	import { runUnairedClick } from '$lib/detail/unaired-click';
	import { pageTrail } from '$lib/page-trail';
	import { playTrail } from '$lib/play/play-trail';
	import {
		audioKey,
		mergeRow,
		rowFor,
		UNKNOWN_ROW,
		type AvailabilityRow
	} from '$lib/availability/row';
	import { m } from '$lib/paraglide/messages';
	import DownloadConfirm from '$lib/components/DownloadConfirm.svelte';
	import ErrorOverlay from '$lib/components/ErrorOverlay.svelte';
	import LoadingOverlay from '$lib/components/LoadingOverlay.svelte';
	import { chromeReadsPlaying, type StartPhase } from '$lib/play/start-state';
	import { watchStart, type StartWatch } from '$lib/play/start-watch';
	import LoadTipHost from '$lib/onboarding/LoadTipHost.svelte';
	import StartVeil from '$lib/play/StartVeil.svelte';
	import StartAnnounce from '$lib/play/StartAnnounce.svelte';
	import { episodeInPages, loadVeil, veilMode, veilResumeAt } from '$lib/play/start-veil';
	import { loadStartLook } from '$lib/play/start-look';
	import { browserStorage } from '$lib/hero/prefs';
	import { HandoffGate } from '$lib/play/handoff-gate';
	import { keepingSidecarCues } from '$lib/play/sidecar-cues';
	import { startEngine } from '$lib/play/quality-sink';
	import PosterCard from '$lib/components/PosterCard.svelte';
	import Strip from '$lib/components/Strip.svelte';
	import {
		openedFromGuess,
		openedFromRow,
		recordableId,
		withGuess,
		withRow
	} from '$lib/play/play-origin';
	import { guessedQuery } from '$lib/history/guessed-context';
	import { InPlaceLinkSession } from '$lib/history/in-place-link.svelte';
	import { noteSwitch } from '$lib/history/guess-slip';
	import { appLinkDeps, onHistoryLinked } from '$lib/history/link-deps';
	import { switchShow, type SwitchRequest, type SwitchShowDeps } from '$lib/play/switch-show';
	import { switchToPick as runPickSwitch } from '$lib/play/pick-switch';
	import { createSettingsPress } from '$lib/play/settings-press';
	import { createAutoPlayWait } from '$lib/play/auto-play-wait';
	import { decideAtEnd as decideAtEndOf } from '$lib/play/auto-play-end';
	import { sessionShow } from '$lib/play/session-show';
	import { applyCarriedRate, carryRate, takeRate } from '$lib/play/rate-carry';
	import { takeSwitch } from '$lib/history/guess-slip';
	import { holdPlayback } from '$lib/play/hold-playback';
	import { saveField } from '$lib/settings/field-writes';
	import { createAutoPlayToggle } from '$lib/play/auto-play-toggle';
	import GuessSlip from '$lib/components/GuessSlip.svelte';
	import DubSlip from '$lib/components/DubSlip.svelte';
	import GuessMark from '$lib/components/GuessMark.svelte';
	import LinkShowDialog from '$lib/components/LinkShowDialog.svelte';

	const id = $derived(page.params.id ?? '');

	// A session opened from a guessed Continue match records the guess —
	// on the history row, on tracker accounts — only for a play that
	// landed on the card's own listing ($lib/play/play-origin.ts). The
	// flag is in the URL, and every URL this page builds for itself
	// carries it on.
	const fromGuess = $derived(openedFromGuess(page.url.searchParams));
	// A session a Continue card opened writes its positions for the
	// card's history row, so removing the card forgets them whatever
	// show it names by then; every URL this page builds carries it on.
	const fromRow = $derived(openedFromRow(page.url.searchParams));
	/** Where "Switch to it now" opens `to` from the card's row, as the
	 *  backend decides it from the history and the pick's kept positions
	 *  ($lib/play/switch-show), in the audio and copy the pick plays: the
	 *  switch's own, or, for the step's preview, the ones the switch takes
	 *  ($lib/play/pick-switch). */
	const switchEpisodeOf = (
		to: KitsuAnimeRef,
		episode: number,
		as?: SwitchAudio
	): Promise<SwitchEpisode> =>
		switchEpisodeAsk(
			{ ask: historySwitchEpisode, airing: (id) => airingGet(id), kept: keptEpisodes },
			to,
			episode,
			fromRow,
			switchAudioOf(to.id, as, {
				audio,
				storedAudio,
				storedChoice,
				copyOf: (showId, mode, chosen) => askedCopy(showId, mode, chosen)
			})
		);
	// What the switch step says of the pick chosen, for the episode it
	// picks up ($lib/play/switch-preview).
	// Asked in the audio the switch plays the pick in: its own, else this
	// show's, once that is known. Before then nothing is asked, and an
	// answer for one audio is not drawn for another.
	const previewAudio = (to: KitsuAnimeRef) =>
		storedAudio(to.id) ?? (ownAudio() || configRead ? audio : null);
	const switchKey = (to: KitsuAnimeRef) =>
		`${to.id}@${switchFrom.episode}@${previewAudio(to) ?? ''}`;
	const switchPreview = new SwitchPreview((key) => {
		const to = playLink.chosen?.ref;
		return to && switchKey(to) === key
			? switchEpisodeOf(to, switchFrom.episode)
			: Promise.resolve({ episode: null });
	});
	$effect(() => {
		const chosen = playLink.chosen;
		// Asked only while the picker shows its step, from the place it
		// opened at.
		if (playLink.open && chosen && !chosen.current && previewAudio(chosen.ref) !== null)
			switchPreview.ask(switchKey(chosen.ref));
	});
	// The show page a guessed card's session goes up to says which
	// history title the card was matched from ($lib/history/guessed-context).
	const sessionId = $derived(page.url.searchParams.get('session') ?? '');
	// The page shows this session once it has rendered: the page that
	// opened it records the play only then ($lib/play/player-shown).
	$effect(() => showPlayer(sessionId));
	// A guessed session's slip, its ⋯ entry and the picker they open
	// ($lib/history/in-place-link.svelte.ts): "Is this the show you
	// meant?". The player stays where it is through a pick until the
	// viewer switches to it (switchToPick); the picker holds playback
	// while it is open ($lib/play/hold-playback). What a pick did is
	// said in the slip, not a toast, unless the pick is saved after the
	// viewer left, when a toast says it. A session a switch opened, or one
	// of a row picked for here since the app started, keeps the ⋯ entry
	// to change the show again ($lib/history/guess-slip.ts).
	const playLink = new InPlaceLinkSession({
		...appLinkDeps(),
		notify: (notice) => toastStore.push(notice),
		// The shown show's own Sub or Dub, else the one this session was
		// switched in, else the one it was started in, else Settings, once
		// they are read — asked of the show the link was made for, whichever
		// page is on screen when it answers. The Sub played when none of
		// these is known is nobody's choice, and the pick keeps none.
		audioInForce: (shown) =>
			audioFor(shown, switchedAudio ?? startedAudio ?? (config ? playMode(config) : null)),
		inPlayer: true,
		// A pick a correction made elsewhere overtook: read the line again,
		// so the slip shows the answer that stands.
		reread: () => void playLink.arrive(fromRow, id, fromGuess)
	});
	// A pick saved after the viewer left is still saved, and switches to
	// nothing.
	onDestroy(() => playLink.leave());
	// Every session of a card's line arrives with it: its offer decides
	// whether the line is asked about (a guess) or can be changed again
	// (a line the user named a show for, $lib/history/picked-offer).
	$effect(() => void playLink.arrive(fromRow, id, fromGuess));
	// The line goes up with the link while the session can ask about it:
	// a guess, or a line the user named a show for ($lib/history/picked-offer).
	const showHref = $derived(
		resolve('/anime/[id]', { id }) + guessedQuery(fromGuess || playLink.offer !== null, fromRow)
	);
	// What the session's plays name as their show: its page's, its guess
	// named apart, or once the card was linked from here, the link
	// ($lib/play/play-origin).
	const playingAs = $derived(
		sessionShow({ id, guess: fromGuess, row: fromRow, linked: playLink.linked?.id ?? null })
	);
	// A guessed play's quiet settle ($lib/play/guess-hold): the slip's
	// room held while it reads, its question withdrawn once the guess
	// settled. A settle that lands after the play answered records the
	// episode as the show and writes the trackers, as a settled play's
	// own answer would have, once the show's detail has loaded
	// ($lib/play/settled-record). Once the session's file was watched to
	// its end and that recorded its last episode, the file is finished
	// again instead, now as the settled session's: the trackers get its
	// last episode, never the first it started on
	// ($lib/play/settled-finish).
	// The order is $lib/play/file-end's `recordSettled`; the page hands
	// it what it has playing as the record is made.
	const settledRecord = createSettledRecord((unverified) =>
		recordSettled(
			unverified,
			{
				play: {
					id,
					show: detail,
					episode: episodeNum,
					mode: playingAudio,
					version: storedChoice(id),
					caption: storedCaption(id, playingAudio),
					as: playingAs,
					guess: fromGuess
				},
				end: fileEndOf(sessionId),
				file: playingFile(episodeNum, coversTo, true, unverifiedOf(page.url.searchParams))
			},
			{
				record: (play) =>
					void recordPlayed(play, {
						markWatched: recordWatch,
						syncTrackers: syncWatchedToTrackers
					}),
				finished: recordFinished,
				syncTrackers: syncWatchedToTrackers
			}
		)
	);
	$effect(() => {
		const visitOfSession = new AbortController();
		const session = sessionId;
		const as = untrack(() => playingAs);
		playLink.quiet = untrack(() =>
			followSession(
				session,
				{
					landed: refillLanded,
					known: () => knownNow(as, guessSettleNow),
					change: (quiet) => (playLink.quiet = quiet),
					settled: (unverified) =>
						settledRecord.landed(unverified, visitOfSession.signal, () => noteRecorded(session))
				},
				visitOfSession.signal
			)
		);
		return () => visitOfSession.abort();
	});
	$effect(() => {
		if (detail) untrack(() => settledRecord.retry());
	});
	// A record waiting on the session's file end is tried again once it
	// answers, whichever player saw the file end ($lib/play/settled-finish).
	onDestroy(whenFileEndAnswered(() => settledRecord.retry()));
	$effect(() => {
		if (playLink.open) return holdPlayback(ownVideo);
	});
	// A fractional extra (a 7.5 recap) stays itself: see
	// $lib/play/episode-number.
	const episodeNum = $derived(parseEpisodeNumber(page.url.searchParams.get('episode')) ?? 1);
	// How far the file playing goes when its play said it holds the
	// episodes after this one too ($lib/play/play-url-covers): the player
	// plays it as one, named for all it holds ($lib/play/playing-unit),
	// Next steps past them, and finishing the file marks the last
	// watched.
	const coversTo = $derived(coversOf(page.url.searchParams, episodeNum));
	// The video playing, as one unit: its episodes, and their range as
	// every place the player names what plays says it ("1–2"), or null
	// for a video of one episode.
	const unit = $derived(playingUnit(episodeNum, coversTo));
	const unitLabel = $derived(unitRange(unit));
	// The copy the session was served in, none or `standard` for the
	// numbered copy ($lib/play/play-url): the copy the kept files and
	// holes are read for, whatever was chosen. With the switch off the
	// backend reads none, and the question names the choice, as the
	// pages' warms do.
	const servedCopy = $derived(
		flagOn('video_sources') ? servedCopyOf(page.url.searchParams) : (storedChoice(id) ?? null)
	);
	// Where in the file the later episode it holds begins, as its play
	// said: a place kept in a joined file opens there ($lib/play/file-place).
	const coversSplit = $derived(splitOf(page.url.searchParams, episodeNum));
	// kind defaults to hls — the legacy URL shape didn't carry one. The
	// detail page now always appends &kind=<hls|mp4>, so this default
	// only kicks in when a refresh on a stale URL drops the param.
	const mediaKind = $derived<MediaKind>(
		page.url.searchParams.get('kind') === 'mp4' ? 'mp4' : 'hls'
	);
	// Tracks whether the page has already burned its one-shot auto-
	// recovery for the current session. Reset in switchToEpisode (a
	// fresh session means a fresh shot). See $lib/play/stale-stream for
	// the policy that uses it. The manual Reload button on the player-
	// error overlay bypasses this guard — manual is always allowed.
	let hasAutoRetried = $state(false);
	const accent = $derived(id ? accentFor(id) : 'var(--accent-ink)');

	let detail = $state<KitsuAnimeRef | null>(null);
	// True when Kitsu marks this show as a one-video work (movie
	// unconditionally, or OVA/special/ONA with a finished
	// episode_count of 1). Drives the suppression of "Episode N"
	// in the now-playing header, tab title, error headlines, and
	// success toasts — see lib/detail/play-label.ts.
	const singleVideo = $derived(
		isSingleVideo(detail?.subtype ?? null, detail?.episode_count ?? null, detail?.status ?? null)
	);
	// Raw Kitsu data for the current page, before padding. Initial
	// fetch can land BEFORE episodeCap (which depends on detail +
	// availability) — using a derived `episodes` lets the strip
	// re-pad once the cap arrives instead of getting stuck on the
	// pre-cap empty array.
	let rawWindowed = $state<KitsuEpisode[] | null>(null);
	let episodesPage = $state(1);
	let episodesLoading = $state(false);
	let episodesError = $state<string | null>(null);
	let jumpInput = $state('');
	// 5 cards per UI page = a single horizontal row under the player.
	// On viewports too narrow to fit all 5, the headless Strip does
	// the same drag-scroll / edge-fade / arrow-on-hover dance the home
	// rows use. Static constant so resizing doesn't reshuffle items
	// between pages.
	const UI_PAGE_SIZE = 5;
	const KITSU_PAGE_SIZE = 20;
	// Per-show — the id-change $effect below drops it on /play/A →
	// /play/B (defensive: the route mounts a new page for another show,
	// ./+layout.svelte, so only a page mounted without that layout
	// would see the id change, and a stale page-1 would serve A's
	// thumbnails for B's first paint). See lib/detail/episode-page-cache.
	const kitsuPageCache = createEpisodePageCache();
	let theaterMode = $state(false);
	let similar = $state<KitsuAnimeRef[] | null>(null);
	let config = $state<Config | null>(null);
	// Whether the settings were read, or could not be: until then the
	// Settings audio is not known.
	let configRead = $state(false);
	// The show's own Sub or Dub, read whenever the page turns to a show
	// ($lib/play/audio-choice); a show never chosen on plays the audio
	// the session was switched or started in, else the Settings value,
	// which is only the default.
	let chosenAudio = $derived<'sub' | 'dub' | undefined>(storedAudio(id));
	// The audio a switch to this show carried, kept for the session when
	// the storage refused it as the show's choice ($lib/play/switch-audio).
	const switchedAudio = takeSwitchAudio(untrack(() => id));
	// The show's audio what started the session played in, which its
	// address says when that knew it ($lib/play/play-url): the session
	// keeps it over the page's own read of the Settings, failed or not.
	const startedAudio = $derived(startedAudioOf(page.url.searchParams));
	// The show's audio as the page knows it ($lib/play/show-audio),
	// undefined while nothing says it: no choice, switch or start, and no
	// Settings read.
	const showAudio = $derived(
		knownShowAudio({
			chosen: chosenAudio,
			switched: switchedAudio,
			started: startedAudio,
			config
		})
	);
	const audio = $derived(showAudio ?? 'sub');
	// The audio the episode on screen plays in: the subtitles a play fell
	// back to for an episode with no dub ($lib/play/no-dub), which its
	// address says (`audio=sub`, written by whichever page or switch
	// opened it), else the show's. A request about the episode on screen
	// asks in it; the next episode asks in the show's.
	const playingAudio = $derived(subbedOf(page.url.searchParams) ? 'sub' : audio);
	let detailError = $state<string | null>(null);
	let playerError = $state<string | null>(null);
	let switchBusy = $state(false);
	/** What plays another episode or fetches this one again, started
	 *  before the settings are in, on a show with no Sub or Dub of its
	 *  own and a session not switched or started in a known one: it
	 *  plays in the Settings default, so it waits for it
	 *  ($lib/play/settings-press). An episode playing the subtitles a
	 *  missing dub fell back to is fetched again without waiting.
	 *  Previous and Next, whose question names that audio, wait the same
	 *  way, and Watch together too, but for such an episode; the external
	 *  player waits for the settings on every show. */
	const settingsPress = createSettingsPress({
		busy: () => switchBusy,
		hold: (busy) => {
			switchBusy = busy;
			if (busy) switchProgress = null;
		},
		claim: claimVisit,
		gaveUp: notifySettingsLate
	});
	/** A press that waited for the settings, which did not come in time:
	 *  it says so. */
	function notifySettingsLate() {
		toastStore.push({ kind: 'error', message: m.settings_load_failed() });
	}
	/** Whether an action starting now still belongs to this visit: a
	 *  navigation away started since leaves it behind too. */
	function claimVisit(): () => boolean {
		const atVisit = visit;
		const here = navigationClaims.claim();
		return () => visit === atVisit && !gone && here();
	}
	/** Whether the show plays in an audio of its own: its own choice, the
	 *  one this session was switched in, or the one it was started in. */
	const ownAudio = () => (chosenAudio ?? switchedAudio ?? startedAudio) !== undefined;
	/** Run `act` once the audio it plays in is known ({@link settingsPress}). */
	const inKnownAudio = (act: () => unknown, late?: () => void) =>
		settingsPress.run(ownAudio(), act, late);
	// The stream's picture is held back while its resume seek is on
	// its way ($lib/play/resume-hold): the frame keeps its loading
	// treatment, the picture is hidden and the controls are inert, so
	// neither the first frame nor a play from it comes before the point.
	let resumeHolding = $state(false);
	let switchProgress = $state<string | null>(null);

	// The page's own video element: made with the page, put in the
	// player frame's slot whenever the slot is there, and released —
	// stopped, unloaded, out of picture-in-picture — when the page
	// leaves. `videoEl` is set once the slot holds it.
	const ownVideo = createPlayerVideo();
	let videoEl: HTMLVideoElement | undefined = $state();
	let frameTargetEl = $state<HTMLDivElement | undefined>();
	let hls: Hls | null = null;
	// The engine's subtitle selection, kept in step with the captions
	// shown ($lib/play/caption-engine); null without an engine.
	let captionSync: CaptionSync | null = null;
	// What the attached stream owns — its engine, listeners and
	// tracks — retired when the next stream attaches or the page
	// leaves.
	const sourceScope = createSourceScope();
	// The URL the element's stream was attached from; hls.js gives the
	// element a blob: URL of its own, so the element cannot say.
	let attachedUrl: string | null = null;
	// The session whose stream `duration` describes, set as one
	// attaches: across a switch the URL names the new session before
	// its stream is on the element.
	let lengthFor = $state<string | null>(null);

	// Settings-driven: whether to use our custom controls bar in
	// place of Chromium's native one. Custom gives the timeline
	// the per-show accent color and lets fullscreen target
	// .player-frame (so the Skip OP/Outro overlay stays visible
	// in fullscreen). Native is more battle-tested for PiP,
	// caption picker, and the like. The setting defaults to custom
	// (`Config::default`, backend/src/config/mod.rs); until the
	// settings answer, the page reads it as off.
	const USE_CUSTOM_PLAYER_CONTROLS = $derived(config?.use_custom_player_controls === true);

	// Custom controls — Chromium's native media controls don't
	// honor accent-color on the timeline shadow DOM, so we render
	// our own progress bar / play / volume / fullscreen UI on top
	// of the video. Bindings keep the bar in sync with the video
	// element's actual state without polling.
	//
	// Where the stream stands ($lib/play/start-state), not the element's
	// `paused`: an autoplaying element reads paused from the attach to
	// its first frame, and offering Play over a stream on its way is
	// what makes a viewer press it. The button and the fullscreen
	// keep-alive read the viewer's intent from here, and the loading
	// indicator shows through a start and a stall.
	let startPhase = $state<StartPhase>('idle');
	// The episode a switch is on its way to, which the veil shows in
	// fullscreen; and where the attached stream resumes, which it names.
	let switchTarget = $state<number | null>(null);
	// Read live: a point the stream's length forgets resumes nowhere.
	let startResumeAt = $state.raw<() => number | null>(() => null);
	// Where the attached stream is on its way to, until its resume seek
	// lands ($lib/play/arm-source-listeners).
	let startHeading = $state.raw<() => number | null>(() => null);
	// Watches the page's own video for as long as the page has it, not
	// the slot the video sits in: a stream can attach while the error
	// panel stands in for the slot.
	// Ends the attached stream's resume hold, if it has one.
	let endResumeHold: () => void = () => {};
	// Whether the episode went to another player ($lib/play/handoff-gate).
	// Until the viewer comes back to the embedded player nothing starts
	// it again by itself: the engine is stopped, the element does not
	// autoplay, a stream attaching meanwhile does not load, and the
	// recoveries, retries and auto-play stand down. Coming back is the
	// element's own `play` (its button, Space, a click, a media key,
	// picture-in-picture), picking an episode, or Reload.
	// The handoff's state ($lib/play/handoff-gate): the episode handed
	// off, a start held for the viewer, a pick waiting for its stream,
	// and whether the attached engine was started. The page only wires
	// it to the element and the engine.
	const handoff = new HandoffGate(
		() => hls?.startLoad(),
		// A manifest the handoff cut off is asked for again; the engine,
		// its listeners and the fragment-loop guard stay as they are,
		// and so do the cues of any sidecar track on the video
		// ($lib/play/sidecar-cues). With an engine the sidecar tracks
		// join once its playlist is parsed ($lib/play/sidecar-tracks),
		// which is also when this stops being needed, so none is there
		// yet unless a handler before the page's own failed in that
		// event; the keeper keeps their cues either way.
		() => {
			const engine = hls;
			const url = attachedUrl;
			if (engine && url) keepingSidecarCues(ownVideo, () => engine.loadSource(url));
		}
	);
	// Bumped when the viewer comes back, so the attach runs again for a
	// src stream the handoff let go of (the gate holds which, and where).
	let handoffReturns = $state(0);
	/** The episode went to another player: a hold ends without
	 *  starting anything, a start stops, the engine stops loading, and
	 *  the element no longer starts on its own. A stream the element
	 *  plays from its `src` (mp4, or HLS without hls.js), which has no
	 *  engine to stop, is unloaded, and attached again on the viewer's
	 *  return, exactly where it was. */
	function stopForHandoff() {
		endResumeHold();
		ownVideo.autoplay = false;
		startWatch.cancel();
		hls?.stopLoad();
		handoff.handOff();
		// A stream the element plays from its src has no engine to stop,
		// and paused, the browser may go on buffering it: it is let go of
		// as a switch lets go of one. The flush keeps where it was (its
		// listeners write the playhead while the stream is still open)
		// and retires them, so nothing the unload reports is written;
		// the teardown then unloads it. The attach waits while its URL
		// is the one let go of, and the viewer's return attaches it
		// again as a resume: at its kept point, with its subtitles.
		if (hls === null && attachedUrl !== null) {
			// The return goes back to the playhead itself: the kept
			// position reads the first seconds as the start and the last
			// stretch as finished. Kept with the page's gate, so leaving
			// the page or picking another episode forgets it.
			handoff.letGo(attachedUrl, videoEl?.currentTime ?? 0);
			sourceScope.flush();
			teardown();
		}
	}
	/** The viewer picked another stream from here (an episode, Reload). */
	function comeBackWith() {
		handoff.picked();
	}
	/** The viewer is back on the embedded player. */
	function comeBack() {
		if (handoff.handedOff) ownVideo.autoplay = true;
		// A stream the handoff let go of attaches again, at its playhead,
		// as a recovery's stream does.
		const point = handoff.comeBack();
		if (point !== null) recoveryResume.capture(id, episodeNum, point);
		handoffReturns += 1;
	}
	ownVideo.addEventListener('play', comeBack);
	const startWatch: StartWatch = watchStart(ownVideo, (phase) => {
		startPhase = phase;
	});
	const isPaused = $derived(!chromeReadsPlaying(startPhase));
	const streamLoading = $derived(startPhase === 'starting' || startPhase === 'stalled');
	let currentTime = $state(0);
	// What the file on screen holds, as its play said: only a play with
	// the switch on says where a later episode begins.
	const servedFile = $derived<ServedFile>({ covers: coversTo, split: coversSplit });
	// The place the picker opened at, read from where playback stood
	// then, and the episodes the video playing held, which the picker,
	// its step and its switch keep while it is open: a moment moving on
	// while it opens changes none of them, nor does a move of the player
	// under it (auto-play's step, or a new play of the same episode),
	// and the picker holds back a stream that starts under it.
	let pickerPlace = $state<Place | null>(null);
	let pickerRange = $state<string | null>(null);
	let pickerLast = $state<number | null>(null);
	/** Where playback stands in the file on screen, at `playhead`: a
	 *  stream on its way to its resume point stands at that point until
	 *  its seek lands, and one a handoff let go of where it was let go
	 *  of, as a Reload reads it. */
	const pointAt = (playhead: number) => startHeading() ?? handoff.reloadPoint(playhead);
	/** Where playback stands now, read from the element itself. */
	const standsAt = () => pointAt(videoEl?.currentTime ?? currentTime);
	/** The place a point `seconds` into the file on screen is at: in a
	 *  file that holds a later episode too, past where that begins, the
	 *  time into it, which a switch picks up from
	 *  ($lib/play/file-place). */
	const placeIn = (seconds: number): Place =>
		placeAt(episodeNum, seconds, holdsOf(episodeNum, servedFile));
	// Where the picker's step says the switch picks up, and where it
	// does: while the picker is open, the place it opened at, whatever
	// moved under it.
	const switchFrom = $derived(
		playLink.open && pickerPlace ? pickerPlace : placeIn(pointAt(currentTime))
	);
	// What the step says of the pick chosen: the video the switch opens,
	// read as the switch reads it ($lib/play/switch-opening).
	const switchStepNow = $derived(
		playLink.chosen
			? switchStep(switchPreview.answerFor(switchKey(playLink.chosen.ref)), switchFrom)
			: { own: null, range: null, seconds: switchFrom.seconds }
	);
	/** Open the picker on the place playback stands at now. */
	function openLinkPicker() {
		pickerPlace = placeIn(standsAt());
		pickerRange = unitLabel;
		pickerLast = unitLabel === null ? null : unit.last;
		void playLink.start(pickerPlace.episode);
	}
	let duration = $state(0);
	// The element is in its ended state, as its `ended` event, every
	// `timeupdate` and the start of every seek report it: the Up next
	// card reads it ($lib/play/up-next-window).
	let videoEnded = $state(false);
	let videoVolume = $state(1);
	let isMuted = $state(false);
	// Captions selector for the custom controls. Reads the live
	// TextTrackList off the page's video so the menu reflects
	// whatever the current session has attached — none, one, or one
	// per language the provider lists. `textTracksTick`
	// is the reactivity dependency — every addtrack / removetrack /
	// individual `change` event bumps it so `availableTracks` and
	// `captionsOn` re-derive.
	let ccMenuOpen = $state(false);
	/** What the load tip says in the live region ($lib/onboarding). */
	let loadTipSaid = $state('');
	let ccMenuAnchor = $state<HTMLButtonElement | null>(null);
	let textTracksTick = $state(0);
	const availableTracks = $derived.by(() => {
		void textTracksTick; // reactivity dep — re-derive on each tick
		if (!videoEl) return [];
		const out: Array<{ index: number; lang: string; label: string; showing: boolean }> = [];
		for (let i = 0; i < videoEl.textTracks.length; i++) {
			const t = videoEl.textTracks[i];
			if (t.kind !== 'subtitles' && t.kind !== 'captions') continue;
			out.push({ index: i, lang: t.language, label: t.label, showing: t.mode === 'showing' });
		}
		return out;
	});
	const captionsOn = $derived(availableTracks.some((t) => t.showing));
	const showCcButton = $derived(availableTracks.length > 0);
	// The show's remembered captions choice in the audio playing, as the
	// menu opened, so the order it lists the viewer's languages in holds
	// while it is open.
	let ccRemembered = $state<string | undefined>(undefined);
	// The menu's entries: named from each track's language tag in the
	// app's language, the viewer's languages first, then the rest by
	// name ($lib/play/caption-label, $lib/play/caption-order).
	const ccMenu = $derived.by(() => {
		const locale = uiLocale();
		const entries = captionEntries(availableTracks, locale, {
			qualified: (name, detail) => m.play_controls_cc_qualified({ name, detail }),
			numbered: (name, n) => m.play_controls_cc_numbered({ name, number: String(n) }),
			untitled: (position) => m.play_track_fallback_label({ number: String(position) })
		});
		return captionOrder(entries, { locale, remembered: ccRemembered });
	});
	let scrubberHover = $state(false);
	// Furthest end of the contiguous buffered range that contains
	// currentTime — feeds the dimmer "preloaded" segment of the
	// custom scrubber. Updated on the video's `progress` event.
	let bufferedEnd = $state(0);

	function recomputeBuffered() {
		if (!videoEl) return;
		const ranges = videoEl.buffered;
		let end = 0;
		for (let i = 0; i < ranges.length; i++) {
			const s = ranges.start(i);
			const e = ranges.end(i);
			// Largest end among ranges that contain currentTime, or
			// failing that the largest end overall (matches the
			// native player's "play head sits in this segment" cue).
			if (currentTime >= s && currentTime <= e) {
				end = Math.max(end, e);
			} else if (end === 0) {
				end = Math.max(end, e);
			}
		}
		bufferedEnd = end;
	}

	// aniskip skip-times for the current (kitsu_id, episode). Fetched
	// once the stream on screen has a usable length of its own (we need
	// the value to disambig movie-cut vs TV-broadcast runtimes against
	// aniskip's catalog).
	// `activeSkip` is the interval the playhead is currently inside;
	// the Skip OP / Skip Outro overlay binds to it.
	let skipIntervals = $state<SkipInterval[]>([]);
	const activeSkip = $derived(pickActiveSkip(skipIntervals, currentTime));

	// Auto-skip: when a skip becomes active AND the user has the
	// matching toggle on, jump past it without rendering the
	// button. Tracks the last-skipped interval id to avoid the
	// re-trigger loop where the seek lands inside the same
	// interval and we skip again. Cleared when activeSkip
	// transitions to null (we left the interval naturally or via
	// the click).
	let lastAutoSkipped = $state<string | null>(null);
	$effect(() => {
		// A resume seek on its way is not to be moved off its point;
		// the skip comes once the hold reveals.
		if (resumeHolding) return;
		if (!activeSkip || !videoEl || !config) {
			if (!activeSkip) lastAutoSkipped = null;
			return;
		}
		const key = `${activeSkip.skip_type}:${activeSkip.start_time}`;
		if (lastAutoSkipped === key) return;
		const enabled =
			(activeSkip.skip_type === 'op' && config.auto_skip_op) ||
			(activeSkip.skip_type === 'ed' && config.auto_skip_ed);
		if (enabled) {
			lastAutoSkipped = key;
			videoEl.currentTime = activeSkip.end_time + 0.05;
		}
	});

	// Aniskip's API rejects requests whose episodeLength doesn't match
	// the recorded length within a tolerance, so re-firing the fetch
	// on every `duration` tick (initial estimate → final value, hls.js
	// manifest updates, etc.) can flip a successful response into a 404
	// and clear a valid `skipIntervals`. The trigger collapses both the
	// "same episode" guard and the "duration ready" gate so the effect
	// below can subscribe only to the episode key and a stable boolean
	// — neither of which churns on `timeupdate`. The actual duration
	// value is read once at fetch time via `untrack` so its sub-µs
	// tick stream stays off the effect's dependency set.
	const aniskipFetchKey = $derived(id && episodeNum > 0 ? `${id}|${episodeNum}` : null);
	// Across a switch the length still holds the last stream's until the
	// new one attaches and reports its own: aniskip is asked with the
	// length of the stream on screen ($lib/play/aniskip-fetch-trigger).
	const aniskipDurationReady = $derived(lengthReady(lengthFor, sessionId, duration));
	// The Up next card counts the playhead and length only for the
	// stream on screen.
	const playheadOnScreen = $derived(lengthFor === sessionId);
	const aniskipTrigger = createAniskipFetchTrigger();
	// Each ask for skip times, cancelled by the next ask, a clear, or
	// the page going ($lib/navigation/visit).
	const aniskipReads = visitSeries();
	onDestroy(aniskipReads.end);
	$effect(() => {
		// Subscribing to the fetch-key derived re-runs the effect on
		// episode boundaries; subscribing to the readiness boolean
		// re-runs it the moment the stream on screen has a usable
		// length, then stops propagating since `true === true`. The
		// captured `key` is reused below to detect an episode change
		// between issuing and resolving the request. A clear comes as
		// soon as the episode changes, while the new one's times wait
		// for its stream's length: the last episode's are not this one's.
		const key = aniskipFetchKey;
		const decision = aniskipTrigger.step(id, episodeNum, aniskipDurationReady);
		if (decision.kind === 'clear') {
			aniskipReads.end();
			skipIntervals = [];
			return;
		}
		if (decision.kind !== 'fetch') return;
		const len = untrack(() => duration);
		const ask = aniskipTrigger.asked();
		// Clear stale data before the fetch so a previous episode's
		// intervals can't briefly drive `activeSkip` against the new
		// episode's currentTime.
		skipIntervals = [];
		// An answer counts only for the episode on screen, and only while
		// no later request or clear has happened: the same episode asked
		// again, after a switch away and back, with its stream's length.
		// The ask before is cancelled: its answer would be dropped.
		const reads = aniskipReads.next();
		void reads
			.keep(aniskipGet(decision.showId, decision.episode, len, { signal: reads.signal }))
			.then((v) => {
				if (aniskipFetchKey === key && aniskipTrigger.answers(ask)) {
					skipIntervals = v;
				}
			})
			.catch(() => {
				if (aniskipFetchKey === key && aniskipTrigger.answers(ask)) {
					skipIntervals = [];
				}
			});
	});

	function onSkipClick() {
		if (!videoEl || !activeSkip) return;
		// Tiny offset past `end_time` so the playhead is unambiguously
		// out of the interval — otherwise the same `timeupdate` could
		// re-evaluate `pickActiveSkip` and the button blinks back.
		videoEl.currentTime = activeSkip.end_time + 0.05;
	}

	// Pixel padding between the video element's bounding box and the
	// actual rendered (letterboxed) video. With object-fit:contain on
	// a widescreen monitor, the .player-frame is wider than 16:9 and
	// the video sits centered with horizontal black bars — anchoring
	// the skip button to .player-frame's right edge places it in
	// those bars, far outside the user's gaze. We compute the bar
	// width and feed it as a CSS variable so the button hugs the
	// real video edge instead.
	let letterboxX = $state(0);
	let letterboxY = $state(0);

	function recomputeLetterbox() {
		if (!videoEl) return;
		const w = videoEl.videoWidth;
		const h = videoEl.videoHeight;
		const rect = videoEl.getBoundingClientRect();
		if (!w || !h || !rect.width || !rect.height) {
			letterboxX = 0;
			letterboxY = 0;
			return;
		}
		const ar = w / h;
		const fitWidth = Math.min(rect.width, rect.height * ar);
		const fitHeight = Math.min(rect.height, rect.width / ar);
		letterboxX = Math.max(0, (rect.width - fitWidth) / 2);
		letterboxY = Math.max(0, (rect.height - fitHeight) / 2);
	}

	$effect(() => {
		if (!videoEl) return;
		recomputeLetterbox();
		const onResize = () => recomputeLetterbox();
		const onMeta = () => recomputeLetterbox();
		window.addEventListener('resize', onResize);
		videoEl.addEventListener('loadedmetadata', onMeta);
		const ro = new ResizeObserver(() => recomputeLetterbox());
		ro.observe(videoEl);
		return () => {
			window.removeEventListener('resize', onResize);
			videoEl?.removeEventListener('loadedmetadata', onMeta);
			ro.disconnect();
		};
	});

	function togglePlay() {
		// The resume starts playback itself once its seek lands.
		if (!videoEl || resumeHolding) return;
		// A start on its way reads as playing, so the button stops it.
		if (startPhase === 'starting') {
			startWatch.cancel();
			return;
		}
		if (videoEl.paused) {
			// `play()` returns a promise that can reject with AbortError
			// when a pause() lands on top of an in-flight play() — the
			// double-click → fullscreen path hits this every time the
			// video is paused before the dblclick, since the undo
			// step pauses immediately. NotAllowedError can also surface
			// when autoplay is blocked. Both already drive the visible
			// state via the element's `pause` / `error` events, so
			// swallow here to avoid the unhandled-rejection noise.
			videoEl.play().catch(() => {});
		} else {
			videoEl.pause();
		}
	}

	function toggleMute() {
		if (!videoEl) return;
		videoEl.muted = !videoEl.muted;
	}

	function toggleCcMenu() {
		if (!ccMenuOpen) ccRemembered = storedCaption(id, playingAudio);
		ccMenuOpen = !ccMenuOpen;
	}

	/** Scroll the captions menu just far enough to show `item`, and
	 *  focus it ($lib/play/caption-menu-fit). */
	function revealCcItem(menu: HTMLElement, item: HTMLElement) {
		menu.scrollTop = revealScroll({
			scrollTop: menu.scrollTop,
			viewHeight: menu.clientHeight,
			itemTop: item.offsetTop,
			itemHeight: item.offsetHeight
		});
		item.focus({ preventScroll: true });
	}

	/** The captions menu, as it mounts: capped at the room above the
	 *  captions button inside the player and below the app's top bar,
	 *  and at half the player's height — again on every resize while it
	 *  is open — and opened on the selected entry. */
	function fitCcMenu(menu: HTMLElement) {
		const fit = () => {
			const frame = ccMenuAnchor?.closest('.player-frame');
			if (!ccMenuAnchor || !frame) return;
			// In fullscreen the player covers the top bar.
			const topbar = document.fullscreenElement ? null : document.querySelector('.topbar');
			const frameBox = frame.getBoundingClientRect();
			const height = menuHeight({
				frameTop: frameBox.top,
				frameHeight: frameBox.height,
				ceiling: topbar?.getBoundingClientRect().bottom,
				anchorTop: ccMenuAnchor.getBoundingClientRect().top,
				gap: 8, // the menu's 0.5rem offset above the button
				margin: 8,
				floor: 96 // about two entries and the heading
			});
			menu.style.setProperty('max-block-size', `${height}px`);
		};
		fit();
		const checked = menu.querySelector<HTMLElement>('[aria-checked="true"]');
		if (checked) revealCcItem(menu, checked);
		window.addEventListener('resize', fit);
		return { destroy: () => window.removeEventListener('resize', fit) };
	}

	/** ArrowUp, ArrowDown, Home and End move through the menu's
	 *  entries, and the player's volume shortcuts on the up and down
	 *  arrows do not see them. */
	function onCcMenuKey(e: KeyboardEvent) {
		if (plainKey(e) === null) return;
		// Tab and Shift+Tab close it, and a typed character stays in it
		// rather than reach the player's keys ($lib/menu/menu-keys).
		const close = () => flushSync(() => (ccMenuOpen = false));
		if (onMenuTabOrType(e, { anchor: ccMenuAnchor, close })) return;
		const menu = e.currentTarget as HTMLElement;
		const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
		const at = items.indexOf(document.activeElement as HTMLElement);
		// The horizontal arrows stay in the menu rather than seek.
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		const next = menuKeyStep(e.key, at, items.length);
		if (next === null) return;
		e.preventDefault();
		e.stopPropagation();
		revealCcItem(menu, items[next]);
	}

	/** A captions pick the browser's own menu made — with the custom
	 *  controls off — remembered for the show and audio as the app's own
	 *  menu's are ($lib/play/caption-watch). */
	function rememberViewerPick(video: HTMLVideoElement) {
		// With the app's own controls on there is no browser menu: a
		// change the app did not make is hls.js's, not the viewer's.
		if (USE_CUSTOM_PLAYER_CONTROLS) return;
		const pick = noteCaptionChange(video, video.textTracks);
		if (pick === null) return;
		// The engine follows the viewer's pick before it reads the
		// change itself.
		captionSync?.pick(pick);
		const choice = captionChoiceOf(video.textTracks, pick);
		if (choice !== undefined) rememberPick(choice);
	}

	/** Captions picks on this page that moved the show's remembered
	 *  choice. The page's warms read the choice, so each such pick runs
	 *  them again. */
	let captionPicks = $state(0);

	/** Remember a captions pick for the show in the audio playing — under
	 *  its id, unless the session was opened from a guessed match — and,
	 *  when it moved the choice, drop the show's running warms and warm
	 *  again ($lib/play/caption-repick). */
	function rememberPick(choice: string) {
		if (!rememberPickMoved(recordableId(id, fromGuess) ?? '', playingAudio, choice)) return;
		clearBackgroundForShow(id);
		captionPicks += 1;
	}

	/** The captions choice a session of `show` starts by: the one
	 *  remembered for the audio it plays in ($lib/play/caption-choice),
	 *  once that is known — the subtitles at once for an episode that
	 *  fell back to them, else the show's own, or the one the session was
	 *  switched or started in, at once, else the Settings default once
	 *  they are in. A dub session's choice is Off until the
	 *  viewer turns captions on in a dub play of the show. */
	async function startingCaption(show: string): Promise<string | undefined> {
		if (!subbedOf(page.url.searchParams) && !ownAudio()) await settingsPress.wait();
		return storedCaption(show, playingAudio);
	}

	/** The UI locale, which the subtitle track a session starts on
	 *  follows; empty when Paraglide has none resolved. */
	function uiLocale(): string {
		try {
			return getLocale();
		} catch {
			return '';
		}
	}

	/** Pick a subtitle track by its index in the TextTrackList, or
	 *  'off' for none. Only the track shown is loaded; the rule is
	 *  $lib/play/caption-pick's. */
	function pickCcTrack(target: CaptionTarget) {
		ccMenuOpen = false;
		if (!videoEl) return;
		pickCaptions(videoEl, target, captionSync);
		expectCaptions(videoEl, showingCaption(videoEl.textTracks));
		const choice = captionChoiceOf(videoEl.textTracks, target);
		if (choice !== undefined) rememberPick(choice);
	}

	function setVolume(v: number) {
		if (!videoEl) return;
		const clamped = Math.max(0, Math.min(1, v));
		videoEl.volume = clamped;
		// Drag implies the user wants to hear something; un-mute
		// when they push above 0. Mute again at exactly 0 so the
		// icon switches to muted-state.
		videoEl.muted = clamped === 0;
	}

	// Volume-pill reveal: keyboard volume nudges (ArrowUp/Down) need
	// to show the slider briefly so the user gets visual feedback the
	// same way a click would. State machine lives in
	// $lib/play/volume-reveal so the trigger/dispose edges (rapid
	// retrigger refreshes the timer, dispose clears pending state)
	// can be unit-tested directly. Pointer hover keeps the slider
	// open under its own CSS rule so the two reveal paths don't fight.
	let volumeRevealed = $state(false);
	const volumeReveal = createVolumeReveal((visible) => {
		volumeRevealed = visible;
	});
	$effect(() => () => volumeReveal.dispose());

	// Release the volume slider's pointer-acquired focus so the
	// `.player-controls:focus-within` CSS rule and the fullscreen
	// idle-hide's `focusWithin` keep-alive can both release. Without
	// this, a pointer click anywhere on the slider pins the controls
	// bar visible until the user clicks the video (which toggles
	// play/pause and is the wrong dismiss path). Mirrors the same
	// fix on the scrubber — see `onScrubberPointerUp`. Keyboard
	// tab-in doesn't fire pointerup, so screen-reader users keep the
	// focus they need for arrow-key volume adjustments.
	function onVolumePointerRelease(event: PointerEvent) {
		const t = event.currentTarget;
		if (t instanceof HTMLElement) t.blur();
	}

	// Hamburger / kebab overflow menu inside the custom controls
	// bar. Mirrors Chromium's native pattern: Download, Playback
	// speed, Quality, Picture in picture, and Watch together. Open
	// state is component-local; closes on outside click or Escape.
	// Its state and focus moves are $lib/play/drill-menu's; this is the
	// glue that applies them.
	type PcList = 'speed' | 'quality';
	let pcMenu = $state.raw<DrillMenu<PcList>>(closedDrill());
	const pcMenuOpen = $derived(pcMenu.open);
	const pcSpeedExpanded = $derived(pcMenu.list === 'speed');
	const pcQualityExpanded = $derived(pcMenu.list === 'quality');
	let pcMenuAnchor = $state<HTMLButtonElement | null>(null);
	let playbackRate = $state(1);
	const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

	function pcDo(event: DrillEvent<PcList>) {
		const step = drillStep(pcMenu, event);
		pcMenu = step.menu;
		applyDrillFocus(step.focus, 'pc-overflow-menu', pcMenuAnchor);
	}
	function togglePcMenu() {
		pcDo({ type: 'toggle' });
	}
	function openPcList(list: PcList) {
		pcDo({ type: 'openList', list, choosable: pcListChoosable(list), width: null });
	}
	function closePcList() {
		pcDo({ type: 'back' });
	}
	function closePcMenu() {
		pcDo({ type: 'close' });
	}
	/** Whether the in-player menu's list has something to choose: the
	 *  speeds always, the levels while their model shows any. */
	function pcListChoosable(list: PcList): boolean {
		return list === 'speed' || qualityMenuModel !== null;
	}
	// The Quality list closes once its model has nothing to show — the
	// stream retired, or a lone level nothing names or the engine could
	// not load.
	$effect(() => {
		pcDo({ type: 'models', choosable: pcListChoosable });
	});
	/** Applies a drill-down menu's focus target ($lib/play/drill-menu)
	 *  once the menu has redrawn; the menu's own button at once. */
	function applyDrillFocus<L extends string>(
		focus: DrillFocus<L> | null,
		menuId: string,
		anchor: HTMLElement | null
	) {
		if (!focus) return;
		if (focus.kind === 'anchor') {
			anchor?.focus();
			return;
		}
		void tick().then(() => {
			const menu = document.getElementById(menuId);
			if (focus.kind === 'opener') {
				menu?.querySelector<HTMLElement>(`[data-opens="${focus.list}"]`)?.focus();
				return;
			}
			const first = menu?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)');
			if (first) first.focus();
			else if (focus.kind === 'first-or-anchor') anchor?.focus();
		});
	}
	// The stream's levels and the choice in force, as the attached
	// stream's quality control publishes them ($lib/play/arm-quality);
	// the menu is its pure model ($lib/play/quality-menu).
	let qualityView = $state<QualityView | null>(null);
	let qualityControl: QualityControl | null = null;
	const qualityMenuModel = $derived(qualityMenu(qualityView));
	function pickQuality(choice: 'auto' | number) {
		qualityControl?.pick(choice);
		closePcMenu();
	}
	$effect(() => {
		if (!pcMenuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (pcMenuAnchor?.contains(target)) return;
			const menu = document.getElementById('pc-overflow-menu');
			if (menu?.contains(target)) return;
			closePcMenu();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') pcDo({ type: 'dismiss' });
		};
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKey);
		};
	});
	// Same dismiss pattern for the CC track selector — pointerdown on
	// anything outside the trigger or the menu closes it; Escape
	// closes and restores focus to the trigger button.
	$effect(() => {
		if (!ccMenuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (ccMenuAnchor?.contains(target)) return;
			const menu = document.getElementById('pc-cc-menu');
			if (menu?.contains(target)) return;
			ccMenuOpen = false;
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				ccMenuOpen = false;
				ccMenuAnchor?.focus();
			}
		};
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKey);
		};
	});
	function setPlaybackRate(rate: number) {
		if (!videoEl) return;
		videoEl.playbackRate = rate;
		playbackRate = rate;
		closePcMenu();
	}
	async function onPip() {
		closePcMenu();
		if (!videoEl) return;
		try {
			if (document.pictureInPictureElement) {
				await document.exitPictureInPicture();
			} else {
				await videoEl.requestPictureInPicture();
			}
		} catch {
			// PiP can fail if the video isn't ready yet or the
			// user denied permission — silently swallow; the menu
			// already closed so the click feels handled.
		}
	}

	function seekToFraction(fraction: number) {
		if (!videoEl || !duration) return;
		videoEl.currentTime = Math.max(0, Math.min(duration, fraction * duration));
	}

	// Pointer-drag state for the custom scrubber. We track the bar's
	// rect at pointerdown so the fraction math during pointermove
	// stays cheap (no per-frame getBoundingClientRect) and consistent
	// even if the bar reflows mid-drag.
	let scrubberDragging = $state(false);
	let scrubberDragRect: { left: number; width: number } | null = null;
	// Timestamp (performance.now()) of the most recent live seek
	// issued during the current drag. null while no drag is active or
	// before the first seek of a drag has fired. Drives the
	// shouldThrottleSeek check that caps live seeks at ~10/s — see
	// `$lib/play/seek-throttle.ts` for the rationale (HLS segment
	// thrash on every pointermove).
	let lastSeekAt: number | null = null;
	// Monotonic generation counter bumped on every pointerdown. The
	// release-time `seeked` listener and 500 ms safety timer capture
	// it; on fire they consult `isStaleDragCallback` and no-op when a
	// fresh drag has bumped the live counter — without this, a
	// release-then-redrag within 500 ms lets drag-1's stale callback
	// clobber drag-2's `dragPreviewFraction` for one frame.
	let dragGeneration = 0;
	// `dragPreviewFraction` updates synchronously on every
	// pointermove so the thumb + fill follow the pointer 1:1
	// during a drag. videoEl.currentTime is also seeked live for
	// preview, but its `timeupdate` doesn't fire fast enough on
	// rapid seeks to drive the visuals — hence this separate
	// state. Cleared to null on pointerup, after which the
	// derived `currentTime / duration` takes over again.
	let dragPreviewFraction = $state<number | null>(null);
	const scrubberFraction = $derived(
		displayedScrubFraction(dragPreviewFraction, currentTime, duration)
	);

	// Fullscreen idle-hide for the controls + cursor. Outside
	// fullscreen the CSS `.player-frame:hover` rule already hides
	// the chrome when the cursor leaves the frame; in fullscreen the
	// frame *is* the screen, so :hover stays true and we need a JS
	// idle timer to drive a class that overrides the hover rule.
	// See $lib/play/fullscreen-idle for the keep-alive matrix.
	let isFullscreen = $state(false);
	// Whether the fullscreen element is the <video> itself rather than
	// the frame: Chromium's own controls fullscreen the element, and
	// so does the toggle with the custom controls off. Only the video
	// reaches the top layer then, so the frame's indicator cannot be
	// seen, and the resume hold keeps the picture rather than leave a
	// black screen with nothing to explain it.
	let videoFullscreen = $state(false);
	let mouseIdle = $state(false);
	// `isPaused` already declared above (the viewer's intent, from the
	// start phase) — reuse it as a keep-alive input.
	let controlsFocusWithin = $state(false);
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	// What the frame shows over the picture from a stream attaching to
	// its first frame, and in a stall ($lib/play/start-veil), in the
	// look the Diagnostics page picked ($lib/play/start-look).
	const startLook = loadStartLook(browserStorage());
	const startVeil = $derived(
		veilMode({
			phase: startPhase,
			resumeHolding,
			switchBusy,
			fullscreen: isFullscreen,
			videoFullscreen,
			playerError: playerError !== null,
			customControls: USE_CUSTOM_PLAYER_CONTROLS
		})
	);
	// The load tip waits on a start whichever controls draw it.
	const tipVeil = $derived(
		loadVeil({
			phase: startPhase,
			resumeHolding,
			switchBusy,
			fullscreen: isFullscreen,
			videoFullscreen,
			playerError: playerError !== null,
			customControls: USE_CUSTOM_PLAYER_CONTROLS
		})
	);
	const fullscreenControlsHidden = $derived(
		isFullscreen &&
			shouldHideControlsInFullscreen({
				mouseIdle,
				paused: isPaused,
				scrubberHover,
				focusWithin: controlsFocusWithin
			})
	);

	function resetIdleTimer() {
		mouseIdle = false;
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = setTimeout(() => {
			mouseIdle = true;
		}, FULLSCREEN_IDLE_HIDE_MS);
	}

	function clearIdleTimer() {
		if (idleTimer) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
		mouseIdle = false;
	}

	$effect(() => {
		// Bind to the fullscreenchange event on the document. Switch
		// to fullscreen → start the idle timer; leave → clear it so
		// the inline path goes straight back to the CSS-hover rule.
		function onFullscreenChange() {
			isFullscreen = !!document.fullscreenElement;
			videoFullscreen = document.fullscreenElement === ownVideo;
			if (isFullscreen) {
				// Clear focus from inside .player-controls so the
				// :focus-within keep-alive doesn't pin the chrome
				// visible. Runs once at the fullscreen-enter boundary
				// only.
				const active = document.activeElement;
				if (active instanceof HTMLElement && active.closest('.player-controls') !== null) {
					active.blur();
				}
				resetIdleTimer();
			} else {
				clearIdleTimer();
			}
		}
		document.addEventListener('fullscreenchange', onFullscreenChange);
		return () => {
			document.removeEventListener('fullscreenchange', onFullscreenChange);
			if (idleTimer) clearTimeout(idleTimer);
		};
	});

	function onScrubberPointerDown(event: PointerEvent) {
		const target = event.currentTarget as HTMLElement;
		const rect = target.getBoundingClientRect();
		scrubberDragRect = { left: rect.left, width: rect.width };
		scrubberDragging = true;
		// Bump the generation so any release-time callback still
		// pending from a previous drag detects it's stale and no-ops.
		dragGeneration += 1;
		// Fresh drag — reset the throttle so the opening seek lands
		// immediately (shouldThrottleSeek treats null as "never seeked").
		lastSeekAt = null;
		// Pointer capture keeps the move/up events on this element
		// even when the user drags past the bar's edges, which is
		// exactly the case the clientXToFraction clamp covers.
		target.setPointerCapture(event.pointerId);
		const f = clientXToFraction(event.clientX, scrubberDragRect);
		dragPreviewFraction = f;
		seekToFraction(f);
		lastSeekAt = performance.now();
	}

	function onScrubberPointerMove(event: PointerEvent) {
		if (!scrubberDragging || !scrubberDragRect) return;
		const f = clientXToFraction(event.clientX, scrubberDragRect);
		// Visual thumb + fill always update 1:1 with the pointer; the
		// underlying videoEl.currentTime write is rate-limited (HLS
		// segment thrash). The final release-position seek in
		// onScrubberPointerUp bypasses this so the user always lands
		// where they let go.
		dragPreviewFraction = f;
		const now = performance.now();
		if (!shouldThrottleSeek(lastSeekAt, now)) {
			seekToFraction(f);
			lastSeekAt = now;
		}
	}

	function onScrubberPointerUp(event: PointerEvent) {
		if (!scrubberDragging) return;
		// Final seek at the release position — but ONLY on a real
		// pointerup. pointercancel reaches this same handler when the
		// browser/OS yanks the gesture out from under us (context menu,
		// capture loss, system swipe), and the user didn't release
		// intentionally there; preserve wherever the last allowed live
		// seek landed instead of committing the cancel-event coords.
		// Must run before clearing scrubberDragRect.
		if (event.type === 'pointerup' && scrubberDragRect) {
			const finalFraction = clientXToFraction(event.clientX, scrubberDragRect);
			seekToFraction(finalFraction);
		}
		scrubberDragging = false;
		scrubberDragRect = null;
		lastSeekAt = null;
		// Release pointer-acquired focus on the scrubber so the
		// fullscreen idle-hide can take over again. Without this, the
		// `focus-within` keep-alive at `fullscreenControlsHidden`
		// pins the bar visible indefinitely after a click — the
		// user's original complaint. Keyboard navigation to the
		// scrubber (Tab) doesn't fire pointerup, so screen-reader
		// users keep the focus they need to seek.
		const t = event.currentTarget;
		if (t instanceof HTMLElement) t.blur();
		// Defer clearing dragPreviewFraction until the video reports
		// the seek complete (`seeked`). Also sync `currentTime` from
		// the video in the same step: `seeking` has already moved it
		// to the release point, but a newer drag's live seek may have
		// moved it since, and the element's own value is the one the
		// bar settles on. The 500 ms safety timer keeps the preview
		// from sticking forever if `seeked` never fires.
		if (videoEl) {
			const v = videoEl;
			// Capture the current drag's generation so the callbacks
			// below can no-op if a fresh pointerdown has bumped it
			// before either fires (the release-then-redrag race).
			const scheduledGen = dragGeneration;
			const safety = window.setTimeout(() => {
				v.removeEventListener('seeked', onSeeked);
				if (isStaleDragCallback(scheduledGen, dragGeneration)) return;
				currentTime = v.currentTime;
				dragPreviewFraction = null;
			}, 500);
			const onSeeked = () => {
				window.clearTimeout(safety);
				if (isStaleDragCallback(scheduledGen, dragGeneration)) return;
				currentTime = v.currentTime;
				dragPreviewFraction = null;
			};
			v.addEventListener('seeked', onSeeked, { once: true });
		} else {
			dragPreviewFraction = null;
		}
		const target = event.currentTarget as HTMLElement;
		try {
			target.releasePointerCapture(event.pointerId);
		} catch {
			// releasePointerCapture throws if the pointer was already
			// released (e.g. browser-initiated cancel from a context
			// menu). Safe to swallow — the state is already cleared.
		}
	}

	function toggleFullscreen() {
		if (!videoEl) return;
		// Target the wrapper or the video depending on which
		// controls bar is in use:
		//   - Custom: target .player-frame so the Skip overlay is
		//     inside the fullscreen layer and stays visible.
		//   - Native: target the video element directly to match
		//     Chromium's native fullscreen-icon target — both entry
		//     points are equivalent and exit-fullscreen via the
		//     native control works.
		if (!document.fullscreenElement) {
			const target = USE_CUSTOM_PLAYER_CONTROLS
				? ((videoEl.closest('.player-frame') as HTMLElement | null) ?? videoEl)
				: videoEl;
			void target.requestFullscreen?.();
		} else {
			void document.exitFullscreen?.();
		}
	}

	/** Reconstruct the proxy URL from the session id + kind. The proxy
	 *  mounts each session at /s/<id>/master.m3u8 (HLS) or /s/<id>/file.mp4
	 *  (MP4) — the pattern is stable, so we don't round-trip the backend
	 *  just to learn the URL. It is the stream lane's: the player's
	 *  fetches have a connection budget nothing else draws on
	 *  ($lib/backend/lanes). The bridge is set by Electron's preload
	 *  script before the renderer mounts. */
	const mediaUrl = $derived.by(() => {
		if (!sessionId) return null;
		const base = windowLaneBase('stream');
		return base ? buildMediaUrl(base, sessionId, mediaKind) : null;
	});

	// Poster shown next to the now-playing title block. Same fallback
	// chain as the detail-page masthead — small first (cheapest cache),
	// fall through if Kitsu's posterImage doesn't have that size.
	// A size that failed to load on this visit is passed over, and with
	// none left the block shows no poster, as for a show without one.
	const npPosterArt = $derived(
		firstUnfailed(
			[detail?.poster_image?.small, detail?.poster_image?.medium, detail?.poster_image?.large],
			failedImages
		)
	);
	const npPoster = $derived(imageProxyUrl(npPosterArt));

	// The provider's `availableEpisodes.<mode>` for this show; populated
	// alongside detail. Same role as on /anime/[id] — authoritative
	// "what's streamable now" cap, ahead of Kitsu's announced number
	// for ongoing shows. Falls back to Kitsu's count when null.
	//
	// It is one field of the provider's row for the show
	// ($lib/availability/row), which every accepted answer writes
	// and which is read for the show and audio on screen.
	let availabilityRow = $state<AvailabilityRow | null>(null);
	const rowKey = $derived(audioKey(detail?.id, audio));
	const knownRow = $derived(rowFor(availabilityRow, rowKey));
	const playableEpisodeCount = $derived(knownRow.count);
	// What the video sources' answer says past the count: runs that play
	// past a gap, runs held back, files that hold several episodes
	// ($lib/availability/episode-offer, the files drawn by
	// $lib/availability/episode-joins). `null` with the switch off.
	// The joins are the numbered copy's: another copy draws none
	// ($lib/availability/episode-joins).
	const offered = $derived(joinsInCopy(knownRow.offered, servedCopy));
	// The video sources' wording for an episode past what plays.
	const sourcesOn = flagOn('video_sources');
	const cardNumber = (ep: KitsuEpisode) => ep.number ?? ep.relative_number ?? null;
	/**
	 * Clicking a cap-gated tile re-asks the provider rather than staying
	 * inert. The count is a snapshot from when the strip loaded and
	 * the catalogue catches up while the user is watching.
	 *
	 * It BLOCKS, like every other long action here: `switchBusy`
	 * raises the same state an episode switch does, so there is no
	 * window in which a second tile can be clicked or the episode page
	 * can move under the lookup. A cleared count goes straight into
	 * the switch by NUMBER — not by the metadata object, which the
	 * strip may have replaced.
	 */
	/**
	 * The audio mode the re-ask asks about. The provider catalogues sub and
	 * dub separately and dub lags, so this is part of the question
	 * rather than a detail of it: the probe sends it, and the context
	 * the answer is checked against is keyed on it: the audio can change
	 * while the answer is out. A click made before the settings are in
	 * waits for them rather than ask with the fallback, unless the audio
	 * is known without them: the one the press names, the show's own, or
	 * the one the session was switched or started in.
	 */
	const capGateMode = (): 'sub' | 'dub' => audio;
	/**
	 * The context once this page is gone.
	 *
	 * Leaving the route entirely destroys the component but not the
	 * promise, and the show and mode it closed over are unchanged — so
	 * a guard comparing only those would accept the answer and run
	 * `switchToEpisode`, pulling the user back into playback on a page
	 * they left. Nothing about the question changed; nobody is asking.
	 *
	 * Cannot collide with a real context, which always carries `:`
	 * separators between its parts.
	 */
	/**
	 * Which visit to this route the answer belongs to.
	 *
	 * The show and the mode describe the ROW being asked about, and
	 * both come back when the user does. The route mounts a new page
	 * for another show (./+layout.svelte), but this guard predates that
	 * and still holds for any page that sees the id change: one reused
	 * across an A→B→A round trip destroys nothing, and a click
	 * abandoned two navigations ago would find the context it left
	 * behind and act on it. This advances on every id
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
	 * in that window that went on to switch would cancel the
	 * navigation they asked for with its own `goto`. Actions that end
	 * in a switch claim navigation as they start, and their re-checks
	 * carry the epoch in their context ($lib/navigation/claims).
	 *
	 * Only a navigation that leaves this page counts: another path,
	 * which includes another show, or out of the app. A switch's own
	 * `goto` changes only the query, so it ends no pending action; the
	 * poster link back to the show's page leaves, and does. A re-check
	 * superseded by a navigation that leaves drops what it learned
	 * about the show, as one superseded by a move to another show does.
	 */
	const navigationClaims = createNavigationClaims();
	beforeNavigate((nav) => navigationClaims.started(nav));
	/** The player's steps that wait, and the viewer's actions that pass
	 *  them over (a switch to another episode or show, a recheck, a
	 *  hand-off): a step holds the page while the visit and the episode
	 *  are the same, the page is still here, no navigation away started
	 *  and no other step or action started since ($lib/navigation/held).
	 *  A recovery the player starts by itself is not the viewer's, and
	 *  passes over nothing. */
	const actions = pageActions({
		visit: () => visit,
		gone: () => gone,
		claim: () => navigationClaims.claim(),
		place: () => episodeNum
	});
	/**
	 * Write back what the re-ask learned about the show.
	 *
	 * The lookup replaces the backend's whole cached row, so the strip
	 * takes the whole row too — not just the number the click was
	 * about. A shrunken cap would otherwise leave cards enabled above
	 * it, and the specials spliced into the strip would stay the
	 * mount-time snapshot: one catalogued since then invisible, one
	 * pulled since then still on screen and still playable.
	 *
	 * Nulls mean "the answer did not establish this", so they are
	 * skipped rather than written.
	 */
	/**
	 * Who owns which part of the row while a page-load lookup and a
	 * re-ask are both out — settings arriving late flips the mode and
	 * restarts the former while the user is clicking. The re-ask wins
	 * where it answered — it is newer and it skipped the cache — but
	 * only where it answered: an unconfirmed count leaves that field
	 * open to the lookup.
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
	}
	function applyCapGateRefresh(refresh: CapGateRefresh) {
		// A check again is not the answer a jump waited on: it moves no
		// jump.
		jumpAim = null;
		applyAvailabilityPatch(writeback.refresh(refresh));
	}
	/** What the player owns for a recheck of `episode` that did not
	 *  clear it ($lib/detail/recheck-outcome). */
	const recheckPage = (episode: number) => ({
		letGo: () => (switchBusy = false),
		tellFailed: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() }),
		tellStillGated: () =>
			toastStore.push({
				kind: 'info',
				message: stillHeldNotice(sourcesOn, episode, null, singleVideo)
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
			switchBusy = false;
			comeBackWith();
			void switchToEpisode(episode, undefined, recheckAsk);
		},
		// In the order $lib/detail/recheck-outcome sets.
		onStillGated: (episode, refresh) => recheckStillGated(refresh, recheckPage(episode)),
		onFailed: (episode, refresh) => recheckFailed(refresh, recheckPage(episode)),
		// The player is on another show now. Release it and say
		// nothing — a message here would be about a title they left.
		onSuperseded: () => {
			switchBusy = false;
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
	 * Card click for an episode the schedule calls unaired: refresh the
	 * schedule and the episode's page past their caches, then treat the
	 * episode as the fresh answer says ($lib/detail/unaired-click).
	 */
	function onUnairedEpisode(n: number) {
		return inKnownAudio(() => unairedPressed(n));
	}
	async function unairedPressed(n: number) {
		await runUnairedClick({
			show: id ?? null,
			episode: n,
			kitsuPageSize: KITSU_PAGE_SIZE,
			caption: m.detail_ep_unaired_recheck_busy(),
			isBusy: () => switchBusy,
			hold: (caption) => {
				switchBusy = true;
				actions.started();
				switchProgress = caption;
			},
			heldCaption: () => switchProgress,
			release: () => {
				switchBusy = false;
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
			play: () => {
				comeBackWith();
				void switchToEpisode(n);
			},
			// The press settles its own throws and never rejects
			// ($lib/play/settings-press).
			recheckProvider: () => void onRecheckEpisode(n),
			notifyStillUnaired: () =>
				toastStore.push({ kind: 'info', message: m.detail_ep_unaired_still() }),
			notifyFailed: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() })
		});
	}

	/** Who asked the check again of the episode the cap is hiding, and
	 *  in which audio: the play it clears is asked the same way, so
	 *  auto-play keeps its subtitle fallback ($lib/play/no-dub). */
	let recheckAsk: SwitchAsk = {};

	/** Tile click, or a step, for an episode the cap is currently hiding,
	 *  once the audio it asks in is known: the one the step names, else
	 *  the page's ({@link settingsPress}). */
	function onRecheckEpisode(n: number, ask: SwitchAsk = {}) {
		return settingsPress.run(ask.mode !== undefined || ownAudio(), () => recheckPressed(n, ask));
	}
	function recheckPressed(n: number, ask: SwitchAsk) {
		// Started from a click, or a step nothing catches: a throw lets
		// the player go and says so ($lib/detail/recheck-episode).
		recheckEpisode(n, {
			isBusy: () => switchBusy,
			hold: () => {
				recheckAsk = ask;
				switchBusy = true;
				actions.started();
				// Set, not cleared. `switchToEpisode` leaves its last caption
				// behind — letting go resets only the lock and its target —
				// so without this the block raised for a provider lookup would read as a
				// provider tick from whatever ran before it.
				switchProgress = m.detail_ep_recheck_busy();
			},
			request: (episode) => capGate.request(episode),
			release: () => {
				switchBusy = false;
			},
			failed: () => toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() })
		});
	}
	// True once the availability probe settled (result or error). The
	// strip warm waits on it — until then the playable cap is null and
	// beyondPlayable reads it as unbounded, so the warm would resolve
	// aired-but-uncatalogued padded tiles.
	let availabilityResolved = $state(false);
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
	// question is open or after it failed, never one retained from an
	// earlier lookup — `showListed` keeps an earlier answer in the same
	// audio on failure, and the warm acts only on what this lookup said.
	let warmListed = $state<boolean | null>(null);
	/** Whether the provider has the show at all, as the detail page tracks
	 *  it. null until an answer for this show in this audio. Separate
	 *  from the cap: a delisted show comes back without a count, so the
	 *  cap alone cannot express "there is nothing here" — it just stays
	 *  where it was and keeps every episode under it looking playable. */
	const showListed = $derived(knownRow.listed);
	/** Whether `showListed`'s verdict is the provider refusing the
	 *  title by name, which the detail page's notice never answers with
	 *  the other audio. */
	const showRefused = $derived(knownRow.refused);
	// Non-integer episode tags the provider has streamable (recaps).
	const extraEpisodes = $derived(knownRow.extraEpisodes);

	// Probe the provider for the playable episode count IN THE PLAYBACK
	// MODE — dub catalogues lag sub, so a sub-mode probe would cap a
	// dub session too high and Download All could request undubbed
	// episodes. Re-runs when the mode flips
	// (config landing, sub/dub toggle), resetting the resolved flag so
	// the warm holds during the refetch. The cache stamp from the play
	// handler that brought us here is usually in place, so this is
	// sub-ms in the common case.
	// The mode as a value rather than as "whatever `config` currently
	// is". Settings resolving from null to `sub` leaves the answer
	// unchanged, and a derived that compares equal does not wake its
	// dependents — so the common case costs one lookup, not two
	// identical ones against a source that rate-limits.
	const availabilityMode = $derived(audio);

	$effect(() => {
		const d = detail;
		const mode = availabilityMode;
		if (!d) return;
		// Untracked below the two reads above: opening the writeback
		// ticket reads the context, the context reads `config`, and that
		// would put the effect back on `config`'s identity instead of on
		// the mode it resolves to.
		return untrack(() =>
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
					setResolved: (r) => {
						// A lookup given way to another (the other audio) after
						// it answered ends the jump that waited on it.
						if (!r && availabilityResolved) jumpAim = null;
						availabilityResolved = r;
					},
					setSettled: (s) => {
						availabilitySettled = s;
						downloadCheckWait.settled(s);
					},
					// Bounded from its sending, as the show page's check is.
					onSent: () => downloadCheckWait.sent(),
					setListed: (l) => (warmListed = l)
				}
			)
		);
	});

	// Airing schedule (AniList via the backend), mirroring the detail
	// page: unaired episodes render greyed instead of not existing,
	// and every play path (tiles, arrows, auto-next) clamps to the
	// aired count. null = unknown → nothing gates.
	let airingSchedule = $state<AiringStatus | null>(null);
	// How far the strip renders tiles: with airing data present it
	// extends past the provider's count to the announced total, so the
	// unaired tail shows as greyed dated tiles (same treatment as the
	// detail page) instead of being absent, and reaches the episodes the
	// answer holds back, drawn dimmed past the playable count, and the
	// runs that play past a gap, which the catalogue may not list yet.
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
	const airingIsPending = $derived(airingPending(airingResolved, detail?.status));
	/** What the page knows about episode `n` for a play asked in `mode`,
	 *  for the plays it refuses ($lib/play/reload-offer): the verdict and
	 *  the count are read through the row only when its answers were
	 *  about that audio ($lib/availability/row). */
	function standingOf(n: number, mode: 'sub' | 'dub'): EpisodeStanding {
		return standingIn(availabilityRow, detail?.id, mode, n, epAirState(n, airing).unaired, (o) =>
			joinsInCopy(o, servedCopy)
		);
	}
	/** Whether the episode on screen is one a play cannot reach, in the
	 *  audio it plays in: the subtitles a play fell back to, when it did.
	 *  The player-error overlay's Reload, and the automatic recovery,
	 *  would re-resolve it through the switch that refuses it, so neither
	 *  is offered then: the overlay says why instead
	 *  ($lib/play/reload-offer). */
	const reloadEnd = $derived(deadEnd(standingOf(episodeNum, playingAudio)));
	// What the cache says about the other audio while the overlay names
	// a dead end; a late answer to an old question is dropped.
	let deadEndOtherAudio = $state<OtherAudio>(null);
	$effect(() => {
		const end = reloadEnd;
		const q = {
			kitsuId: id,
			mode: playingAudio,
			episode: episodeNum,
			music: isMusicSubtype(detail?.subtype ?? null),
			refused: showRefused
		};
		deadEndOtherAudio = null;
		if (!end || !playerError) return;
		return watchDeadEndOtherAudio(end, q, (answer) => (deadEndOtherAudio = answer));
	});

	/** Tile label for an unaired episode: air date when the schedule
	 *  has one, the generic "Unaired" otherwise. */
	function unairedLabel(airsAt: number | null): string {
		return airsAt
			? m.detail_ep_airs({ date: formatAirDate(airsAt, getLocale()) })
			: m.detail_ep_unaired();
	}

	/** Padded view of `rawWindowed` for the current page. Re-runs
	 *  whenever the raw fetch lands OR the cap/extras change so a
	 *  fetch that completed before detail/availability still gets
	 *  padded once those land. */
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

	// Navigation ceiling: the playable cap clamped to the aired count,
	// so the next arrow and auto-play-next can't walk into a greyed
	// tile. Unknown airing passes the cap through untouched. The cap is
	// as far as episodes play, a run the video sources say plays past a
	// gap included ($lib/availability/episode-offer), so a step from
	// past a hole is not closed for lying past the count. With no offer
	// it is the playable count, as released.
	const stepsCap = $derived(
		airedCap(playableTop(playableEpisodeCount, offered) ?? detail?.episode_count ?? null, airing)
	);
	// Where the viewer goes from the episode playing, as the backend
	// answers it for what the page holds ($lib/availability/steps-book):
	// the episodes either side, among the listed extras and up to the
	// ceiling, and whether each step is open. The buttons draw the
	// answer to the question held now; a step taken waits for it.
	const playerSteps = new StepsBook(askSteps);
	onDestroy(() => playerSteps.end());
	// The audio the question names: asked before the settings are read,
	// it would name the sub for a viewer whose Settings say dub.
	const stepsMode = $derived(
		stepsAudio(chosenAudio, switchedAudio ?? startedAudio, config, configRead)
	);
	// The player's question as it holds now; none before the audio is
	// known.
	const stepsAsk = $derived(
		stepsMode === null
			? null
			: playerStepsAsk(stepsCap, extraEpisodes, episodeNum, {
					kitsuId: id,
					mode: stepsMode,
					covers: coversTo,
					// A copy other than the numbered one is stepped as without
					// the files the sources keep.
					version: servedCopy
				})
	);
	$effect(() => {
		if (stepsAsk === null) return;
		playerSteps.update({ player: stepsAsk });
	});
	// With the video sources on, kept as the copy this show was last
	// served in, in its audio, for Continue and the show page's Play
	// ($lib/versions/served-copy); with them off nothing is kept.
	$effect(() => {
		const session = page.url.searchParams.get('session');
		if (stepsMode === null || !session) return;
		// Stamped with the copy chosen when the play was asked, which the
		// page opening the player carries, not the one chosen since.
		const chosen = choiceAskedOf(page.url.searchParams);
		// Kept for the audio the session plays in.
		const mode = subbedOf(page.url.searchParams) ? 'sub' : stepsMode;
		rememberServedOnce(session, id, mode, servedCopy, undefined, undefined, chosen);
	});
	// Past its short waits, where the viewer goes from the episode
	// playing could not be asked: the buttons draw no answer for another
	// episode, name none, and say they could not check; a press asks
	// again.
	const stepsUnanswered = $derived(playerSteps.failed());
	// Only the answer to the question held now: while another is out
	// (the source's count landed, another episode, another audio), or
	// the same one is asked again once its answer lapsed, the buttons
	// name no episode, rather than offer a step that question may not
	// give ($lib/availability/steps-book `drawAnswered`).
	const drawnSteps = $derived(
		stepsUnanswered || stepsAsk === null ? undefined : playerSteps.drawAnswered('player', stepsAsk)
	);
	const around = $derived(drawnSteps?.around);
	// Meanwhile they read dimmed, as a shut step does, and a press is
	// still taken, and waits for that answer ($lib/play/step-press).
	// Before the audio it is asked in is known nothing is asked: the
	// steps read dimmed the same, and a press waits for the settings
	// first ({@link inKnownAudio}).
	const stepsOut = $derived(
		stepsMode === null || stepsWaiting(stepsAsk !== null, stepsUnanswered, around !== undefined)
	);
	// The step whose press waits for where it goes, shown busy meanwhile.
	const stepWait = new ClickWait<'previous' | 'next'>();
	const prevEpisodeNum = $derived(around?.previous.episode ?? null);
	const nextEpisodeNum = $derived(around?.next.episode ?? null);
	const hasPrev = $derived(around?.previous.open === true);
	const hasNext = $derived(around?.next.open === true);

	/** What finishing the file of `episode` does when its play said it
	 *  holds the episodes after it up to `covers` ($lib/play/finished-file):
	 *  the backend records the last of them, and the trackers are told it
	 *  as a start's episode is. Nothing for a file of one episode. */
	function fileFinished(episode: number, covers: number | null): (() => void) | undefined {
		// The order is $lib/play/file-end's; the page hands it what it has
		// playing as the video ends.
		return fileFinishedFlow(
			episode,
			covers,
			() => ({
				sessionId,
				file: playingFile(
					episode,
					covers,
					// A guess that settled for the session's play writes the
					// trackers as its plays do ($lib/play/guess-hold).
					playLink.quiet === 'settled',
					// An episode the session could not verify writes none, as
					// its play wrote none ($lib/play/play-url).
					unverifiedOf(page.url.searchParams)
				)
			}),
			{
				finished: recordFinished,
				syncTrackers: syncWatchedToTrackers,
				forget: (showId, ep) => clearPosition(showId, ep),
				// Kept by the session, for a settle that lands after
				// ($lib/play/settled-finish).
				note: noteFileEnd
			}
		);
	}

	/** The file of `episode` to `covers` playing in the session, as
	 *  finishing it reads it ($lib/play/finished-file). */
	function playingFile(
		episode: number,
		covers: number | null,
		guessSettled: boolean,
		unverified: boolean
	): PlayingFile {
		return {
			show: detail,
			showId: id,
			episode,
			covers,
			mode: playingAudio,
			version: storedChoice(id),
			caption: storedCaption(id, playingAudio),
			as: playingAs,
			fromGuess,
			guessSettled,
			unverified
		};
	}

	// The "Up next" card at a finale: on the last episode of an entry
	// that has finished airing, with no further episode of the entry to
	// step to, once the video has ended, it names the entry the order
	// setting puts next, or, at the end of a chain outside the main
	// story that leads nowhere, the whole franchise, and waits for a
	// click (the backend's answer for the viewing decides which,
	// $lib/play/up-next-window when). Nothing asks the provider about
	// that entry, and the card plays nothing: auto-play only ever steps
	// within the entry. Dismissed, it stays away for the rest of that
	// viewing, and it is announced once per viewing.
	let upNextData = $state<WatchOrderAnswer<UpNextView> | null>(null);
	const upNextCard = $derived(upNextData?.view?.card ?? null);
	// The counts behind `hasNext` belong to another show: a page that
	// sees its id change still holds the detail it read at mount. The
	// route mounts a new page for another show (./+layout.svelte), but
	// this guard predates that and still holds for any page that does.
	const countsStale = $derived(detail !== null && detail.id !== id);
	const nextOpen = $derived(stepOpen(hasNext, countsStale, upNextCard !== null));
	/** Whether the episode switch refuses the step onto `episode`, in the
	 *  audio a step asks in; with no episode drawn yet, only what refuses
	 *  every switch. */
	function stepRefused(episode: number | null): boolean {
		return switchRefuses(
			airingIsPending,
			episode === null ? null : standingOf(episode, audio),
			sourcesOn
		);
	}
	// Whether Previous and Next take a press: what their buttons show,
	// what their keys go by, and, for Next, whether auto-play moves on
	// ($lib/play/step-enabled).
	const stepFacts = $derived<StepFacts>({
		episodic: detail !== null && !singleVideo,
		previousOpen: hasPrev,
		nextOpen,
		// Where the steps go is not in: a press asks again, or waits
		// for the answer out.
		unanswered: stepsUnanswered || stepsOut,
		switching: switchBusy,
		previousRefused: stepRefused(prevEpisodeNum),
		nextRefused: stepRefused(nextEpisodeNum)
	});
	const enabledSteps = $derived(stepsEnabled(stepFacts));
	// The episode Next stands shut before because it is held, which
	// auto-play stopping there names ($lib/play/held-step).
	const heldNext = $derived(heldStep({ sourcesOn, steps: drawnSteps, offered, step: stepFacts }));
	let upNextDismissed = $state(false);
	let upNextAnnounced = $state(false);
	$effect(() => {
		// A new viewing: another show or episode. A recovery or a
		// quality switch re-opens the same episode, and is not one.
		void [id, episodeNum];
		upNextDismissed = false;
		upNextAnnounced = false;
	});
	const upNextShown = $derived(
		upNextShownFor({
			card: upNextCard !== null,
			// A single video takes no step at its end, whatever the
			// counts say ($lib/play/step-enabled): the card leads on.
			// Before the details are in, no count is known and the step
			// reads as open, so the card waits for them.
			hasNext: nextOpen && !singleVideo,
			// Its end is known once its details say it is one, with or
			// without an answer about the steps it never takes.
			stepsAnswered: singleVideo || playerSteps.now('player') !== undefined,
			resumeHolding,
			dismissed: upNextDismissed,
			videoFullscreen,
			// The playhead counts only once it belongs to the stream on
			// screen: across a switch it still holds the last episode's
			// until that one is replaced.
			atEnd: playheadOnScreen && atVideoEnd(currentTime, duration, videoEnded)
		})
	);
	// One read per viewing (a show and its episode); only the latest
	// one's answer counts, and a read superseded, or still out when the
	// page goes, is cancelled ($lib/watch-order/latest-read). The read
	// never rejects; a franchise that cannot be read means no card
	// ($lib/watch-order/loader).
	const upNextReads = latestRead<WatchOrderAnswer<UpNextView> | null>((w) => (upNextData = w));
	const readUpNext = (showId: string, episode: number) => (signal: AbortSignal) =>
		visitRead((s) => watchOrderSources.upNext(showId, episode, s), signal);
	$effect(() => {
		const showId = id;
		const episode = episodeNum;
		if (!showId) {
			upNextReads.stop();
			return;
		}
		upNextReads.start(readUpNext(showId, episode));
	});
	// A history link answered while the player is on screen can move a
	// row onto the next entry ($lib/watch-order/link-reread).
	const stopHearingLinks = onHistoryLinked(() => {
		if (id) followLink(upNextReads, upNextData, readUpNext(id, episodeNum));
	});
	onDestroy(() => {
		stopHearingLinks();
		upNextReads.stop();
	});

	// Auto-play next: persisted in Config.auto_play_next; mirrored as a
	// local boolean so the inline toggle on the player can flip the
	// state instantly while the persist call goes out async.
	let autoPlayNext = $state(false);
	$effect(() => {
		if (config) autoPlayNext = config.auto_play_next;
	});

	// Scan every cached page so the meta resolves even when the user
	// has paginated away from the page that contains their current ep.
	// The episode the start veil shows: a switch's target while it is on
	// its way, else the one playing.
	const veilEpisode = $derived(switchBusy && switchTarget !== null ? switchTarget : episodeNum);
	// The last episode the video it shows holds, named with it as one.
	const veilLast = $derived(switchBusy && switchTarget !== null ? null : unit.last);
	const veilEpisodeMeta = $derived(
		episodeInPages(pagesByNumber({ read: kitsuPageCache, cap: stripCap }), veilEpisode)
	);
	const currentEpisodeMeta = $derived(
		episodeInPages(pagesByNumber({ read: kitsuPageCache, cap: stripCap }), episodeNum)
	);
	// The episode's own title, where the video is that episode's alone:
	// one that holds several is named for all of them.
	const currentEpisodeTitle = $derived(
		unitLabel === null ? (currentEpisodeMeta?.canonical_title ?? null) : null
	);
	// What the player names as playing, where it names it in short (the
	// episode buttons, the window's title, the breadcrumb).
	const playingShort = $derived(unitLabel ?? String(episodeNum));

	// What the pager reads, by the show page's rules at the strip's size
	// ($lib/detail/episode-pager). Its count is the display bound
	// (stripCap), not the action cap: the pager must be able to reach the
	// greyed unaired pages the strip renders.
	const pagerList = $derived<PagerList>({
		read: kitsuPageCache,
		cap: stripCap,
		out: asksAiring(detail?.status)
			? (airing?.aired ??
				datedAired(pagesByNumber({ read: kitsuPageCache, cap: stripCap }), Date.now()))
			: null,
		pageSize: UI_PAGE_SIZE,
		kitsuPageSize: KITSU_PAGE_SIZE,
		tileOf: (n) => tileOf(n, stripOffered)
	});
	const totalEpisodePages = $derived(episodePages(pagerList));
	const epStart = $derived((episodesPage - 1) * UI_PAGE_SIZE + 1);
	// Whole episodes only: the recaps beside them are not in the run.
	const pageWhole = $derived(episodes ? wholeEpisodeCount(episodes) : 0);
	const epEnd = $derived(wholeNumbers(episodes ?? []).at(-1) ?? epStart);
	// The announced total is not named once the count or the list goes
	// past it.
	const lastSeen = $derived(lastKnown(pagerList));
	const namedTotal = $derived(namedTotalOf(detail?.episode_count, lastSeen));
	const jumpMax = $derived(jumpMaxOf(detail?.episode_count, lastSeen));
	const nextPage = $derived(pageAfter(pagerList, episodesPage, pageWhole === UI_PAGE_SIZE));

	// Bounded for any page, a jump far past the end included
	// ($lib/detail/episode-page-fetch).
	const kitsuPagesForUiPage = (uiPage: number) =>
		kitsuPagesOf(uiPage, UI_PAGE_SIZE, KITSU_PAGE_SIZE);

	// The reads the page makes once, ended when the page goes; and the
	// reads of the show it plays, ended when the page closes or moves to
	// another show, renewed per show below. Each read holds an API
	// connection until it answers, so a read nobody will look at is
	// cancelled, and its answer, or its failure, never reaches the page
	// ($lib/navigation/visit). A refill landing after the show's visit
	// is not fetched either ($lib/refill/refill).
	const pageReads = beginVisit();
	onDestroy(pageReads.end);

	// In a debug build, where the video on screen plays from: its site,
	// server row, the host of another site's page, and its audio
	// ($lib/play/source-label.svelte). Nothing while another play is on
	// its way, and nothing at all in a release, whose backend has no
	// route for it.
	const playedFrom = new SourceLabel((session) =>
		playSource(session, { signal: pageReads.signal })
	);
	$effect(() => playedFrom.follow(sessionId));
	const playedFromText = $derived(
		playedFrom.textFor(sessionId, {
			busy: switchBusy,
			subbed: subbedOf(page.url.searchParams)
		})
	);
	let showReads: Visit = beginVisit();
	onDestroy(() => showReads.end());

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
		// Reactive, as the strip draws rows straight from the cache too, and
		// a refill sets their thumbnails in place.
		const eps: KitsuEpisode[] = $state(
			await (until ? readUntil(showReads, until, ask) : ask(showReads.signal))
		);
		kitsuPageCache.set(p, eps);
		return eps;
	}

	// The reads of Kitsu's list past the page's own, as on the show page
	// ($lib/detail/beyond-page).
	const countAwaited = $derived(
		!availabilityResolved && !availabilitySettled && !downloadCheckWait.givenUp
	);
	const beyondPage = $derived(countAwaited ? null : pageBeyond(pagerList, episodesPage));
	const beyondReads = new BeyondReads(() => beyondPage, getKitsuPage);
	// A jump looks for an episode past the ones known first
	// ($lib/detail/jump-look).
	const jumpLook = new JumpLook(() => pagerList, getKitsuPage);
	let jumpBox = $state<HTMLInputElement | null>(null);
	let jumpLooking = $state(false);
	/** The viewer's own doing ends a look. A strip that turns for playback
	 *  or an earlier jump leaves it be. */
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

	// The strip's pagination state machine: tracking-vs-browsing,
	// the requested-vs-rendered page, and the fetch generation that
	// races are decided against. This component only runs the fetches
	// the pager asks for and reports back how they went.
	const stripPager = new StripPager(UI_PAGE_SIZE);

	// One read of the strip ($lib/play/strip-page-fetch): the page hands
	// it the read, the pager, and where the outcome goes.
	async function fetchEpisodesPage(page: number, gen: number, opts: { initial?: boolean } = {}) {
		if (!id) return;
		// A show left meanwhile answers nothing here, not even a failure.
		const reads = showReads;
		beyondReads.end();
		const start = (page - 1) * UI_PAGE_SIZE + 1;
		const end = page * UI_PAGE_SIZE;
		await fetchStripPage<KitsuEpisode>({
			gen,
			initial: opts.initial ?? false,
			pager: stripPager,
			read: async () =>
				(
					await reads.keep(Promise.all(kitsuPagesForUiPage(page).map((p) => getKitsuPage(p))))
				).flat(),
			land: (merged) => {
				rawWindowed = merged.filter((ep) => {
					const n = ep.number ?? ep.relative_number ?? -1;
					return n >= start && n <= end;
				});
				episodesPage = page;
				episodesError = null;
				void beyondReads.open(prefetchAdjacent(page));
			},
			retry: (p, g) => void fetchEpisodesPage(p, g),
			fail: (words, initial) => {
				if (initial) rawWindowed = [];
				episodesError = words;
				// The cards that were there stay, and so does what they read on for.
				void beyondReads.open(Promise.resolve());
			},
			describe: describeError,
			setLoading: (loading) => (episodesLoading = loading)
		});
	}

	function prefetchAdjacent(uiPage: number): Promise<unknown> {
		const cap = totalEpisodePages;
		const targets: number[] = [];
		if (cap === null || uiPage + 1 <= cap) targets.push(uiPage + 1);
		if (uiPage - 1 >= 1) targets.push(uiPage - 1);
		const pages = new Set(targets.flatMap(kitsuPagesForUiPage));
		return Promise.allSettled(
			[...pages].filter((k) => !kitsuPageCache.has(k)).map((k) => getKitsuPage(k))
		);
	}

	function gotoPage(p: number) {
		const req = stripPager.userGoto(Math.max(1, p), stripTile);
		if (req.fetch) void fetchEpisodesPage(req.page, req.gen);
	}

	// Prev/next and auto-play swap episodes with a same-route goto, so
	// this page never remounts — the strip has to follow the URL's
	// episode across its page boundary on its own. The pager decides:
	// it follows while tracking playback, and a strip the user
	// paginated away to browse stays where they put it. The first run
	// only records the mount episode — the mount path already opens
	// the strip on the right page.
	//
	// The strip follows the card that stands for the episode: a joined
	// file's first ($lib/availability/episode-joins). The show's answer
	// lands after the mount, so a joined file's later episode moves the
	// strip to the file's card once it has.
	// While the show's answer is asked again (another audio once the
	// settings land), the strip keeps the joins last answered for the
	// show, so it does not turn to the episode's own page and back.
	// Only while that question is out: an answer that fails leaves the
	// row to the episode's own card. Only the joins are held: a hole the
	// last answer drew shows as playable meanwhile, as before the joins
	// were held, and the steps read the answer on screen
	// ($lib/play/joins-hold).
	const joinsHold = new JoinsHold<NonNullable<typeof offered>>();
	const stripOffered = $derived(
		joinsHold.offeredFor(
			detail?.id ?? null,
			offered,
			() => knownRow === UNKNOWN_ROW && !availabilityResolved
		)
	);
	const stripTile = $derived(tileOf(episodeNum, stripOffered));
	let stripEpisode: number | null = null;
	$effect(() => {
		const ep = stripTile;
		const prev = stripEpisode;
		stripEpisode = ep;
		if (prev === null || prev === ep) return;
		const req = stripPager.episodeChanged(ep);
		if (req.fetch) void fetchEpisodesPage(req.page, req.gen);
	});

	// Episode tile to scroll-to + briefly highlight after a Jump-to-ep
	// submit. Mirrors the detail page's spotlight effect: targeted card
	// pulses an accent ring; sibling cards dim to 0.35 then fade back as
	// the highlight ends. Cleared on a 3.2s timeout once on screen.
	let highlightEp = $state<number | null>(null);
	// The card the jump's episode stands on: a joined file's first, once
	// the show's answer says so (held, as the strip's page is, while the
	// answer is asked again).
	const highlightTile = $derived(highlightEp === null ? null : tileOf(highlightEp, stripOffered));
	// The page the last jump turned to, for its episode: an answer that
	// lands later and puts the episode's card on another page turns the
	// strip there, while the strip is still on the jump's page
	// ($lib/availability/jump-aim). Paging drops it.
	// It waits for the show's answer while none is in; once one is in, a
	// later one (the other audio, a check again) moves nothing. The aim
	// belongs to the audio it was made in: picking the other one with an
	// answer in drops it (the lookup's reset, which runs ahead of this
	// effect), and with none in yet it waits on the new one, the strip
	// holding the show's last joins meanwhile.
	let jumpAim = $state<JumpAim | null>(null);
	$effect(() => {
		const aim = jumpAim;
		if (aim === null) return;
		const tilePage = followPage(pagerList, aim.episode, aim.page);
		const settled = availabilitySettled;
		untrack(() => {
			// The row holds the show's last joins while it is asked again,
			// so it reads as known; the lookup's reset ends an aim whose
			// answer was in when the audio changed.
			const next = followAim({
				aim,
				aimKey: null,
				key: null,
				answered: false,
				tilePage,
				onPage: stripPager.current(),
				known: true,
				settled
			});
			if (next.turnTo !== null) gotoPage(next.turnTo);
			if (next.aim !== aim) jumpAim = next.aim;
		});
	});
	/** The pager's arrows: the viewer browses, and a jump's aim ends. */
	function browseTo(to: number | null) {
		jumpAim = null;
		dropLook();
		if (to !== null) gotoPage(to);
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
		// The page of the card that stands for the episode, a joined file's
		// first, or the last one there is before it.
		const target = jumpPage(pagerList, pageOf(pagerList, n));
		// Set highlight first so the effect that watches it sees the
		// target. If gotoPage triggers a fetch (different page), the
		// effect re-runs once `episodes` updates; if same page, the
		// effect runs on the next microtask.
		highlightEp = n;
		// Only an answer still out can move the episode's card
		// ($lib/availability/jump-aim `jumpAimOf`).
		jumpAim = jumpAimOf(n, target, availabilitySettled);
		gotoPage(target);
		jumpInput = '';
	}

	// Scroll-to + accent-ring pulse for the target episode tile. Watches
	// `highlightEp` AND `episodes` so the effect re-runs after a page
	// fetch completes — that's when the matching `<li data-ep-num=…>`
	// tile is actually in the DOM. The 3.2s clear timer only starts on
	// the run that successfully finds the tile (off-page targets wait
	// silently for the next run).
	$effect(() => {
		const target = highlightEp;
		const tile = highlightTile;
		if (target === null || tile === null) return;
		// Track `episodes` reactively so we re-run after the right page
		// loads. Without this, jumping to an episode on a different
		// page would scroll once before the data lands.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		episodes;

		// An episode a joined file holds is spotlighted on the file's card.
		return spotlightEpisode(tile, () => {
			if (highlightEp === target) highlightEp = null;
		});
	});

	function teardown() {
		// The engine's destroy rides the source scope's flush; here the
		// local handle just drops so the hls branch below builds a
		// fresh one.
		hls = null;
		attachedUrl = null;
		// The last source's playhead, length and end are not this one's:
		// the element does not report the change (unloading it fires no
		// `durationchange`), and the Up next card judges a finale's end by
		// them.
		currentTime = 0;
		duration = 0;
		videoEnded = false;
		if (videoEl) {
			videoEl.removeAttribute('src');
			videoEl.load();
		}
	}

	// Put the page's video into the frame slot when it appears, and
	// wire up reactive listeners so the page's state vars stay in sync
	// (replacing what bind: used to do).
	$effect(() => {
		if (!frameTargetEl) return;
		const v = placePlayerVideo(ownVideo, frameTargetEl);
		v.controls = !USE_CUSTOM_PLAYER_CONTROLS && !untrack(() => resumeHolding);
		videoEl = v;

		// Sync initial state from the element: the slot can come back
		// (after an error overlay) with the stream already playing.
		currentTime = v.currentTime;
		duration = isFinite(v.duration) ? v.duration : 0;
		videoEnded = v.ended;
		videoVolume = v.volume;
		isMuted = v.muted;
		playbackRate = v.playbackRate;

		const onTime = () => {
			currentTime = v.currentTime;
			// A seek back, or playing again, leaves the ended state.
			videoEnded = v.ended;
		};
		// A seek reports its new point at once; its `timeupdate` waits
		// for the media there. The Up next card goes as the seek starts.
		const onSeeking = () => {
			currentTime = v.currentTime;
			videoEnded = v.ended;
		};
		const onDuration = () => {
			duration = isFinite(v.duration) ? v.duration : 0;
		};
		const onVol = () => {
			videoVolume = v.volume;
			isMuted = v.muted;
		};
		const onRate = () => {
			playbackRate = v.playbackRate;
		};
		const onProg = () => {
			recomputeBuffered();
		};
		const onMeta = () => {
			duration = isFinite(v.duration) ? v.duration : 0;
		};
		const onEnded = () => {
			videoEnded = true;
			onVideoEnded();
		};
		// Single-click → play/pause; double-click → toggle fullscreen.
		// We rely on the browser's native `click` + `dblclick` events
		// rather than a custom timer. `click` fires synchronously
		// inside the user gesture, which preserves the transient
		// activation that `video.play()` needs on autoplay-restricted
		// browsers. `dblclick` is delivered *after* both `click`s have
		// already fired, so a double-click reads as play→pause→
		// fullscreen (state ends back where it started, since the two
		// togglePlays cancel out, plus fullscreen). The play/pause
		// flicker is the cost of using browser-native timing instead
		// of a hand-rolled threshold. Matches Video.js and Shaka.
		const onClick = () => {
			if (USE_CUSTOM_PLAYER_CONTROLS) togglePlay();
		};
		const onDoubleClick = () => {
			if (USE_CUSTOM_PLAYER_CONTROLS) toggleFullscreen();
		};

		// Bump the textTracks reactivity ticker when the list shape
		// or any track's mode changes — both fire `change` /
		// `addtrack` / `removetrack` on the TextTrackList itself, so
		// per-track listeners aren't needed. Avoid `cuechange`: it
		// fires on every cue boundary during playback and would
		// thrash availableTracks' derivation chain.
		const onTextTracksMutate = () => {
			textTracksTick++;
			rememberViewerPick(v);
		};
		v.textTracks.addEventListener('addtrack', onTextTracksMutate);
		v.textTracks.addEventListener('removetrack', onTextTracksMutate);
		v.textTracks.addEventListener('change', onTextTracksMutate);

		v.addEventListener('timeupdate', onTime);
		v.addEventListener('seeking', onSeeking);
		v.addEventListener('timeupdate', onProg);
		v.addEventListener('progress', onProg);
		v.addEventListener('durationchange', onDuration);
		v.addEventListener('loadedmetadata', onMeta);
		v.addEventListener('volumechange', onVol);
		v.addEventListener('ratechange', onRate);
		v.addEventListener('ended', onEnded);
		v.addEventListener('click', onClick);
		v.addEventListener('dblclick', onDoubleClick);

		return () => {
			v.removeEventListener('timeupdate', onTime);
			v.removeEventListener('seeking', onSeeking);
			v.removeEventListener('timeupdate', onProg);
			v.removeEventListener('progress', onProg);
			v.removeEventListener('durationchange', onDuration);
			v.removeEventListener('loadedmetadata', onMeta);
			v.removeEventListener('volumechange', onVol);
			v.removeEventListener('ratechange', onRate);
			v.removeEventListener('ended', onEnded);
			v.removeEventListener('click', onClick);
			v.removeEventListener('dblclick', onDoubleClick);
			v.textTracks.removeEventListener('addtrack', onTextTracksMutate);
			v.textTracks.removeEventListener('removetrack', onTextTracksMutate);
			v.textTracks.removeEventListener('change', onTextTracksMutate);
		};
	});

	// Reactively swap the controls type when the user flips the
	// settings toggle; the listeners above don't re-run for that.
	$effect(() => {
		// Chromium's own bar stays off while the resume holds, as the
		// custom controls go inert.
		ownVideo.controls = !USE_CUSTOM_PLAYER_CONTROLS && !resumeHolding;
	});

	$effect(() => {
		if (!videoEl || !mediaUrl) return;
		// The stream a handoff let go of waits for the viewer, whose return
		// bumps handoffReturns and runs this again; another one (a pick, a
		// Reload's fresh session) attaches, and ends the wait.
		void handoffReturns;
		if (untrack(() => handoff.attachWaits(mediaUrl))) return;
		// The stream already attached from this URL keeps playing: the
		// effect can run again without its source changing, and
		// re-attaching would restart playback from 0. A recovery lands
		// on a NEW session URL, so it re-attaches.
		if (attachedUrl === mediaUrl) return;

		// A new media source is attaching — whatever burst state the
		// previous stream accumulated is its own. Runs on every real
		// re-attach, so history and direct-URL navigation get fresh
		// budgets exactly like switchToEpisode and the recovery flow.
		// The flush retires the previous source's listeners AND its
		// engine.
		stallMachine.reset();
		sourceScope.flush();
		teardown();
		attachedUrl = mediaUrl;
		lengthFor = untrack(() => sessionId);
		// A new engine, not started yet; and a stream the viewer picked
		// while the episode was handed off ends the handoff: it plays
		// here, as any pick does.
		if (handoff.attaching()) ownVideo.autoplay = true;
		// The unload above set the element paused without a `pause`
		// event; the stream attaching now is on its way. Told before the
		// resume hold, below, takes the element's autoplay off.
		startWatch.attach(videoEl.autoplay);
		// Source-scoped listeners — the resume seek, the progress
		// marking and the position kept for the next visit — belong to
		// the stream attaching here; the module owns the arrangement.
		// Armed AFTER the flush, which retires the previous source's.
		// It also says where the stream starts: an hls engine begins
		// loading at a resume point's fragment, below, so nothing
		// before that fragment is fetched or shown.
		const { startAt, endHold, heading, resumesAt } = armSourceScopedListeners({
			video: videoEl,
			showId: id,
			episode: episodeNum,
			scope: sourceScope,
			row: fromRow,
			onResumeHold: (holding) => {
				resumeHolding = holding;
			},
			// Only hls.js is handed the start, below.
			startedAtPoint: mediaKind !== 'mp4' && Hls.isSupported(),
			// A file that holds the episodes after this one too, watched to
			// its end, marks the last of them watched.
			onFinished: fileFinished(
				episodeNum,
				untrack(() => coversTo)
			),
			// The file the play serves, which a kept place is opened in.
			served: untrack(() => ({ covers: coversTo, split: coversSplit }))
		});
		endResumeHold = endHold;
		startResumeAt = resumesAt;
		startHeading = heading;
		// Handed off: a resume hold would start the stream itself once
		// its seek lands. The seek still goes to the point.
		if (handoff.handedOff) endHold();
		playerError = null;
		failedStreamError = null;
		// A switch from another show's player hands its speed over, played
		// once the stream's metadata has loaded ($lib/play/rate-carry).
		const stopRate = applyCarriedRate(videoEl, id);
		if (stopRate) sourceScope.add(stopRate);

		// One held retry pending per source: a second failure inside
		// a hold re-arms it rather than adding a second startLoad,
		// which would only abort the first's fragment. The engine arms
		// it; the element's own error, below, cancels it too, since
		// the retry it would fire starts the engine under the surface.
		// It retires with the source.
		let cancelHeldRetry: (() => void) | null = null;
		const dropHeldRetry = () => {
			cancelHeldRetry?.();
			cancelHeldRetry = null;
		};
		sourceScope.add(dropHeldRetry);

		// Native <video> error events fire for HTTP 4xx/5xx and codec
		// failures alike. Wire one listener that covers both the MP4
		// path and the native-HLS fallback so the user sees something
		// when upstream returns 403 / the byte-stream is unreadable.
		const onVideoError = () => {
			dropHeldRetry();
			const err = videoEl?.error;
			const code = err?.code ?? 0;
			const codeName =
				{
					1: 'aborted',
					2: 'network',
					3: 'decode',
					4: 'not-supported'
				}[code] ?? 'unknown';
			const reason = `${codeName}${err?.message ? ` (${err.message})` : ''}`;
			// Network errors are the rotated-URL signature regardless of
			// how the user landed on the page (cached resolve OR fresh).
			// The earlier cache-hit-only gate let fresh-resolve sessions
			// dead-end after sleep; the policy helper widens the gate to
			// any code-2 / hls networkError, capped at one auto-retry
			// per session via hasAutoRetried. Decode / not-supported /
			// aborted aren't URL-rotation symptoms — surface them.
			// canRecoverFromStaleStream also gates: a fast initial error
			// can fire before detail/config land, in which case we surface
			// the overlay (whose Reload button will pick up the work
			// once the metadata is in) instead of burning the budget on
			// a recovery that would silently bail. Nor does it start for
			// an episode no play can reach, or while the airing lookup is
			// out: the switch would decline it ($lib/play/reload-offer).
			if (
				shouldAttemptStaleStreamRetry({ err: { source: 'video', code }, hasAutoRetried }) &&
				canRecoverFromStaleStream({ detail, switchBusy, handedOff: handoff.handedOff }) &&
				reloadEnd === null &&
				!airingIsPending
			) {
				hasAutoRetried = true;
				void recoverFromStaleStream(`video ${reason}`);
				return;
			}
			playerError =
				exhaustedStallOverlayMessage({ source: 'video', code }, hasAutoRetried) ??
				m.play_error_playback_technical({ detail: reason });
		};
		const errorTarget = videoEl;
		errorTarget.addEventListener('error', onVideoError);
		sourceScope.add(() => errorTarget.removeEventListener('error', onVideoError));

		// MP4 sessions stream from the local proxy with byte-range
		// support; the <video> element handles seek natively, no need
		// for hls.js. HLS sessions still go through hls.js so that
		// chromium without native HLS works (it doesn't, on Linux).
		// Whether a source was attached below, tracked locally: the
		// effect must not read `playerError` after writing it, or it
		// subscribes to its own write and reruns until Svelte gives up.
		let sourceAttached = true;
		if (mediaKind === 'mp4') {
			videoEl.src = mediaUrl;
		} else if (Hls.isSupported()) {
			// The page starts the engine once the levels are in and the
			// quality control has chosen the start level
			// ($lib/play/arm-quality), through the handoff gate (below).
			hls = new Hls({
				lowLatencyMode: false,
				autoStartLoad: false,
				...HLS_STALL_LOAD_POLICY,
				...HLS_BUFFER_POLICY
			});
			// The engine retires with its source: the next attach's
			// flush, or the page leaving. Its captions stop being steered
			// first, so the engine switching its tracks off as it goes is
			// not brought back.
			const engine = hls;
			const captions = createCaptionSync(videoEl, engine, Hls.Events);
			captionSync = captions;
			sourceScope.add(() => {
				captions.dispose();
				if (captionSync === captions) captionSync = null;
			});
			sourceScope.add(() => {
				engine.destroy();
			});
			// The level the stream plays is the app's choice, not the
			// engine's bandwidth estimate: Auto at the highest level from
			// the start (or the level picked earlier in the player
			// session), down a level when playback stalls, back up once it
			// runs healthy, or the one the viewer picks from the menu.
			const quality = armQuality({
				engine,
				events: Hls.Events,
				video: videoEl,
				// The page starts the engine (below), so a handoff can hold
				// the start until the viewer comes back.
				holdsStart: false,
				onView: (view) => {
					// A stream retiring takes its levels with it; both menus'
					// Quality lists follow the model this feeds, and close
					// (the effects beside closePcMenu and closeMore).
					qualityView = view;
				}
			});
			qualityControl = quality;
			sourceScope.add(() => {
				quality.dispose();
				if (qualityControl === quality) qualityControl = null;
			});
			// Started once the levels are in and the quality control has
			// set the start level (its handler is the earlier one): at
			// once, or, with the episode handed to another player, when
			// the viewer comes back.
			const startHere = () => {
				handoff.engineStarted();
				startEngine(engine, startAt);
			};
			hls.on(Hls.Events.MANIFEST_PARSED, () => {
				handoff.manifestParsed();
				handoff.whenWatching(startHere);
			});
			sourceScope.add(() => handoff.drop(startHere));
			hls.loadSource(mediaUrl);
			hls.attachMedia(videoEl);
			// One guard per source: a fragment the engine keeps asking
			// for is a stream that cannot be buffered, and asking on
			// gets the address refused by the host. Past the allowance
			// the engine stops and the failure surfaces like any other
			// the player cannot recover from.
			const loopGuard = new FragmentLoopGuard();
			hls.on(Hls.Events.FRAG_LOADED, (_, data) => {
				stallMachine.fragmentLoaded(data);
				if (!loopGuard.loaded(fragmentLoopKey(data.frag), data.frag.start)) return;
				engine.stopLoad();
				handoff.engineStopped();
				dropHeldRetry();
				console.warn('[play] fragment loop guard: engine stopped on fragment', data.frag.sn);
				playerError = fragmentLoopOverlayMessage();
			});
			// A fragment the back buffer let go of is loaded again by a
			// seek back, not by a loop.
			hls.on(Hls.Events.BACK_BUFFER_REACHED, (_, data) => loopGuard.released(data.bufferEnd));
			hls.on(Hls.Events.ERROR, (_, data) => {
				if (!data.fatal) return;
				// An engine the guard stopped stays stopped: no hold, no
				// nudge, no recovery would do anything but start it again.
				if (loopGuard.hasTripped) return;
				// A fatal while a retry is pending supersedes it: a hold
				// re-arms it, and anything else — the buffer nearly out,
				// a media error — takes a path the old retry would only
				// start the engine under.
				dropHeldRetry();
				const err = { source: 'hls', type: data.type, details: data.details } as const;
				const action = stallMachine.failure({
					err,
					hasAutoRetried,
					rendition: data.frag?.type,
					bufferAheadSeconds: videoEl
						? bufferAheadSeconds(videoEl.buffered, videoEl.currentTime)
						: 0,
					playbackRate: videoEl?.playbackRate
				});
				// A network failure with buffered media in hand is not yet
				// a failure the user can see: hold, and ask the engine to
				// load again after a growing delay, quietly. The recovery
				// and its notices are for a player with nothing left to
				// play. The timer watches the runway while it waits — a
				// seek or a rate change drains the buffer sooner than the
				// delay allowed for — and retires with the source.
				if (action.act === 'hold') {
					cancelHeldRetry = scheduleHeldRetry({
						delayMs: action.delayMs,
						runwaySeconds: () =>
							videoEl
								? runwaySeconds(
										bufferAheadSeconds(videoEl.buffered, videoEl.currentTime),
										videoEl.playbackRate
									)
								: 0,
						marginSeconds: HOLD_RUNWAY_MARGIN_S,
						fire: () => {
							cancelHeldRetry = null;
							// Handed off, the viewer's return restarts it.
							if (handoff.handedOff) return;
							engine.startLoad();
						}
					});
					return;
				}
				// A host-slow stall on a stream that was playing: retry
				// the SAME stream. startLoad keeps the buffer and the
				// position — no session swap, no loading overlay; a
				// re-resolve would return the same crawling URL at the
				// price of a full interruption.
				if (action.act === 'nudge' && hls) {
					// Handed off, the viewer's return restarts it.
					if (handoff.handedOff) return;
					if (action.toast) toastStore.push(stallNudgeToast());
					hls.startLoad();
					return;
				}
				// canRecoverFromStaleStream gate mirrors the <video> path —
				// fast initial fatal errors can land before detail/config
				// populate; surface the overlay instead of consuming the
				// budget on a no-op recovery.
				if (
					action.act === 'recover' &&
					canRecoverFromStaleStream({ detail, switchBusy, handedOff: handoff.handedOff }) &&
					reloadEnd === null &&
					!airingIsPending
				) {
					hasAutoRetried = true;
					void recoverFromStaleStream(`hls ${data.details}`);
					return;
				}
				playerError =
					exhaustedStallOverlayMessage(err, hasAutoRetried) ??
					m.play_error_playback_technical({ detail: `${data.type} / ${data.details}` });
			});
		} else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
			videoEl.src = mediaUrl;
		} else {
			playerError = m.play_error_hls_unsupported();
			sourceAttached = false;
		}

		// Sidecar subtitle tracks: the session lists them at the media
		// URL's origin, one <track> per listing on the video, removed
		// with the source like the engine is.
		if (sourceAttached) {
			sourceScope.add(
				armSidecarTracks(
					videoEl,
					mediaUrl,
					sessionId,
					uiLocale(),
					untrack(() => startingCaption(id)),
					captionSync ?? undefined
				)
			);
		}
	});

	// Every show this page showed, recorded as the route names it: by
	// the time the page is destroyed the route names where the viewer
	// went ($lib/play/show-release).
	const showReleases = createShowReleases(clearForShow);
	$effect.pre(() => showReleases.showing(() => id));
	// A level picked in the player lasts for the player session: the
	// next episode keeps it, and another show or leaving lets it go
	// ($lib/play/quality-session).
	$effect.pre(() => playerSession.shows(id));
	onDestroy(() => {
		playerSession.ends();
		// Leaving the page ends playback: the stream's engine and
		// listeners retire, the element unloads and leaves the page,
		// and picture-in-picture, which shows it, closes. Abandoned
		// resolves would otherwise keep streaming events to a closed
		// page and hold the provider's rate-limit slots.
		sourceScope.flush();
		teardown();
		startWatch.dispose();
		ownVideo.removeEventListener('play', comeBack);
		releasePlayerVideo(ownVideo);
		showReleases.leave();
	});

	// describeError / describePlayFailure live in $lib/play/error-copy
	// so the message branches can be unit-tested directly.

	/** Hard-failure overlay state — distinct from `playerError` (which
	 *  shows in the player area when the video element / hls.js errors
	 *  *during* playback). This one fires when the play *call* itself
	 *  fails (switchToEpisode catch); the overlay must follow the user
	 *  even if they've scrolled to the episode strip. */
	let playFailure = $state<{ episode: number; range: string | null; message: string } | null>(null);
	// A step the viewer took onto an episode with no dub, with the
	// video sources on: told so, with one click to the subtitles
	// ($lib/play/no-dub).
	let noDubOffer = $state<{ episode: number; place: number | undefined } | null>(null);
	// The note under the player about the episode's audio
	// ($lib/play/dub-caught, drawn by $lib/play/dub-slip): a dub caught as the original audio and the
	// look for a real one, or auto-play's subtitles for an episode with
	// no dub. It waits for the guess slip, and out fullscreen.
	let dubSlip = $state<DubSlipState>('hidden');
	const dubSlipUp = $derived(dubSlipDrawn(dubSlip, playLink.slip !== 'none', isFullscreen));
	// A dub play the self-check may check: what it found opens the slip.
	const dubChecked = $derived(dubCheckOf(page.url.searchParams));
	// The session a caught dub was said for is not said twice
	// ($lib/play/dub-slip `CaughtWatch`). The watch waits out a switch,
	// which may take the viewer elsewhere or leave them where they are,
	// and asks again once it is over.
	const caughtWatch = new CaughtWatch();
	$effect(() => {
		const session = sessionId;
		return caughtWatch.follow(session, () => sourcesOn && dubChecked && !switchBusy, dubCheckNow, {
			now: () => ({ slip: dubSlip, session: sessionId, switching: switchBusy }),
			set: (next) => (dubSlip = next)
		});
	});
	/** "Look for the dub": the episode again in the dub at the moment on
	 *  screen, else with subtitles there ($lib/play/dub-caught). Its
	 *  plays say nothing of their own: the slip says how it went. */
	async function onLookForDub() {
		// A switch holds the page: the slip draws its look as waiting and
		// turns a press away (`waiting`), before it drops anything.
		if (dubSlip !== 'caught') return;
		dubSlip = 'looking';
		const ep = episodeNum;
		dubSlip = await lookForDub({
			at: () => videoEl?.currentTime ?? currentTime,
			forget: () => clearForShow(id),
			// What the file on screen holds, as Reload reads it
			// ($lib/play/dub-look-play).
			play: lookPlay({
				episode: ep,
				served: { covers: coversTo, split: coversSplit },
				capture: (seconds, holds) => recoveryResume.capture(id, ep, seconds, holds),
				switchTo: (place, ask) => switchToEpisode(ep, place, ask)
			})
		});
	}

	// Drop the per-show page-cache when the show id changes. The route
	// mounts the page afresh for another show (./+layout.svelte), which
	// a switch to a card's pick does (switchToPick), so this only
	// guards a page mounted without that layout — but the defense is
	// one line. Same contract /anime/[id]'s
	// id-change reset enforces. Episode changes within the same show
	// keep the cache (id stable → effect doesn't refire), so prev/next
	// pagination stays instant.
	// A show change under the page cancels the old show's reads, so the
	// strip is opened again for the new show: nothing else would read it.
	// The show the strip was opened for at mount.
	let stripShow = untrack(() => id);
	$effect(() => {
		const current = id;
		resetEpisodePageCache(kitsuPageCache);
		showReads.end();
		beyondReads.end();
		dropLook();
		showReads = beginVisit();
		if (current === stripShow) return;
		stripShow = current;
		untrack(() => {
			jumpAim = null;
			highlightEp = null;
			rawWindowed = null;
			episodesError = null;
			const req = stripPager.open(stripPager.pageOf(tileOf(episodeNum, offered)));
			if (req.fetch) void fetchEpisodesPage(req.page, req.gen, { initial: true });
		});
	});

	onMount(() => {
		if (!id) {
			detailError = m.play_error_no_show_id();
			return;
		}
		void pageReads
			.keep(kitsuAnimeDetail(id, { signal: pageReads.signal }))
			.then((d) => {
				detail = d;
				const seed = (d.canonical_title ?? '').split(/\s+/).slice(0, 2).join(' ').trim();
				if (seed.length >= 2) {
					void pageReads
						.keep(kitsuSearch(seed, { signal: pageReads.signal }))
						.then((hits) => {
							similar = hits.filter((h) => h.id !== d.id).slice(0, 12);
						})
						.catch(() => {
							similar = [];
						});
				} else {
					similar = [];
				}
			})
			.catch((e) => {
				detailError = m.play_error_load_failed({
					reason: describedOr('player: a failed read could not be worded', describeError, e)
				});
			});

		// Open the ep grid at the page containing the current episode
		// so the user lands on their session, not page 1 of a long
		// show. Pagination is local — URL drives session/ep, not page.
		const startReq = stripPager.open(stripPager.pageOf(tileOf(episodeNum, offered)));
		if (startReq.fetch) void fetchEpisodesPage(startReq.page, startReq.gen, { initial: true });

		settingsPress.follow(
			pageReads
				.keep(settingsGet({ signal: pageReads.signal }))
				.then((c) => {
					config = c;
				})
				.catch(() => {
					config = null;
				})
				.finally(() => {
					configRead = true;
				})
		);
	});

	// Breadcrumb: Home › <title> › EP <n>, ending at the title for a
	// show of one video ($lib/play/play-trail). Re-runs when the episode
	// number flips (next/prev buttons replaceState the URL) or when
	// the title finally lands. The leaf is plain text — current page
	// gets no href in the trail. Named through the keeper, so the
	// layout's reset for the navigation keeps it whichever runs first.
	$effect(() => {
		pageTrail.name(
			page.url.pathname,
			playTrail({
				title: detail?.canonical_title ?? null,
				showHref,
				episode: playingShort,
				single: singleVideo
			})
		);
	});

	// Background prefetch: warm every episode visible in the strip
	// concurrently so any click in the page is instant. Re-runs when
	// the strip page changes (different `episodes` array) or settings
	// flip the audio mode. The play-cache dedupes across calls — duplicate
	// keys share a single in-flight promise, so reloading the same page
	// after a swap doesn't refire requests already resolved.
	//
	// The backend does not see all of these at once. The play cache
	// caps background warms at PREFETCH_CONCURRENCY (2,
	// `$lib/play/prefetch-slots`) and only a foreground click — or the
	// detail page's resume warm, which a click waits on — bypasses
	// that, and the backend paces provider
	// traffic again through ScraperGate, which spaces background
	// admits and refuses them outright while its breaker is open.
	// Widening the radius here changes how many are queued, not how
	// many are in flight.
	// Each visit to an episode, counted anew: the place the warms are
	// asked from, so a warm that failed is asked again once the viewer
	// moves, coming back included.
	const episodeVisit = createVisits<number>();
	$effect(() => {
		// A captions pick names another choice: warm again for it.
		void captionPicks;
		// Read before anything returns, so every move is counted.
		const stand = `episode-visit-${episodeVisit(episodeNum)}`;
		if (!detail || !config || !episodes) return;
		// Wait for the airing answer — warming on mount with airing
		// still in flight would resolve greyed-out future episodes.
		if (airingIsPending) return;
		// ...and for the availability probe, or the null playable cap
		// reads as unbounded and the warm resolves padded tiles
		// the provider hasn't catalogued.
		if (!availabilityResolved) return;
		const title = detail.canonical_title;
		if (!title) return;
		// ...and for where the viewer goes from here, as the backend
		// answers it: a step it shuts is not warmed, on the strip either
		// ($lib/play/warm-plan `stepShut`). Once asking it failed, nothing
		// is known to leave out, and the warms go out without it.
		const around = playerSteps.now('player')?.around;
		if (around === undefined && !playerSteps.failed()) return;
		const mode = audio;
		// The version remembered for the show on its detail page — the
		// one the session playing here was resolved for.
		const version = storedChoice(id);
		// Which tiles to warm — and how wide, given the caching
		// setting — is the module's decision; the page only feeds it
		// the runtime inputs.
		const targets = playPageWarmTargets({
			cacheResolutions: config.cache_resolutions,
			visible: episodes.map((ep) => ep.number ?? ep.relative_number ?? null),
			next: stepOnWarmed(around?.next),
			shut: stepShut(around?.next),
			airing,
			playableCount: playableEpisodeCount,
			listed: warmListed,
			singleVideo
		});
		for (const targetEp of targets) {
			// Built now, not when the warm's slot frees up (see the detail
			// page's warm). A prefetch must NOT update Continue Watching —
			// switchToEpisode (the click path) does that.
			const args = playArgsFor({
				title,
				episode: targetEp,
				mode,
				show: detail,
				prefetch: true,
				version,
				caption: storedCaption(id, mode),
				// The click may take this warm's session: it answers for the
				// guessed card's row, naming its show, as the click would.
				kitsuId: playingAs.kitsuId,
				guessRow: playingAs.guessRow,
				cardRow: playingAs.cardRow,
				guessId: playingAs.guessId,
				shownId: playingAs.shownId
			});
			// Asked from this visit to the episode on screen: a warm that
			// failed is not walked again for a redraw of what this effect
			// reads, only once the viewer moves or what the sources keep
			// changes ($lib/play/play-cache-warm).
			void fireWarm(
				makeKey(id, targetEp, mode, version, args.guess_row, args.caption, args.card_row),
				(emit, signal) => playStream(args, emit, signal),
				stand
			)?.catch(() => {
				/* click surfaces errors when it fires; abort on unmount
				 *  rejects with "aborted" which we swallow */
			});
		}
	});

	/** Switches started on this page, so a recovery can tell whether
	 *  one started while its eviction was out, and whether its own
	 *  fresh resolve started at all (recoverFromStaleStream). */
	let switchesStarted = 0;
	/** The playback error of the stream on screen, kept while it is off
	 *  screen for a replacement that has not attached: a recovery
	 *  clears it as it begins. Anything that leaves that stream on
	 *  screen — a switch that fails, or whose navigation does — puts it
	 *  back. Forgotten when a stream attaches. */
	let failedStreamError: string | null = null;

	/** Switch to `targetEp`; `place`, a later episode the file of
	 *  `targetEp` is expected to hold the viewer's place in, which the
	 *  backend plays instead when the file it serves holds `targetEp`
	 *  alone. `ask` says who asked and in which audio
	 *  ($lib/play/no-dub): auto-play onto an episode with no dub plays
	 *  it with subtitles at once, and the slip under the player says so.
	 *  It plays once the audio it asks in is known: the one `ask` names,
	 *  else the page's ({@link settingsPress}); what the page refuses now
	 *  is not waited for. Never rejects. */
	async function switchToEpisode(
		targetEp: number,
		place?: number,
		ask: SwitchAsk = {}
	): Promise<SwitchEnd> {
		const refused = switchRefuses(
			airingIsPending,
			standingOf(targetEp, ask.mode ?? audio),
			sourcesOn
		);
		if (!detail || switchBusy || refused) return SKIPPED;
		let end: SwitchEnd = SKIPPED;
		await settingsPress.run(ask.mode !== undefined || ownAudio(), async () => {
			// Played again with subtitles when auto-play met an episode with
			// no dub ($lib/play/no-dub-fallback).
			end = await switchFallingBack(ask, {
				switchOnce: (asked) => switchOnce(targetEp, place, asked),
				subbed: () => (dubSlip = 'not_found')
			});
		});
		return end;
	}

	/** One switch, as `switchToEpisode` asks it. Most switches are started
	 *  with nobody holding their promise, so $lib/play/episode-switch
	 *  settles a throw in it: the lock goes, the throw is logged, and the
	 *  viewer sees the play's failure while the switch is still theirs.
	 *  Never rejects. */
	function switchOnce(
		targetEp: number,
		place: number | undefined,
		ask: SwitchAsk
	): Promise<SwitchEnd> {
		// The audio asked: the page's, unless the switch names one (the
		// subtitles for an episode with no dub, $lib/play/no-dub).
		const asked: SwitchAsked = { ...ask, mode: ask.mode ?? audio, sourcesOn };
		return endOfSwitch(
			targetEp,
			asked,
			(sw) => switchEpisode(targetEp, { place, ask, asked }, sw),
			{
				hold: (episode) => {
					switchBusy = true;
					switchTarget = episode;
					switchProgress = null;
				},
				letGo: () => {
					switchBusy = false;
					switchTarget = null;
				},
				// Cleared for the stream the switch brings; kept to put back if
				// the switch fails, or its navigation does, and the failed
				// stream stays on screen.
				takeError: () => {
					const taken = playerError ?? failedStreamError;
					playerError = null;
					return taken;
				},
				putBackError: (error) => (playerError ??= error),
				// A play of the video playing again (a Reload, or the player's
				// own recovery) names it as the player does, all its episodes.
				showFailure: (episode, message) =>
					(playFailure = {
						episode,
						range: episode === episodeNum ? unitLabel : null,
						message
					}),
				word: wordFailure
			}
		);
	}

	/** A play's failure worded without the other audio's answer, for a
	 *  switch that threw, or whose lookup for that answer did. */
	function wordFailure(e: unknown): string {
		return describePlayFailure(e, { otherAudio: null, single: singleVideo });
	}

	async function switchEpisode(
		targetEp: number,
		{ place, ask, asked }: { place: number | undefined; ask: SwitchAsk; asked: SwitchAsked },
		sw: EpisodeSwitch
	): Promise<SwitchEnd> {
		if (!detail || switchBusy) return SKIPPED;
		// Single choke point for every navigation path — tile clicks,
		// prev/next, auto-play-next: an unaired target is a doomed
		// resolution, no matter who asked. While the airing lookup is
		// in flight everything reads as aired (airing is null), so
		// switches hold until the answer lands;
		// aired-but-uncatalogued targets above the provider's count are
		// equally doomed (catalog lag), and so is any episode of a
		// delisted show ($lib/play/reload-offer). Every path lands here,
		// including auto-play-next, which no card state would cover.
		// Judged in the audio the switch asks in: a recovery of a
		// subtitled episode asks in the subtitles, whatever the dub's
		// answer says.
		// A step onto an episode that cannot be played right now does what
		// its card does: it checks again, and plays it if it is back
		// ($lib/play/step-enabled `switchGate`).
		const gate = switchGate(airingIsPending, standingOf(targetEp, asked.mode), sourcesOn);
		if (gate === 'recheck') void onRecheckEpisode(targetEp, ask);
		if (gate !== 'switch') return SKIPPED;
		const title = detail.canonical_title;
		if (!title) return SKIPPED;
		// Where the viewer goes from the episode switched to, asked now,
		// so the buttons name it as the switch lands ($lib/play/player-steps).
		void warmPlayerSteps(
			playerStepsAsk(stepsCap, extraEpisodes, targetEp, {
				kitsuId: id,
				mode: audio,
				version: askedCopy(id, audio, storedChoice(id))
			})
		);
		const mode = asked.mode;
		// A note about the episode on screen's audio leaves with it: once
		// the switch has taken the viewer to another episode, not before,
		// as a switch that fails leaves them where the note is about.
		const leaving = targetEp !== episodeNum;
		// The show, visit and flags this switch is for, and its request,
		// taken at the click ($lib/play/owned-play): a late answer is
		// judged against them, as the visit it was for may be over. (The
		// route mounts a new page for another show, ./+layout.svelte,
		// since `detail` loads only on mount.)
		const here = navigationClaims.claim();
		const owner = claimPlay(
			id,
			() => visit,
			() => gone || !here()
		);
		const show = detail;
		const guess = fromGuess;
		const row = fromRow;
		// What the switch names as its show: the page's, or a guess named
		// apart — the link, once the card was linked from here.
		const as = playingAs;
		const version = storedChoice(owner.showId);
		const playArgs = playArgsFor({
			title,
			episode: targetEp,
			mode,
			show,
			version,
			caption: storedCaption(owner.showId, mode),
			kitsuId: as.kitsuId,
			guessRow: as.guessRow,
			cardRow: as.cardRow,
			// The guess, apart from the page's id: the watch's record carries it
			// onto the card's row when the switch lands on that row's listing.
			guessId: as.guessId,
			shownId: as.shownId
		});
		// The episode is marked started as it is chosen; its watch is
		// recorded only once the player opened on it.
		markStarted(owner.showId, targetEp, undefined, row);
		switchesStarted += 1;
		sw.hold(owner.isCurrent);
		// Hits the play-cache: ep+1 was prefetched on mount, so the
		// next-episode click is usually instant. Streaming variant
		// surfaces `<provider> ✓` ticks under the Lottie when the
		// click races a prefetch that hasn't finished yet.
		const outcome = await runOwnedPlay(
			owner,
			() =>
				getOrFire(
					makeKey(
						owner.showId,
						targetEp,
						mode,
						version,
						playArgs.guess_row,
						playArgs.caption,
						playArgs.card_row,
						// A play asked with a place may be answered with that
						// later episode, and is kept apart from the episode's own.
						place
					),
					// The backend writes no history as it resolves: the
					// watch is recorded below, once the player opened.
					(emit, signal) =>
						playStream(
							place === undefined
								? { ...playArgs, record_later: true }
								: { ...playArgs, place, record_later: true },
							emit,
							signal
						),
					(p) => {
						switchProgress = progressLabel(p);
					}
				),
			// The play's own failure is said even when the lookup that adds
			// the other audio to its copy throws.
			(e) =>
				wordedOrPlain(
					() =>
						describePlayFailureFromCache(
							e,
							{ kitsuId: owner.showId, mode, episode: targetEp },
							{ single: singleVideo }
						),
					() => wordFailure(e)
				)
		);
		// switchToEpisode is the play *call* failing — the user might
		// be scrolled into the episode strip when this fires, so a
		// fixed-position overlay is the only visible surface.
		// playerError stays for *playback*-time errors. An abandoned
		// failure says nothing: it is about a visit the viewer left.
		if (outcome.kind === 'failed') {
			// Nothing replaced the stream on screen: its error still
			// stands, with its Reload, or with the dead end it is at
			// ($lib/play/reload-offer).
			const shows = failedSwitchShows(outcome.error, asked);
			if (shows === 'no-dub') noDubOffer = { episode: targetEp, place };
			sw.failed(shows === 'failure' ? outcome.message : null);
			return { kind: 'failed', error: outcome.error, asked };
		}
		if (outcome.kind === 'abandoned') return SKIPPED;
		// The viewer left while the session was on its way: nothing
		// below is theirs any more, least of all a navigation back
		// into the player.
		if (gone) return SKIPPED;
		// Reset the one-shot auto-retry budget only on a real episode
		// switch on the visit still on screen — Next/Prev/pick are
		// distinct session-classes, so each gets its own shot.
		// Resetting on a same-episode landing (the auto-recovery path,
		// and the manual Reload path) would let chronically expired CDN
		// URLs loop unbounded through eviction + resolve.
		if (
			outcome.current &&
			shouldResetStaleStreamBudget({ currentEpisode: episodeNum, targetEpisode: targetEp })
		) {
			hasAutoRetried = false;
			stallMachine.reset();
		}
		// The player on screen belongs to another visit: leave it. Its
		// player never opens on this play, so nothing is recorded.
		if (!outcome.current) return SKIPPED;
		// The episode the session plays: the request may have named it
		// by a number it no longer carries.
		const played = followPlayed(owner.showId, outcome.session, targetEp);
		/* eslint-disable svelte/no-navigation-without-resolve */
		// goto navigates within the same route, so the page doesn't
		// fully unmount — `$effect` above re-fires with the new
		// session, and hls.js swaps source. replaceState: true so
		// prev/next don't accumulate history entries — back from
		// /play/[id] always returns to /anime/[id].
		//
		// Awaited, so the switch stays busy until the navigation has
		// landed: the next stream attaches there, and starts its
		// resume hold if it has a point, before the lock is let go. A
		// navigation that fails is not a failed play.
		const opened = await openThenRecord(
			async () => {
				await goto(
					resolve('/play/[id]', { id: owner.showId }) +
						withRow(
							withGuess(
								buildPlayQuery(outcome.session, played, version ?? null, {
									subbed: mode === 'sub' && audio !== 'sub',
									showAudio
								}),
								guess
							),
							row
						),
					{ replaceState: true }
				);
				if (leaving) dubSlip = 'hidden';
			},
			() =>
				sw.landed(
					playerOpened(
						page,
						resolve('/play/[id]', { id: owner.showId }),
						outcome.session.session_id
					)
				),
			// Stamp Continue Watching once the player opened on the
			// episode, and only then. The tracker mirror is
			// renderer-driven — the backend is stateless — and a guessed
			// match writes nothing to the user's trackers unless its play
			// landed on the card's own listing.
			() => {
				// A guess whose play landed on the card's own listing is
				// recorded and mirrored as a play from the show's page is.
				const record = playedRecord(
					{
						...playArgs,
						episode: markedEpisode(playArgs.episode, outcome.session.episode)
					},
					as.recordAs,
					guess,
					outcome.session
				);
				void recordPlayed(
					{
						args: record.args,
						showId: owner.showId,
						episode: played,
						show,
						mirror: record.mirror && as.mirrors,
						unverified: outcome.session.episode_unverified
					},
					{ markWatched: recordWatch, syncTrackers: syncWatchedToTrackers }
				);
			}
		);
		/* eslint-enable svelte/no-navigation-without-resolve */
		// Nothing replaced the stream on screen: its error stands —
		// unless the navigation failed, or settled elsewhere, because the
		// viewer went away.
		if (!opened) sw.unreplaced();
		return opened ? PLAYED : SKIPPED;
	}

	/** "Switch to it now": the same episode, from `at`, the place the
	 *  picker opened at, or else where playback stands — or the pick's
	 *  own episode, when the viewer is further
	 *  along in it, as Continue would play it — on the stream of the show
	 *  picked for the card
	 *  ($lib/play/switch-show.ts). The between-episodes loading band
	 *  holds the player meanwhile. The route mounts the page afresh for
	 *  the other show (./+layout.svelte); a stream that cannot be had
	 *  leaves the episode on screen and says so, while the viewer is
	 *  still on the player. */
	async function switchToPick(at?: Place) {
		const pick = playLink.linked;
		// A pick with its own Sub or Dub plays in it, and else in the
		// session's.
		if (pick && storedAudio(pick.id) !== undefined) return runSwitchToPick(at);
		await inKnownAudio(() => runSwitchToPick(at));
	}
	async function runSwitchToPick(at?: Place) {
		await runPickSwitch(
			playLink.linked,
			{
				busy: () => switchBusy,
				setBusy: (busy) => {
					switchBusy = busy;
					if (busy) {
						switchProgress = null;
						actions.started();
					}
				},
				playback: () => ({
					at: standsAt(),
					rate: videoEl?.playbackRate ?? playbackRate
				}),
				hold: () => holdPlayback(ownVideo),
				storedAudio,
				knownAudio: () => showAudio ?? null,
				carryAudio: carrySwitchAudio,
				takeAudio: (showId) => void takeSwitchAudio(showId),
				choices: (showId, mode) => ({
					version: storedChoice(showId),
					caption: storedCaption(showId, mode)
				}),
				episode: () => episodeNum,
				served: () => ({ covers: coversTo, split: coversSplit }),
				row: () => fromRow,
				claim: () => {
					const claimed = navigationClaims.claim();
					return () => !gone && claimed();
				},
				run: (req, here) => switchShow(pickSwitchEffects(req, here), req),
				failed: (pick) =>
					toastStore.push({
						kind: 'error',
						message: m.play_link_switch_failed({ title: pick.title })
					})
			},
			at
		);
	}

	/** The app's effects for a switch to `req.to` ($lib/play/switch-show). */
	function pickSwitchEffects(req: SwitchRequest, here: () => boolean): SwitchShowDeps {
		const pickId = req.to.id;
		return {
			resolve: (args) => {
				// Where the player the switch opens goes from its episode,
				// asked now, so it names its steps as it opens
				// ($lib/play/player-steps).
				void warmPlayerSteps(
					playerStepsAsk(null, [], Number(args.episode), {
						kitsuId: pickId,
						mode: req.mode,
						version: askedCopy(pickId, req.mode, req.version)
					})
				);
				return getOrFire(
					makeKey(
						pickId,
						Number(args.episode),
						req.mode,
						req.version,
						undefined,
						args.caption,
						// A play naming the card's row is kept apart from one
						// fired without it ($lib/play/play-cache).
						args.card_row,
						args.place
					),
					(emit, signal) => playStream(args, emit, signal),
					(p) => {
						switchProgress = progressLabel(p);
					}
				);
			},
			record: (args, session, episode) =>
				void recordPlayed(
					{
						args,
						showId: pickId,
						episode,
						show: req.to,
						mirror: true,
						unverified: session.episode_unverified
					},
					{ markWatched: recordWatch, syncTrackers: syncWatchedToTrackers }
				),
			carry: (showId, episode, seconds, holds) =>
				recoveryResume.carry(showId, episode, seconds, holds),
			// The pick's own place inside a file that holds it after an
			// earlier episode, kept as Continue keeps it.
			openInside: (showId, own, steps) => openedInside(showId, own, steps),
			noteSwitch,
			played: (showId, session, requested) => followPlayed(showId, session, requested),
			carryRate,
			forget: (showId, row) => {
				recoveryResume.forgetShow(showId);
				takeRate(showId);
				takeSwitch(row);
			},
			open: (showId, session, episode, row) =>
				/* eslint-disable svelte/no-navigation-without-resolve */
				goto(
					resolve('/play/[id]', { id: showId }) +
						withRow(
							buildPlayQuery(session, episode, req.version ?? null, {
								// The audio the switch played the pick in, when it knew
								// one: the pick's player keeps it for the session.
								showAudio: storedAudio(showId) ?? showAudio
							}),
							row
						),
					{ replaceState: true }
				).then(
					() => true,
					() => false
				),
			/* eslint-enable svelte/no-navigation-without-resolve */
			landed: (showId, sessionId) =>
				playerOpened(page, resolve('/play/[id]', { id: showId }), sessionId),
			plan: switchEpisodeOf,
			isCurrent: () => !gone && here()
		};
	}

	/** Hand off to a fresh resolve when the player layer fails
	 *  on what looks like a stale upstream URL (4xx mid-stream, hls.js
	 *  fatal networkError, <video> MEDIA_ERR_NETWORK). Drops the cache
	 *  row server-side AND in memory, then re-runs switchToEpisode for
	 *  the current ep — which cache-misses, resolves, swaps the
	 *  session URL. LoadingOverlay shows naturally during the retry
	 *  because switchBusy goes high inside switchToEpisode.
	 *
	 *  Two entry points: the auto-retry path (gated by
	 *  shouldAttemptStaleStreamRetry) and the manual Reload button on
	 *  the player-error overlay. Both share the same eviction +
	 *  re-resolve flow.
	 *
	 *  Nobody holds the recovery's promise, so $lib/play/recovery-settle
	 *  settles a throw in it: the failed stream's error comes back, with
	 *  its Reload, while the viewer is still on the visit. Never
	 *  rejects. */
	async function recoverFromStaleStream(reason: string): Promise<void> {
		if (!detail) return;
		// An episode playing with subtitles in place of the show's audio is
		// fetched again with them: nothing to wait for.
		await settingsPress.run(
			ownAudio() || subbedOf(page.url.searchParams),
			() =>
				runRecovery(
					(r) => recover(reason, r),
					(error) => (playerError ??= error)
				),
			// Not fetched again: the stream on screen is the failed one.
			() => (playerError ??= failureNow(reason))
		);
	}
	/** What the overlay says of the failed stream now, or an error worded
	 *  from `reason` when it says nothing. */
	const failureNow = (reason: string) =>
		playerError ?? m.play_error_playback_technical({ detail: reason });

	async function recover(reason: string, r: Recovery) {
		if (!detail) return;
		// A switch or re-check holds the switch lock: Reload waits for it.
		// A switch replaces the stream, and one that fails, like a
		// re-check that does not switch, leaves the error and its Reload
		// on screen. (The automatic path never starts under the lock.)
		if (switchBusy) return;
		// The visit this recovery is for ($lib/play/owned-play): a page
		// moved on while the eviction was out must not resolve afresh.
		// Nor must one a switch overtook: the recovery does not hold the
		// switch lock while it evicts ($lib/play/stale-stream,
		// recoveryAfterEviction).
		const here = navigationClaims.claim();
		const owner = claimPlay(
			id,
			() => visit,
			() => gone || !here()
		);
		const atSwitch = switchesStarted;
		// To put back while the stream that failed is still on screen.
		const restore = failureNow(reason);
		failedStreamError = restore;
		// Clear the error AFTER the readiness check so a manual Reload
		// click that races detail loading doesn't wipe the overlay
		// into a blank frame. The user keeps the Reload button to try
		// again once the metadata lands.
		playerError = null;
		r.cleared(restore, owner.isCurrent);
		// The session swap restarts the element at zero; remember the
		// place so the fresh attach can seek back, and tell the user
		// what the upcoming loading overlay is (silence here is what
		// made recoveries read as the app breaking).
		// A stream a handoff let go of reads zero: its playhead is the
		// one it was let go of at.
		// In a file that holds a later episode too, the point carries what
		// the file holds, and the replacement is asked with the later
		// episode the point is in ($lib/play/recovery-place).
		const from = recoveryPoint(episodeNum, handoff.reloadPoint(videoEl?.currentTime ?? 0), {
			covers: coversTo,
			split: coversSplit
		});
		recoveryResume.capture(id, episodeNum, from.point.seconds, from.point.holds);
		// The fresh session gets its own same-stream retry budget.
		stallMachine.reset();
		const toast = stallRecoveryToast(reason);
		if (toast) toastStore.push(toast);
		const title = detail.canonical_title;
		// The settings read has ended by now, unless the show has an audio
		// of its own (recoverFromStaleStream). One that failed leaves the
		// config null, and the audio Sub unless the session was switched or
		// started in a known one, as switchToEpisode plays it: it must not
		// leave Reload doing nothing. The audio the episode on
		// screen plays in: the subtitles it fell back to, when it did.
		const mode = playingAudio;
		console.info('[play] stale-stream recovery:', reason);
		try {
			// The resolution cache keys on the version, so the eviction
			// names the one the failing session was resolved for. It
			// describes the play as every other request does, the captions
			// choice included, though the cache key does not read it.
			await evictPlayCache(
				playArgsFor({
					title,
					episode: episodeNum,
					mode,
					show: detail,
					kitsuId: undefined,
					version: storedChoice(id),
					caption: storedCaption(id, mode)
				})
			);
		} catch {
			/* eviction-endpoint failure shouldn't block retry — the
			 *  server may have already evicted on HEAD-fail */
		}
		// Drop in-memory entries so getOrFire fires fresh. clearForShow
		// is broader than needed (drops sibling episodes too) but the
		// sibling prefetches are warming work; losing them costs only
		// the next slow play, which is acceptable for the retry.
		// The viewer left while the eviction was out: a fresh resolve
		// would only navigate them back. Or a switch overtook it, and its
		// session is the one on its way.
		const turn = recoveryAfterEviction({
			left: !owner.isCurrent(),
			switchedSince: switchesStarted !== atSwitch,
			switchBusyNow: switchBusy
		});
		// A re-check holds the lock and may not switch: the stale stream
		// is still on screen, so its error is offered again — with its
		// Reload, or with the dead end it is at.
		if (turn === 'offer-reload') playerError = restore;
		if (turn !== 'resolve') return;
		// Handed to another player while the eviction was out: resolving
		// again would only load the episode behind it. The failed stream's
		// error comes back, with its Reload, for when the viewer does. A
		// Reload goes on while it is still the viewer's latest word: a
		// handoff since it was pressed clears the pick it made.
		if (handoff.recoveryStandsDown(reason === 'manual reload')) {
			playerError = restore;
			return;
		}
		clearForShow(id);
		// The error went off screen as the recovery began; a fresh
		// resolve that fails leaves the failed stream, so it comes back.
		// So does one the switch declines before it starts — a dead end
		// learned while the eviction was out: the show delisted, the
		// episode past the cap, where it comes back naming the dead end,
		// with no Reload; or a show with no title to resolve. (No
		// recovery starts while the airing lookup is out, and it goes
		// back out only for another show, which the viewer leaving has
		// already turned away above.)
		const switchesBefore = switchesStarted;
		r.handedOver();
		await switchToEpisode(episodeNum, from.place, { mode });
		if (switchesStarted === switchesBefore) playerError ??= restore;
	}

	/** Wired to the Reload button on the player-error overlay. Bypasses
	 *  the hasAutoRetried guard — manual recovery is always allowed.
	 *  recoverFromStaleStream clears playerError itself once it gets
	 *  past the readiness check, so a click that races detail/config
	 *  loading leaves the overlay in place to try again rather than
	 *  flashing into a blank frame. */
	function onReloadStream() {
		comeBackWith();
		void recoverFromStaleStream('manual reload');
	}

	/** Act on the steps from the episode playing: at once when the
	 *  answer for it is in, else once it is, while the step still holds
	 *  the page (`actions`): a viewer's click, unless the page acts on
	 *  its own (`hold`), `waiting` begun meanwhile. Without an answer,
	 *  `steps` is absent. */
	function withSteps(
		act: (steps: Steps | undefined) => void,
		hold: () => () => boolean = () => actions.click(),
		waiting?: () => () => void
	) {
		actWhenHeld(playerSteps.now('player'), () => playerSteps.when('player'), hold, act, waiting);
	}
	/** A step that needed where the viewer goes, which could not be
	 *  asked: it says so, and the next press asks again. */
	function notifyUnchecked() {
		toastStore.push({ kind: 'error', message: m.detail_ep_recheck_failed() });
	}
	/** Auto-play stayed before `episode`, which is held: it says so. */
	function notifyHeld(episode: number) {
		toastStore.push({ kind: 'info', message: m.play_auto_play_held({ episode: String(episode) }) });
	}
	// The buttons and the `p` / `n` keys alike: a press the button would
	// turn away is not a pick ($lib/play/step-enabled). A step the viewer
	// took is their word on what comes next, even when the answer it
	// waited for leaves it nowhere to go: it counts as started either
	// way, so auto-play waiting beside it does not go on.
	// ($lib/play/step-press `pressStep`).
	function onStep(way: StepWay) {
		pressStep<Steps>(way, {
			enabled: () => enabledSteps[way],
			audioKnown: () => stepsMode !== null,
			inKnownAudio: (again) => void inKnownAudio(again),
			withSteps: (act, waiting) => withSteps(act, undefined, waiting),
			waiting: () => stepWait.begin(way),
			started: () => actions.started(),
			unchecked: notifyUnchecked,
			comeBack: comeBackWith,
			go: (episode) => void switchToEpisode(episode)
		});
	}
	const onPrev = () => onStep('previous');
	const onNext = () => onStep('next');
	function onPickEpisode(ep: KitsuEpisode) {
		const n = ep.number ?? ep.relative_number ?? null;
		if (n === null) return;
		// The video playing holds it: its card is the one playing, and a
		// press does nothing ($lib/play/playing-unit).
		if (!pickSwitches(n, episodeNum, stripTile, unit)) return;
		comeBackWith();
		actions.started();
		void switchToEpisode(n);
	}

	// The "Auto-play on/off" button next to the episode-nav cluster
	// shows the new value at once and saves it, in turn with every
	// settings write, so the choice carries across sessions and shows on
	// the Settings page. When its save fails it goes back, with a toast
	// ($lib/play/auto-play-toggle).
	const pressAutoPlay = createAutoPlayToggle({
		show: (value) => {
			autoPlayNext = value;
			if (config) config = { ...config, auto_play_next: value };
		},
		save: (value) => saveField('auto_play_next', value),
		failed: () => toastStore.push({ kind: 'error', message: m.play_auto_play_save_error() }),
		stored: async () => (await settingsGet()).auto_play_next
	});
	// The switch waiting for the settings: its own busy look.
	let autoPlayWaiting = $state(false);
	/** The switch and an episode's end before the settings are in: both
	 *  wait for them, and the end takes a press of the switch made before
	 *  it decides ($lib/play/auto-play-wait). */
	const autoPlayWait = createAutoPlayWait({
		wait: () => settingsPress.wait(),
		busy: (waiting) => (autoPlayWaiting = waiting)
	});
	/** The switch turns the value the settings hold: pressed before they
	 *  are read, it waits for them, for at most five seconds, then turns
	 *  what they hold or gives up and says so; once their read has failed
	 *  it turns the value shown ($lib/play/settings-press). The wait
	 *  holds nothing else of the page: it looks busy on the switch alone.
	 *  The press shows its value at once; its save is not waited for, so
	 *  an end that waited on it goes by the value it shows. */
	function toggleAutoPlayNext() {
		autoPlayWait.press(() => void pressAutoPlay(autoPlayNext), notifySettingsLate);
	}

	/** Wired to <video onended>. The episode ending is no choice of the
	 *  viewer's: while it waits for the answer, a step the viewer took
	 *  that still waits stays theirs, and one they take since passes it
	 *  over. */
	function onVideoEnded() {
		// Auto-play takes only the step the Next button and `n` take
		// ($lib/play/step-enabled): none from a single video, nor while a
		// switch is on its way or would refuse where it goes.
		// Shut before a held episode, it stays, and says so once the
		// settings say auto-play is on.
		if (!enabledSteps.next && heldNext === null) return;
		// Whether it steps is a setting, and where to is asked in the
		// audio they name: before they are in, the end waits for them, for
		// at most five seconds, and for a press of the switch made
		// meanwhile ($lib/play/auto-play-wait). It is no press of the
		// viewer's, so it shows nothing busy and says nothing. Past the
		// wait it goes by the value the page holds, off before any
		// settings were read.
		autoPlayWait.end(decideAtEnd);
	}
	/** The end decides with what the page holds once its wait is over
	 *  ($lib/play/auto-play-end); going on reuses the prev/next
	 *  switchToEpisode pipeline. */
	const decideAtEnd = () =>
		decideAtEndOf({
			audioKnown: () => stepsMode !== null,
			stepOpen: () => enabledSteps.next,
			withSteps: (act) => withSteps(act, actions.automatic),
			enabled: () => autoPlayNext,
			handedOff: () => handoff.handedOff,
			atEnd: () => videoEnded,
			advance: (target) => {
				actions.started();
				void switchToEpisode(target, undefined, { automatic: true });
			},
			unchecked: notifyUnchecked,
			heldStep: () => heldNext,
			held: notifyHeld
		});

	// Hand the currently-playing episode off to the user's mpv (or
	// whichever player they configured). The backend resolves the same
	// upstream URL it would for the embedded path; only the terminal
	// action differs. Successful launches surface as a toast through
	// `toastStore.push` (bottom-right, dock-aware); failures route
	// through the ErrorOverlay modal so the player-spawn-failed case
	// can't be missed. The button itself reports launching state via
	// the `externalBusy` flag (existing m.play_external_launching()
	// label) so the user has feedback even before the toast lands.
	let externalBusy = $state(false);
	let externalError = $state<{ episode: number; range: string | null; message: string } | null>(
		null
	);

	// Syncplay launch — mirrors the external-player flow: pause the
	// embedded video, hand the URL to Syncplay's binary (Syncplay
	// opens its own room dialog + wrapped player), surface success
	// as a toast and failure as ErrorOverlay. Distinct state vars
	// from externalBusy/Error so the user can in principle retry one
	// while the other is busy or failed.
	let syncplayBusy = $state(false);
	// `isSpawnFailure` gates the ErrorOverlay's "Get Syncplay"
	// action affordance — true only when the binary itself was the
	// problem. Resolve-step failures (scraper / network / timeout)
	// suppress the install link, since pointing the user at
	// syncplay.pl wouldn't recover those.
	let syncplayError = $state<{
		episode: number;
		range: string | null;
		message: string;
		isSpawnFailure: boolean;
	} | null>(null);
	/** What the external player and Watch together hand is known: the
	 *  show's title. What they read of the settings is waited for by the
	 *  press ({@link inSettings}, {@link onSyncplay}). */
	const playerHandoffReady = $derived(!!detail?.canonical_title);
	/** The external player, pressed before the settings are in, waits for
	 *  them, busy, for at most five seconds, then goes on, or gives up and
	 *  says so; a read that failed leaves nothing to wait for
	 *  ($lib/play/settings-press). It names the player they set. */
	const inSettings = (act: () => unknown) => settingsPress.run(config !== null, act);
	/** What a download hands is known: the show, and what has aired, which
	 *  caps the episodes it offers. */
	const downloadReady = $derived(detail !== null && !airingIsPending);
	// Whether each entry that hands the episode on screen elsewhere takes
	// a press ($lib/play/handoff-open): what its item renders, and what
	// its handler goes by.
	const externalOpen = $derived(
		handoffOpen({ switching: switchBusy, launching: externalBusy, ready: playerHandoffReady })
	);
	const syncplayOpen = $derived(
		handoffOpen({ switching: switchBusy, launching: syncplayBusy, ready: playerHandoffReady })
	);
	const downloadOpen = $derived(
		handoffOpen({ switching: switchBusy, launching: false, ready: downloadReady })
	);
	// The handoff items open and close under a menu that is open (a
	// switch starting from auto-play, say): focus on one the rule closes
	// moves to the item now at its place, or the menu's button when none
	// is left ($lib/menu/menu-dom), rather than staying on a disabled
	// item or falling out of the menu. Read before the items redraw.
	const handoffShape = $derived(`${externalOpen}:${syncplayOpen}:${downloadOpen}`);
	const HANDOFF_MENUS = [
		{ id: 'np-more-menu', anchor: () => moreAnchor },
		{ id: 'pc-overflow-menu', anchor: () => pcMenuAnchor }
	];
	let handoffFocusWas: (number | null)[] = [];
	$effect.pre(() => {
		void handoffShape;
		handoffFocusWas = HANDOFF_MENUS.map((menu) => focusedIndex(document.getElementById(menu.id)));
	});
	$effect(() => {
		void handoffShape;
		HANDOFF_MENUS.forEach((menu, i) =>
			refocusMenu(document.getElementById(menu.id), handoffFocusWas[i], untrack(menu.anchor))
		);
	});

	// Overflow menu (the "..." button) housing the secondary actions:
	// Change show (when a link is offered), "Open in …" (the external
	// player), Download, Watch together, and Quality while the custom
	// controls are off. They were demoted from the np-actions
	// row to declutter — the primary controls are now ep-nav +
	// auto-play, with everything else one click deeper.
	// Its state and focus moves are $lib/play/drill-menu's; this is the
	// glue that applies them.
	let moreMenu = $state.raw<DrillMenu<'quality'>>(closedDrill());
	const moreOpen = $derived(moreMenu.open);
	const moreQualityOpen = $derived(moreMenu.list === 'quality');
	let moreAnchor = $state<HTMLButtonElement | null>(null);
	function moreDo(event: DrillEvent<'quality'>) {
		const step = drillStep(moreMenu, event);
		moreMenu = step.menu;
		applyDrillFocus(step.focus, 'np-more-menu', moreAnchor);
	}
	function toggleMore() {
		moreDo({ type: 'toggle' });
	}
	function closeMore() {
		moreDo({ type: 'close' });
	}
	// The quality picker rides the ⋯ menu while the custom controls are
	// off: the native controls have none, and the in-player menu goes
	// with the custom bar. Same model, same pick ($lib/play/more-menu-quality).
	const moreQuality = $derived(moreMenuQuality(qualityMenuModel, USE_CUSTOM_PLAYER_CONTROLS));
	/** The ⋯ menu's width as it stands, which it keeps while the levels
	 *  show, so the right-anchored menu does not jump narrower. */
	function moreMenuWidthNow(): number | null {
		return document.getElementById('np-more-menu')?.offsetWidth ?? null;
	}
	function openMoreQuality() {
		moreDo({
			type: 'openList',
			list: 'quality',
			choosable: moreQuality?.choosable === true,
			width: moreMenuWidthNow()
		});
	}
	function closeMoreQuality() {
		moreDo({ type: 'back' });
	}
	function pickMoreQuality(choice: 'auto' | number) {
		pickQuality(choice);
		moreDo({ type: 'dismiss' });
	}
	// A stream retiring takes the levels with it, and one of a single
	// level leaves nothing to choose: the menu falls back to its main
	// list.
	$effect(() => {
		moreDo({ type: 'models', choosable: () => moreQuality?.choosable === true });
	});
	// The arrow keys move between the menu's items, as a menu's should,
	// rather than reaching the player's volume and seek keys.
	// Left and Right open the levels from the Quality row and go back
	// from them, and otherwise stay in the menu rather than seek.
	function onMoreMenuKey(e: KeyboardEvent) {
		// A modified key (Alt+ArrowLeft for history back) is not the menu's.
		if (plainKey(e) === null) return;
		// Tab and Shift+Tab close it, and a typed character stays in it
		// rather than reach the player's keys ($lib/menu/menu-keys).
		if (onMenuTabOrType(e, { anchor: moreAnchor, close: () => flushSync(closeMore) })) return;
		const menu = e.currentTarget as HTMLElement;
		const step = drillArrow(moreMenu, e.key, {
			rtl: getComputedStyle(menu).direction === 'rtl',
			opener: focusedOpener(['quality']),
			choosable: moreQuality?.choosable === true,
			width: moreMenuWidthNow()
		});
		if (step === null) {
			stepMenuFocus(e);
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		moreMenu = step.menu;
		applyDrillFocus(step.focus, 'np-more-menu', moreAnchor);
	}
	/** The list the focused row opens (its `data-opens`), among `lists`. */
	function focusedOpener<L extends string>(lists: readonly L[]): L | null {
		const opens = (document.activeElement as HTMLElement | null)?.dataset.opens;
		return lists.find((l) => l === opens) ?? null;
	}
	// The in-player menu steps the same way: Left and Right open Speed
	// or Quality from its row and go back from the list, and otherwise
	// stay in the menu rather than seek.
	function onPcMenuKey(e: KeyboardEvent) {
		if (plainKey(e) === null) return;
		if (onMenuTabOrType(e, { anchor: pcMenuAnchor, close: () => flushSync(closePcMenu) })) return;
		const menu = e.currentTarget as HTMLElement;
		const opener = focusedOpener<PcList>(['speed', 'quality']);
		const step = drillArrow(pcMenu, e.key, {
			rtl: getComputedStyle(menu).direction === 'rtl',
			opener,
			choosable: opener !== null && pcListChoosable(opener),
			width: null
		});
		if (step === null) {
			stepMenuFocus(e);
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		pcMenu = step.menu;
		applyDrillFocus(step.focus, 'pc-overflow-menu', pcMenuAnchor);
	}
	$effect(() => {
		if (!moreOpen) return;
		// Click outside the menu OR its trigger closes it; Escape closes
		// it and returns focus to the trigger so keyboard users don't
		// lose their place.
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (moreAnchor?.contains(target)) return;
			const menu = document.getElementById('np-more-menu');
			if (menu?.contains(target)) return;
			closeMore();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') moreDo({ type: 'escape' });
		};
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKey);
		};
	});
	function onOpenExternal(): Promise<void> {
		if (!externalOpen) return Promise.resolve();
		return inSettings(openExternal);
	}
	function openExternal(): Promise<void> {
		// The item's rule as it reads once the settings are in.
		if (!externalOpen) return Promise.resolve();
		const title = detail?.canonical_title;
		if (!title) return Promise.resolve();
		// A step still waiting for where the episode goes yields to it.
		actions.started();
		// The show, audio and episode this launch is for, read once: a
		// switch while a slow launch is out must not re-head its failure,
		// re-aim its lookup, or re-word its success toast.
		const ep = episodeNum;
		// The episodes the video holds, as the player names them.
		const range = unitLabel;
		// The player the backend opens is its settings'; one the page could
		// not read is named as no player in particular.
		const kind = config?.external_player_kind ?? 'custom';
		const mode = playingAudio;
		const launch = { kitsuId: id, mode, episode: ep };
		// What the session's own plays name: the card's row and its guess
		// (the pick, once one was made here).
		const as = playingAs;
		// Nobody holds the launch's promise: $lib/play/handoff-launch
		// settles a throw in it. The video is stopped, and anything that
		// would start it again, so the user isn't watching two instances
		// at once; if the external player fails to start, the user plays
		// the embedded one again (Space, a click) and it comes back.
		return launchHandoff('external player', {
			// The visit it is for ($lib/play/owned-play): a failure that
			// lands after the viewer moved on (another show, or away and
			// back) is not shown to them, and asks the cache nothing.
			owner: claimPlay(
				id,
				() => visit,
				() => gone
			),
			stop: stopForHandoff,
			setBusy: (busy) => (externalBusy = busy),
			// A watch the history refused once the program started is handed
			// back, and tried again with its notice ($lib/history/handoff-watch).
			launch: () =>
				handOff(
					() =>
						playExternal(
							handoffArgs({
								title,
								episode: ep,
								kitsuId: as.kitsuId ?? '',
								guessRow: as.guessRow,
								cardRow: as.cardRow,
								guessId: as.guessId,
								shownId: as.shownId,
								config: { mode },
								detail,
								version: storedChoice(id),
								caption: storedCaption(id, mode)
							})
						),
					{ key: id, show: showNameOf(detail, title), episode: ep }
				),
			// Body text is shaped by describeExternalLaunchFailure so the
			// spawn case names the binary and the resolve-step branches
			// reuse describePlayFailure copy.
			word: async (e) =>
				describeExternalLaunchFailure(e, await otherAudioForFailure(e, launch), singleVideo),
			plain: (e) => describeExternalLaunchFailure(e, null, singleVideo),
			// Success surfaces as a bottom-right toast (4s auto-dismiss
			// owned by the toast store), naming the player from
			// the settings, as `kind` reads them. The window really opened, so the
			// toast is shown whatever page the viewer is on.
			played: () =>
				toastStore.push(
					externalLaunchSuccessToast({
						episode: ep,
						kind,
						isSingleVideo: singleVideo,
						range
					})
				),
			// The ErrorOverlay modal, so the user can't miss it — the
			// player_spawn_failed case (the configured binary isn't on
			// PATH) was easy to scroll past as an inline notice.
			failed: (message) => (externalError = { episode: ep, range, message })
		});
	}

	// Hand the currently-playing episode off to the user's locally-
	// installed Syncplay binary. Mirrors `onOpenExternal` except the
	// backend route is `/api/play/syncplay` and the success toast +
	// failure dialog use Syncplay-specific copy + the syncplay.pl
	// install link as the action affordance.
	function onSyncplay(): Promise<void> {
		if (!syncplayOpen) return Promise.resolve();
		// It hands the audio the video plays in, and nothing else of the
		// settings: known at once from the show's own choice, the audio the
		// session was switched or started in, or the address's fallback to
		// subtitles, else waited for.
		return settingsPress.run(ownAudio() || subbedOf(page.url.searchParams), handToSyncplay);
	}
	function handToSyncplay(): Promise<void> {
		if (!syncplayOpen) return Promise.resolve();
		const title = detail?.canonical_title;
		if (!title) return Promise.resolve();
		// A step still waiting for where the episode goes yields to it.
		actions.started();
		// The show, audio and episode this launch is for, read once: a
		// switch while a slow launch is out must not re-head its failure,
		// re-aim its lookup, or re-word its success toast.
		const ep = episodeNum;
		// The episodes the video holds, as the player names them.
		const range = unitLabel;
		const mode = playingAudio;
		const launch = { kitsuId: id, mode, episode: ep };
		// What the session's own plays name: the card's row and its guess
		// (the pick, once one was made here).
		const as = playingAs;
		// Same handoff as the external flow: Syncplay opens its own
		// player window, so two instances would otherwise stack audio.
		return launchHandoff('syncplay', {
			// The visit it is for ($lib/play/owned-play): a failure that
			// lands after the viewer moved on is not shown to them.
			owner: claimPlay(
				id,
				() => visit,
				() => gone
			),
			stop: stopForHandoff,
			setBusy: (busy) => (syncplayBusy = busy),
			// A watch the history refused once the program started is handed
			// back, and tried again with its notice ($lib/history/handoff-watch).
			launch: () =>
				handOff(
					() =>
						playSyncplay(
							handoffArgs({
								title,
								episode: ep,
								kitsuId: as.kitsuId ?? '',
								guessRow: as.guessRow,
								cardRow: as.cardRow,
								guessId: as.guessId,
								shownId: as.shownId,
								config: { mode },
								detail,
								version: storedChoice(id),
								caption: storedCaption(id, mode)
							})
						),
					{ key: id, show: showNameOf(detail, title), episode: ep }
				),
			word: async (e) =>
				describeSyncplayLaunchFailure(e, await otherAudioForFailure(e, launch), singleVideo),
			plain: (e) => describeSyncplayLaunchFailure(e, null, singleVideo),
			played: () =>
				toastStore.push(
					syncplayLaunchSuccessToast({ episode: ep, isSingleVideo: singleVideo, range })
				),
			// Same routing as onOpenExternal. `isSpawnFailure` drives
			// whether the modal renders the "Get Syncplay" install link —
			// only when the binary itself was the problem.
			failed: (message, error) =>
				(syncplayError = {
					episode: ep,
					range,
					message,
					isSpawnFailure: isSyncplaySpawnFailure(error)
				})
		});
	}

	// Download flow — opens the DownloadConfirm modal. The modal lets
	// the user pick a destination folder (defaulting to the backend's
	// download_dir resolver) before kicking off the downloader. Once
	// confirmed, the download lives in the global download store and
	// surfaces in the topbar dock + bottom progress strip.
	let downloadModalOpen = $state(false);
	// The args Download built at its click. The dialog is handed them with
	// the audio and quality the page reads now, so one opened before the
	// Settings land starts what they name, not what the page read at the
	// click ($lib/download/build-args `withPageChoice`). The audio the
	// viewer chose for the show is the page's whatever the Settings say.
	let builtDownloadArgs = $state<DownloadArgs | null>(null);
	const downloadArgs = $derived(
		builtDownloadArgs &&
			withPageChoice(builtDownloadArgs, audio, downloadQuality(config), storedCaption(id, audio))
	);
	// The video playing as the dialog opened, which is what "This episode"
	// downloads: its episodes, named as one when it holds several
	// ($lib/play/playing-unit), and whether it fell back to the subtitles.
	// One that did not plays in the show's audio, which the page may learn
	// from its Settings after the dialog opened.
	let downloadPlaying = $state({ range: null as string | null, subbed: false });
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
	/** The video on screen plays in the other audio than the show's, which
	 *  says that one is there. */
	const otherOnScreen = $derived(playingAudio !== audio);
	/** How the reads of Kitsu's list stand for the download dialog, which
	 *  waits on them for a bound ($lib/download/count-wait). */
	const downloadList = $derived({
		landed: rawWindowed !== null,
		failed: episodesError !== null,
		loading: episodesLoading,
		givenUp: downloadListWait.givenUp
	});
	/** The last episode the download dialog offers, by the show page's rule
	 *  ($lib/download/download-top). Kitsu's list is what the strip has
	 *  read of it, whichever page the strip is on. */
	const downloadLast = $derived(
		downloadTop({
			playable: playableTop(playableEpisodeCount, offered),
			rows: kitsuPageCache.get(1) ?? null,
			announced: detail?.episode_count ?? null,
			cap: stripCap,
			airing,
			playing: episodeNum,
			inOther: otherOnScreen,
			sourcesOn,
			listOut: listStillOut(downloadList)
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
	// What is kept of the other audio, asked for the open dialog once the
	// show's audio is known to be missing ($lib/download/none-here): the
	// show page's question for its notice. An answer about another audio or
	// show, or for a dialog closed since, is dropped.
	let downloadOtherAudio = $state<OtherAudio>(null);
	const asksDownloadOther = $derived(
		asksForOther({
			none: downloadCheck.none,
			open: downloadModalOpen,
			onScreen: otherOnScreen,
			music: isMusicSubtype(detail?.subtype ?? null),
			refused: showRefused
		})
	);
	$effect(() => {
		const q = { kitsuId: id, mode: audio };
		downloadOtherAudio = null;
		if (!asksDownloadOther) return;
		return watchOtherAudio(q, (answer) => (downloadOtherAudio = answer));
	});
	/** What Start download waits for ($lib/download/start-wait): the
	 *  listing is the check of the show's episodes the dialog waits on. */
	const downloadWait = (counted: boolean) =>
		startWait(
			{ settings: settingsPress, listingOut: () => downloadCheck.out, claim: claimVisit },
			counted
		);
	let downloadDefaultDir = $state('');

	void pageReads
		.keep(downloadDefaultDirApi({ signal: pageReads.signal }))
		.then((d) => {
			if (d) downloadDefaultDir = d;
		})
		.catch(() => {});

	function onDownload() {
		// The rule every entry that hands the episode on screen elsewhere
		// goes by ($lib/play/handoff-open): none while a switch is
		// replacing that episode, and none until `downloadReady` — the
		// same pending guard as switches/tiles, since with airing still
		// in flight the modal's cap would fall back to the announced
		// total and an All download could range into unaired episodes.
		if (!detail || !downloadOpen) return;
		downloadPlaying = {
			range: unitLabel,
			subbed: subbedOf(page.url.searchParams)
		};
		builtDownloadArgs = buildDownloadArgs({
			detail,
			episode: episodeNum,
			mode: audio,
			// The download quality, not a level picked in the player.
			quality: downloadQuality(config),
			kitsuId: id,
			version: storedChoice(id),
			caption: storedCaption(id, audio)
		});
		downloadModalOpen = true;
	}

	// Page-level keyboard shortcuts. The custom controls render the
	// <video> with `controls={false}` and it never carries focus,
	// so the browser's built-in space/arrow defaults never fire —
	// the page-level listener is the only path. Modifier presses
	// (Ctrl/Cmd/Alt) are passed through so we don't shadow browser
	// shortcuts (Ctrl+F find, Alt+ArrowLeft history-back), and
	// Space is gated on focus so it doesn't steal activation from
	// buttons. Decision logic lives in $lib/play/keyboard.ts for
	// testability.
	$effect(() => {
		if (typeof window === 'undefined') return;
		const onKey = (e: KeyboardEvent) => {
			// A modal over the player (the change-show picker, a play
			// failure, the download dialog) is the only keyboard target
			// while it is up.
			if (isModalOpen()) return;
			const t = e.target as HTMLElement | null;
			const inField =
				!!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
			const inButton =
				!!t &&
				(t.tagName === 'BUTTON' ||
					t.tagName === 'A' ||
					t.tagName === 'SELECT' ||
					t.getAttribute('role') === 'button');
			const action = decidePlayerKeyAction({
				key: e.key,
				inField,
				inButton,
				modifier: e.ctrlKey || e.metaKey || e.altKey,
				repeat: e.repeat,
				overDialog: playLink.open
			});
			if (!action) return;
			// All player shortcuts swallow the default browser action:
			//   Space → page scroll; arrows → page scroll; n/p/f/m → none.
			e.preventDefault();
			switch (action.kind) {
				case 'togglePlay':
					togglePlay();
					break;
				case 'seek':
					if (videoEl && duration > 0 && !resumeHolding) {
						seekToFraction((videoEl.currentTime + action.deltaSeconds) / duration);
					}
					break;
				case 'volume':
					if (videoEl) {
						// Read from the element rather than the reactive
						// `videoVolume` mirror so rapid repeats compose
						// against the live value, not whatever snapshot
						// Svelte has propagated yet.
						setVolume(videoEl.volume + action.delta);
						volumeReveal.trigger();
						// In fullscreen the controls bar is governed by
						// the idle timer; keep it visible while the user
						// is actively adjusting volume.
						if (isFullscreen) resetIdleTimer();
					}
					break;
				// A single video draws no steps, and its keys take none: the
				// step rule holds them for it ($lib/play/step-enabled).
				case 'next':
					onNext();
					break;
				case 'prev':
					onPrev();
					break;
				case 'fullscreen':
					toggleFullscreen();
					break;
				case 'mute':
					toggleMute();
					// Same feedback as an arrow nudge: the pill opens so
					// the slider is seen dropping to (or returning from)
					// zero, and in fullscreen the bar stays up long
					// enough to show the icon flip.
					volumeReveal.trigger();
					if (isFullscreen) resetIdleTimer();
					break;
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
</script>

<svelte:head>
	<title>
		{detail
			? singleVideo
				? `${currentEpisodeMeta?.canonical_title ? `${currentEpisodeMeta.canonical_title} · ` : ''}${detail.canonical_title} · ani-gui`
				: `${m.play_head_title_episode_prefix({ episode: playingShort })}${currentEpisodeTitle ? ` · ${currentEpisodeTitle}` : ''} · ${detail.canonical_title} · ani-gui`
			: m.play_head_title_loading()}
	</title>
</svelte:head>

<main class="page" class:theater={theaterMode} style:--accent={accent}>
	<!-- Player extends to the page's full content width (Patreon-style):
	     a black frame whose height is viewport-capped, with the <video>
	     letterboxed inside via object-fit: contain. The watch-column
	     below caps everything else (now-playing, episodes, similar) at
	     a readable width. -->
	<section
		class="player-frame"
		class:player-busy={switchBusy}
		class:player-resuming={resumeHolding && !videoFullscreen}
		class:player-starting={startVeil === 'start'}
		data-start-veil={startVeil}
		aria-busy={switchBusy || ((resumeHolding || streamLoading) && !playerError)}
		class:fs-controls-hidden={fullscreenControlsHidden}
		style:--player-letterbox-x="{letterboxX}px"
		style:--player-letterbox-y="{letterboxY}px"
		aria-label={m.play_frame_aria_label()}
		onmousemove={() => {
			if (isFullscreen) resetIdleTimer();
		}}
	>
		{#if !sessionId}
			<p class="player-empty">{m.play_error_no_session()}</p>
		{:else if playerError}
			<!-- Player-error overlay. Renders in place of the video slot
			     so the user's eye lands directly on it. The Reload button
			     calls recoverFromStaleStream — same eviction + re-resolve
			     the auto-retry would have used, just without the one-shot
			     guard. Technical detail stays visible (dimmed) so power
			     users / bug reports still have it. -->
			<div class="player-empty player-error">
				<p class="player-error-headline">{m.play_error_stream_headline()}</p>
				{#if reloadEnd}
					<!-- An episode no play can reach: a Reload would only be
					     refused, so the overlay says why and sends the viewer
					     to the show's page, where the audio switch is. -->
					<p class="player-error-body">
						{deadEndMessage(reloadEnd, playingAudio, deadEndOtherAudio, singleVideo)}
					</p>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- resolve() plus the guessed card's query -->
					<a
						class="player-error-action"
						href={showHref}
						onclick={(e) => {
							// Replace, like the now-playing link: the show's page
							// is "up" from the player.
							e.preventDefault();
							void goto(showHref, { replaceState: true });
						}}
					>
						<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
							<path
								d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20z"
								fill="currentColor"
							/>
						</svg>
						<span>{m.play_error_stream_back_to_show()}</span>
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{:else}
					<!-- Held while the airing lookup is out: the switch the
					     Reload hands to would decline it ($lib/play/reload-offer). -->
					<p class="player-error-body">{m.play_error_stream_body()}</p>
					<button
						type="button"
						class="player-error-action player-error-reload"
						disabled={airingIsPending}
						onclick={onReloadStream}
					>
						<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
							<path
								d="M17.65 6.35A7.95 7.95 0 0012 4a8 8 0 108 8h-2a6 6 0 11-6-6 5.94 5.94 0 014.22 1.78L13 11h7V4z"
								fill="currentColor"
							/>
						</svg>
						<span>{m.play_error_stream_reload()}</span>
					</button>
				{/if}
				<p class="player-error-detail">{playerError}</p>
			</div>
		{:else}
			<!-- Slot for the page's video, made in $lib/play/player-video
			     and appended here whenever the slot is rendered.
			     Width/height fill the frame so the element's
			     100%/100% sizing letterboxes within. -->
			<div class="player-video-slot" bind:this={frameTargetEl}></div>

			<!-- The start veil sits here: inside the frame, above the
			     picture and below the controls and the Skip button, which
			     come later in the frame (the veil takes no z-index, so
			     order decides). Anything laid over or beside the
			     player for a shared session (Watch Together's room panel
			     and room messages) belongs outside the frame or above it;
			     the veil must never cover them. -->
			<StartVeil
				look={startLook}
				mode={startVeil}
				still={imageProxyUrl(veilEpisodeMeta?.thumbnail?.original ?? null)}
				poster={npPoster}
				episode={veilEpisode}
				last={veilLast}
				episodeTitle={veilEpisodeMeta?.canonical_title ?? null}
				showTitle={detail?.canonical_title ?? null}
				resumeAt={switchBusy ? null : veilResumeAt(startResumeAt())}
				fullscreen={isFullscreen}
			/>

			<!-- Skip OP / Skip Outro overlay — driven by aniskip's
			     crowd-sourced timestamps. Renders only when the
			     current playhead is inside an OP/ED interval; click
			     seeks just past `end_time`. Positioned bottom-right
			     above native + custom controls so it never overlaps
			     the timeline. -->
			{#if upNextShown && upNextCard}
				<!-- Takes the Skip Ending pill's place and corner. -->
				<UpNextCard
					card={upNextCard}
					announce={!upNextAnnounced}
					onannounce={() => (upNextAnnounced = true)}
					ondismiss={() => (upNextDismissed = true)}
				/>
			{:else if !resumeHolding && startVeil !== 'start' && startPhase !== 'starting' && activeSkip && shouldShowSkipButton(activeSkip, currentTime)}
				<button
					type="button"
					class="player-skip-btn"
					onclick={onSkipClick}
					transition:settle={{ duration: 200 }}
				>
					<span class="player-skip-icon" aria-hidden="true">⏭</span>
					{skipLabel(activeSkip.skip_type)}
				</button>
			{/if}

			<!-- Custom controls overlay — toggled by the
				     use_custom_player_controls setting (on by
				     default). When on, replaces Chromium's native
				     timeline so the progress bar can take the
				     per-show accent color. -->
			{#if USE_CUSTOM_PLAYER_CONTROLS}
				<div
					class="player-controls"
					inert={resumeHolding}
					class:scrubber-hover={scrubberHover}
					class:volume-revealed={volumeRevealed}
					onfocusin={() => (controlsFocusWithin = true)}
					onfocusout={() => (controlsFocusWithin = false)}
				>
					<!-- Top row: control icons + time readouts. Play +
					     volume + time left, fullscreen pinned right.
					     Mirrors YouTube / Chromium native layout. -->
					<div class="pc-buttons-row">
						<button
							type="button"
							class="pc-btn"
							onclick={togglePlay}
							aria-label={isPaused
								? m.play_controls_play_aria_label()
								: m.play_controls_pause_aria_label()}
						>
							{#if isPaused}
								<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
									<path d="M8 5v14l11-7z" fill="currentColor" />
								</svg>
							{:else}
								<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
									<rect x="6" y="5" width="4" height="14" fill="currentColor" />
									<rect x="14" y="5" width="4" height="14" fill="currentColor" />
								</svg>
							{/if}
						</button>

						<span class="pc-time" aria-label={m.play_controls_current_time_aria_label()}>
							{formatTime(currentTime)} <span class="pc-time-sep">/</span>
							{formatTime(duration)}
						</span>

						{#if playedFromText}
							<!-- A debug build's own label, in English (no translation). -->
							<span class="pc-source" data-testid="player-source">{playedFromText}</span>
						{/if}

						<span class="pc-spacer"></span>

						<div
							class="pc-volume"
							class:is-revealed={volumeRevealed}
							role="group"
							aria-label={m.play_controls_volume_aria_label()}
						>
							<!-- Native-style: slider on the left of the icon,
							     both wrapped in a rounded pill that only
							     appears on hover/focus. The slider is hidden
							     (width 0 + opacity 0) by default; on hover
							     the pill grows and the slider with its dot
							     fades in. -->
							<div class="pc-volume-slider">
								<div class="pc-volume-track">
									<span
										class="pc-volume-fill"
										style:inline-size="{(isMuted ? 0 : videoVolume) * 100}%"
									></span>
									<span
										class="pc-volume-thumb"
										style:inset-inline-start="{(isMuted ? 0 : videoVolume) * 100}%"
									></span>
								</div>
								<input
									type="range"
									min="0"
									max="1"
									step="0.01"
									value={isMuted ? 0 : videoVolume}
									oninput={(e) =>
										setVolume(parseFloat((e.currentTarget as HTMLInputElement).value))}
									onpointerup={onVolumePointerRelease}
									onpointercancel={onVolumePointerRelease}
									aria-label={m.play_controls_volume_input_aria_label()}
								/>
							</div>
							<button
								type="button"
								class="pc-btn"
								onclick={toggleMute}
								aria-label={isMuted
									? m.play_controls_unmute_aria_label()
									: m.play_controls_mute_aria_label()}
							>
								{#if isMuted || videoVolume === 0}
									<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
										<path
											d="M16.5 12L19 9.5l1.5 1.5L18 13.5l2.5 2.5-1.5 1.5L16.5 15l-2.5 2.5L12.5 16l2.5-2.5-2.5-2.5L14 9.5zM3 9v6h4l5 5V4L7 9z"
											fill="currentColor"
										/>
									</svg>
								{:else}
									<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
										<path
											d="M3 9v6h4l5 5V4L7 9zm13.5 3a4.5 4.5 0 00-2.5-4v8a4.5 4.5 0 002.5-4z"
											fill="currentColor"
										/>
									</svg>
								{/if}
							</button>
						</div>

						<!-- Captions selector. Only renders when the page's
						     video has at least one subtitles / captions track
						     attached. Click toggles a popover listing each
						     available track plus an explicit "Off"; the
						     accent rule under the icon mirrors the YouTube
						     convention for "captions are on". -->
						{#if showCcButton}
							<div class="pc-cc-wrap">
								<button
									type="button"
									class="pc-btn pc-cc"
									class:pc-cc-active={captionsOn}
									bind:this={ccMenuAnchor}
									onclick={toggleCcMenu}
									aria-haspopup="menu"
									aria-expanded={ccMenuOpen}
									aria-controls="pc-cc-menu"
									aria-label={m.play_controls_cc_aria_label()}
									title={captionsOn
										? m.play_controls_cc_on_title()
										: m.play_controls_cc_off_title()}
								>
									<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
										<rect
											x="3"
											y="6"
											width="18"
											height="12"
											rx="2.5"
											fill="none"
											stroke="currentColor"
											stroke-width="1.75"
										/>
										<path
											d="M9.5 11.25c-.4-.65-1.1-1-1.85-.85-.95.2-1.5 1.1-1.5 2.1s.55 1.9 1.5 2.1c.75.15 1.45-.2 1.85-.85"
											fill="none"
											stroke="currentColor"
											stroke-width="1.75"
											stroke-linecap="round"
										/>
										<path
											d="M16.5 11.25c-.4-.65-1.1-1-1.85-.85-.95.2-1.5 1.1-1.5 2.1s.55 1.9 1.5 2.1c.75.15 1.45-.2 1.85-.85"
											fill="none"
											stroke="currentColor"
											stroke-width="1.75"
											stroke-linecap="round"
										/>
									</svg>
									<span class="pc-cc-rule" aria-hidden="true"></span>
								</button>
								{#if ccMenuOpen}
									<div
										id="pc-cc-menu"
										class="pc-cc-menu"
										role="menu"
										aria-labelledby="pc-cc-menu-heading"
										tabindex="-1"
										use:fitCcMenu
										onkeydown={onCcMenuKey}
									>
										<p id="pc-cc-menu-heading" class="pc-cc-menu-heading">
											{m.play_controls_cc_menu_heading()}
										</p>
										<button
											type="button"
											class="pc-menu-item pc-cc-item"
											class:pc-menu-active={!captionsOn}
											role="menuitemradio"
											aria-checked={!captionsOn}
											onclick={() => pickCcTrack('off')}
										>
											<span class="pc-menu-check" aria-hidden="true">
												{#if !captionsOn}✓{/if}
											</span>
											<span>{m.play_controls_cc_off()}</span>
										</button>
										{#snippet ccItem(t: (typeof ccMenu.rest)[number])}
											<button
												type="button"
												class="pc-menu-item pc-cc-item"
												class:pc-menu-active={t.showing}
												role="menuitemradio"
												aria-checked={t.showing}
												title={t.name}
												onclick={() => pickCcTrack(t.index)}
											>
												<span class="pc-menu-check" aria-hidden="true">
													{#if t.showing}✓{/if}
												</span>
												<span class="pc-cc-name">{t.name}</span>
												{#if t.sdh}
													<abbr class="pc-cc-sdh" title={m.play_controls_cc_sdh_title()}>
														{m.play_controls_cc_sdh()}
													</abbr>
												{/if}
											</button>
										{/snippet}
										{#each ccMenu.yours as t (t.index)}
											{@render ccItem(t)}
										{/each}
										{#if ccMenu.yours.length > 0 && ccMenu.rest.length > 0}
											<div class="pc-cc-divider" role="separator"></div>
										{/if}
										{#each ccMenu.rest as t (t.index)}
											{@render ccItem(t)}
										{/each}
									</div>
								{/if}
							</div>
						{/if}

						<button
							type="button"
							class="pc-btn"
							onclick={toggleFullscreen}
							aria-label={m.play_controls_fullscreen_aria_label()}
						>
							<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
								<path
									d="M7 14H5v5h5v-2H7zm-2-4h2V7h3V5H5zm12 7h-3v2h5v-5h-2zm-3-12v2h3v3h2V5z"
									fill="currentColor"
								/>
							</svg>
						</button>

						<!-- Hamburger / kebab menu — Download, Playback
						     speed, Quality, Picture in picture, Watch
						     together. Mirrors Chromium's native overflow
						     menu. -->
						<div class="pc-menu-wrap">
							<button
								type="button"
								class="pc-btn"
								bind:this={pcMenuAnchor}
								onclick={togglePcMenu}
								aria-haspopup="menu"
								aria-expanded={pcMenuOpen}
								aria-label={m.play_controls_menu_aria_label()}
							>
								<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
									<circle cx="12" cy="5.5" r="1.7" fill="currentColor" />
									<circle cx="12" cy="12" r="1.7" fill="currentColor" />
									<circle cx="12" cy="18.5" r="1.7" fill="currentColor" />
								</svg>
							</button>
							{#if pcMenuOpen}
								<div
									id="pc-overflow-menu"
									class="pc-menu"
									role="menu"
									aria-label={m.play_controls_menu_aria_label()}
									tabindex="-1"
									onkeydown={onPcMenuKey}
								>
									{#if pcSpeedExpanded}
										<button
											type="button"
											class="pc-menu-item pc-menu-back"
											role="menuitem"
											onclick={closePcList}
										>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<path
													d="M15 6l-6 6 6 6"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
													stroke-linejoin="round"
												/>
											</svg>
											<span>{m.play_controls_menu_speed_label()}</span>
										</button>
										{#each PLAYBACK_SPEEDS as rate (rate)}
											<button
												type="button"
												class="pc-menu-item pc-menu-speed-row"
												class:pc-menu-active={playbackRate === rate}
												role="menuitemradio"
												aria-checked={playbackRate === rate}
												onclick={() => setPlaybackRate(rate)}
											>
												<span class="pc-menu-check" aria-hidden="true">
													{#if playbackRate === rate}✓{/if}
												</span>
												<span
													>{rate === 1
														? m.play_controls_speed_normal()
														: m.play_controls_speed_custom({ rate: speedRate(rate) })}</span
												>
											</button>
										{/each}
									{:else if pcQualityExpanded && qualityMenuModel}
										<button
											type="button"
											class="pc-menu-item pc-menu-back"
											role="menuitem"
											onclick={closePcList}
										>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<path
													d="M15 6l-6 6 6 6"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
													stroke-linejoin="round"
												/>
											</svg>
											<span>{m.play_controls_menu_quality_label()}</span>
										</button>
										{#each qualityMenuModel.items as item (item.key)}
											<button
												type="button"
												class="pc-menu-item pc-menu-speed-row pc-menu-quality-row"
												class:pc-menu-active={item.checked}
												role="menuitemradio"
												aria-checked={item.checked}
												onclick={() => pickQuality(item.key)}
											>
												<span class="pc-menu-check" aria-hidden="true">
													{#if item.checked}✓{/if}
												</span>
												<span>{item.label}</span>
											</button>
										{/each}
									{:else}
										<button
											type="button"
											class="pc-menu-item"
											role="menuitem"
											disabled={!downloadOpen}
											onclick={() => {
												closePcMenu();
												onDownload();
											}}
										>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<path
													d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
													stroke-linejoin="round"
												/>
											</svg>
											<span>{m.play_controls_menu_download()}</span>
										</button>
										<button
											type="button"
											class="pc-menu-item pc-menu-row-arrow"
											role="menuitem"
											aria-haspopup="menu"
											data-opens="speed"
											onclick={() => openPcList('speed')}
										>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<circle
													cx="12"
													cy="12"
													r="9"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
												/>
												<path
													d="M11 8v4.5l3 1.8"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
												/>
											</svg>
											<span>{m.play_controls_menu_speed_label()}</span>
											<span class="pc-menu-current">
												{playbackRate === 1
													? m.play_controls_speed_normal()
													: m.play_controls_speed_custom({ rate: speedRate(playbackRate) })}
											</span>
											<svg
												class="pc-menu-arrow"
												viewBox="0 0 24 24"
												width="18"
												height="18"
												aria-hidden="true"
											>
												<path
													d="M9 6l6 6-6 6"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
													stroke-linejoin="round"
												/>
											</svg>
										</button>
										{#if qualityMenuModel}
											<button
												type="button"
												class="pc-menu-item pc-menu-row-arrow"
												role="menuitem"
												aria-haspopup="menu"
												data-opens="quality"
												onclick={() => openPcList('quality')}
											>
												<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
													<path
														d="M4 7h9m4 0h3M4 17h3m4 0h9"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														stroke-linecap="round"
													/>
													<circle
														cx="15"
														cy="7"
														r="2"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
													/>
													<circle
														cx="9"
														cy="17"
														r="2"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
													/>
												</svg>
												<span>{m.play_controls_menu_quality_label()}</span>
												<span class="pc-menu-current pc-menu-quality-current">
													{qualityMenuModel.current}
												</span>
												<svg
													class="pc-menu-arrow"
													viewBox="0 0 24 24"
													width="18"
													height="18"
													aria-hidden="true"
												>
													<path
														d="M9 6l6 6-6 6"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														stroke-linecap="round"
														stroke-linejoin="round"
													/>
												</svg>
											</button>
										{/if}
										<button type="button" class="pc-menu-item" role="menuitem" onclick={onPip}>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<rect
													x="3"
													y="5"
													width="18"
													height="14"
													rx="2"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
												/>
												<rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" />
											</svg>
											<span>{m.play_controls_menu_pip()}</span>
										</button>
										<!-- Syncplay (watch-party) entry. Launches the user's
										     locally-installed Syncplay binary on the resolved
										     stream URL; Syncplay opens its own room dialog +
										     wrapped mpv. Two-person icon. -->
										<button
											type="button"
											class="pc-menu-item"
											role="menuitem"
											disabled={!syncplayOpen}
											onclick={() => {
												closePcMenu();
												void onSyncplay();
											}}
										>
											<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
												<circle
													cx="9"
													cy="8"
													r="3"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
												/>
												<path
													d="M3 19c0-3 3-5 6-5s6 2 6 5"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
												/>
												<circle
													cx="17"
													cy="9"
													r="2.4"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
												/>
												<path
													d="M15 19c0-2 2-3.5 4-3.5s2 1 2 3"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
												/>
											</svg>
											<span>
												{syncplayBusy
													? m.play_hamburger_syncplay_busy_label()
													: m.play_hamburger_syncplay_label()}
											</span>
										</button>
									{/if}
								</div>
							{/if}
						</div>
					</div>

					<!-- Bottom row: full-width seek bar. Same anchored-to-
					     bottom behaviour as the native player. -->
					<div class="pc-timeline-row">
						<div
							class="pc-scrubber"
							role="slider"
							tabindex="0"
							aria-label={m.play_controls_scrubber_aria_label()}
							aria-valuemin="0"
							aria-valuemax={Math.max(1, Math.floor(duration))}
							aria-valuenow={Math.floor(currentTime)}
							onpointerdown={onScrubberPointerDown}
							onpointermove={onScrubberPointerMove}
							onpointerup={onScrubberPointerUp}
							onpointercancel={onScrubberPointerUp}
							onmouseenter={() => (scrubberHover = true)}
							onmouseleave={() => (scrubberHover = false)}
						>
							<div class="pc-scrubber-track">
								<div
									class="pc-scrubber-buffered"
									style:inline-size="{duration ? (bufferedEnd / duration) * 100 : 0}%"
								></div>
								<div class="pc-scrubber-fill" style:inline-size="{scrubberFraction * 100}%"></div>
								<div
									class="pc-scrubber-thumb"
									style:inset-inline-start="{scrubberFraction * 100}%"
								></div>
							</div>
						</div>
					</div>
				</div>
			{/if}
		{/if}
		<!-- A feature tip while the stream loads ($lib/onboarding): after
		     the controls, so Tab reaches it there. It never takes focus. -->
		<LoadTipHost
			veil={tipVeil}
			blocked={isFullscreen || playerError !== null}
			playerMenuOpen={ccMenuOpen || pcMenuOpen}
			{accent}
			source="{id}#{episodeNum}"
			announce={(text) => (loadTipSaid = text)}
		/>
	</section>
	<StartAnnounce mode={startVeil} />
	<!-- The load tip's announcement, outside the frame, which is busy for
	     the very start the tip appears in. -->
	<p class="load-tip-said" role="status">{loadTipSaid}</p>
	<!-- The audio note's words, said from a region there before the note
	     is: a note created with its words in it is not reliably read. -->
	<p class="dub-slip-said" role="status">{dubSlipUp ? dubSlipSaid(dubSlip, singleVideo) : ''}</p>

	<div class="watch-column">
		{#if playLink.slip !== 'none'}
			<GuessSlip
				view={playLink.slip}
				title={playLink.offer?.entry.title ?? null}
				linkedTitle={playLink.linked?.title ?? null}
				switchedTitle={playLink.switchedTitle}
				busy={playLink.busy}
				switching={switchBusy}
				onchange={openLinkPicker}
				onright={() => void playLink.answerYes()}
				onswitch={() => void switchToPick()}
				onhide={() => playLink.hide()}
			/>
		{/if}
		<!-- The note about the episode's audio, in the same place, after
		     the guess slip is answered or hidden; never both. -->
		{#if dubSlipUp && dubSlip !== 'hidden'}
			<DubSlip
				slip={dubSlip}
				waiting={switchBusy}
				single={singleVideo}
				onlook={() => void onLookForDub()}
				onhide={() => (dubSlip = dubSlipDismissed(dubSlip))}
			/>
		{/if}
		<!-- Now-playing row: compact breadcrumb under the player so the
		     page hierarchy reads "video → context → more episodes →
		     similar". Show title links back to the detail page; episode
		     prev/next + external player live on the right. In a narrow
		     column the auto-play switch, then prev/next, show their icon
		     alone (.ep-btn-label hides), so the title keeps its room. -->
		<header class="now-playing">
			<!-- eslint-disable svelte/no-navigation-without-resolve -- resolve() plus the guessed card's query -->
			<a
				class="np-link"
				href={showHref}
				onclick={(e) => {
					// Replace, not push — treats poster → details as an "up"
					// navigation rather than burying the player in history.
					e.preventDefault();
					void goto(showHref, { replaceState: true });
				}}
			>
				{#if npPoster}
					<!-- Poster covers the full height of the title + meta
					     stack, anchoring the now-playing block as a card
					     instead of a stretched horizontal line. -->
					<span class="np-poster" aria-hidden="true">
						<img
							src={npPoster}
							alt=""
							loading="lazy"
							decoding="async"
							use:recordImageFailure={npPosterArt}
						/>
					</span>
				{/if}
				<span class="np-stack">
					<!-- A cut title or episode title carries its whole text as
					     a tooltip, while it is cut ($lib/cut-tooltip). -->
					<span
						class="np-show"
						use:tooltipWhenCut={detail?.canonical_title ?? m.play_now_playing_show_loading()}
						>{detail?.canonical_title ?? m.play_now_playing_show_loading()}</span
					>
					<span class="np-meta">
						{#snippet episodeTitle(text: string)}
							<span class="np-ep-title" use:tooltipWhenCut={text}>{text}</span>
						{/snippet}
						{#if singleVideo}
							<!-- Single-video shows (movies, finished one-ep
							     OVAs/specials) skip the "Episode N" label —
							     "Now watching" reads cleanly when there's no
							     episode number to surface. The em-dash + ep
							     title still appear when Kitsu has them. -->
							{#if currentEpisodeMeta?.canonical_title}
								{@render episodeTitle(currentEpisodeMeta.canonical_title)}
							{:else}
								<span class="np-ep">{m.play_now_playing_single_label()}</span>
							{/if}
						{:else}
							<span class="np-ep"
								>{unitLabel
									? m.play_now_playing_episodes_label({ range: unitLabel })
									: m.play_now_playing_episode_label({ episode: String(episodeNum) })}</span
							>
							<!-- The episode's own title, none for a video named for
							     several. -->
							{#if currentEpisodeTitle}
								<span class="np-em-dash" aria-hidden="true">—</span>
								{@render episodeTitle(currentEpisodeTitle)}
							{/if}
						{/if}
						<!-- Struts, as tall as the dash and the episode's title and
						     drawing nothing: the line is as tall before the
						     episode's title arrives as after, in any font, so the
						     episode list under the row stays where it stood. -->
						<span class="np-strut np-strut-dash" aria-hidden="true">&#8203;</span>
						<span class="np-strut np-strut-title" aria-hidden="true">&#8203;</span>
					</span>
				</span>
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->

			<div class="np-actions">
				{#if !singleVideo}
					<!-- Prev / current / next episode jump controls. For
				     single-video shows (movies, finished one-ep
				     OVAs/specials) there are no neighbouring episodes,
				     so the whole nav cluster collapses out — the
				     player and its controls remain. -->
					<div class="ep-nav" role="group" aria-label={m.play_episode_nav_aria_label()}>
						<button
							type="button"
							class="ep-btn"
							class:ep-btn-pending={stepsOut}
							onclick={onPrev}
							disabled={!enabledSteps.previous}
							aria-label={m.play_episode_nav_previous_aria_label()}
							title={stepsUnanswered
								? m.detail_ep_recheck_failed()
								: m.play_episode_nav_previous_aria_label()}
							aria-busy={stepWait.is('previous') ? 'true' : undefined}
						>
							<svg
								class="ep-btn-icon"
								viewBox="0 0 24 24"
								width="18"
								height="18"
								aria-hidden="true"
							>
								<path
									d="M15 5l-7 7 7 7"
									fill="none"
									stroke="currentColor"
									stroke-width="2.25"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
							</svg>
							<!-- No number known: the arrow alone, never a bare "Ep". -->
							{#if prevEpisodeNum !== null}
								<span class="ep-btn-label"
									>{m.play_episode_nav_prev_label({ episode: String(prevEpisodeNum) })}</span
								>
							{/if}
						</button>
						<button type="button" class="ep-btn ep-current-btn" disabled aria-current="true">
							<span>{m.play_episode_nav_current_label({ episode: playingShort })}</span>
							<span class="bars" aria-hidden="true">
								<span></span><span></span><span></span>
							</span>
						</button>
						<button
							type="button"
							class="ep-btn"
							class:ep-btn-pending={stepsOut}
							onclick={onNext}
							disabled={!enabledSteps.next}
							aria-label={m.play_episode_nav_next_aria_label()}
							title={stepsUnanswered
								? m.detail_ep_recheck_failed()
								: m.play_episode_nav_next_aria_label()}
							aria-busy={stepWait.is('next') ? 'true' : undefined}
						>
							{#if nextEpisodeNum !== null}
								<span class="ep-btn-label"
									>{m.play_episode_nav_next_label({ episode: String(nextEpisodeNum) })}</span
								>
							{/if}
							<svg
								class="ep-btn-icon"
								viewBox="0 0 24 24"
								width="18"
								height="18"
								aria-hidden="true"
							>
								<path
									d="M9 5l7 7-7 7"
									fill="none"
									stroke="currentColor"
									stroke-width="2.25"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
							</svg>
						</button>
					</div>
				{/if}

				{#if !singleVideo}
					<!-- Auto-play decides the step at an episode's end, and a
					     single video takes none: the switch is left out, the
					     stored setting kept for the next series. -->
					<button
						type="button"
						class="ep-btn ep-toggle"
						class:ep-btn-pending={autoPlayWaiting}
						onclick={toggleAutoPlayNext}
						aria-pressed={autoPlayNext}
						aria-busy={autoPlayWaiting ? 'true' : undefined}
						aria-label={m.play_auto_play_aria_label()}
						title={autoPlayNext ? m.play_auto_play_on_title() : m.play_auto_play_off_title()}
					>
						<!-- The "Auto-play" label disambiguates from a skip/next
						     control. Filled play+forward-bar when on (accent
						     background); outlined and faded when off. -->
						<svg class="ep-btn-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
							{#if autoPlayNext}
								<path d="M5 4l9 8-9 8V4z" fill="currentColor" />
								<rect x="16" y="4" width="2.5" height="16" rx="1" fill="currentColor" />
							{:else}
								<path
									d="M5 4l9 8-9 8V4zm12 0v16"
									fill="none"
									stroke="currentColor"
									stroke-width="2.25"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
							{/if}
						</svg>
						<span class="ep-btn-label">{m.play_auto_play_label()}</span>
					</button>
				{/if}

				<div class="more-wrap">
					<button
						type="button"
						class="ep-btn ep-icon-btn"
						bind:this={moreAnchor}
						onclick={toggleMore}
						aria-haspopup="menu"
						aria-expanded={moreOpen}
						aria-controls="np-more-menu"
						aria-label={m.play_more_aria_label()}
						title={m.play_more_title()}
					>
						<svg class="ep-btn-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
							<circle cx="5" cy="12" r="1.7" fill="currentColor" />
							<circle cx="12" cy="12" r="1.7" fill="currentColor" />
							<circle cx="19" cy="12" r="1.7" fill="currentColor" />
						</svg>
					</button>

					{#if moreOpen}
						<div
							id="np-more-menu"
							class="more-menu"
							role="menu"
							aria-label={m.play_more_aria_label()}
							tabindex="-1"
							onkeydown={onMoreMenuKey}
							style:min-inline-size={moreMenu.width === null ? undefined : `${moreMenu.width}px`}
							transition:settle={{ duration: 120 }}
						>
							{#if moreQualityOpen && moreQuality}
								<!-- The levels replace the menu's contents, as in the in-player
     menu: a back row naming the list, then the levels. -->
								<div class="more-pane" in:fade={{ duration: 120 }}>
									<button
										type="button"
										class="more-item more-back"
										role="menuitem"
										onclick={closeMoreQuality}
									>
										<svg
											class="more-icon more-flip"
											viewBox="0 0 24 24"
											width="18"
											height="18"
											aria-hidden="true"
										>
											<path
												d="M15 6l-6 6 6 6"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
												stroke-linecap="round"
												stroke-linejoin="round"
											/>
										</svg>
										<span>{m.play_controls_menu_quality_label()}</span>
									</button>
									<div
										class="more-pane"
										role="group"
										aria-label={m.play_controls_menu_quality_label()}
									>
										{#each moreQuality.menu.items as item (item.key)}
											<button
												type="button"
												class="more-item more-radio"
												class:more-radio-on={item.checked}
												role="menuitemradio"
												aria-checked={item.checked}
												onclick={() => pickMoreQuality(item.key)}
											>
												<span class="more-check" aria-hidden="true"
													>{#if item.checked}✓{/if}</span
												>
												<span>{item.label}</span>
											</button>
										{/each}
									</div>
								</div>
							{:else}
								<div class="more-pane" in:fade={{ duration: 120 }}>
									{#if playLink.offer}
										<button
											type="button"
											class="more-item"
											role="menuitem"
											onclick={() => {
												closeMore();
												openLinkPicker();
											}}
										>
											<GuessMark class="more-icon" />
											<span>{m.play_link_menu_item()}</span>
										</button>
									{/if}
									<button
										type="button"
										class="more-item"
										role="menuitem"
										onclick={() => {
											closeMore();
											void onOpenExternal();
										}}
										disabled={!externalOpen}
									>
										<svg
											class="more-icon"
											viewBox="0 0 24 24"
											width="18"
											height="18"
											aria-hidden="true"
										>
											<path
												d="M14 5h5v5M19 5L10 14M5 9v10h10"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
												stroke-linecap="round"
												stroke-linejoin="round"
											/>
										</svg>
										<span
											>{externalBusy
												? m.play_external_launching()
												: externalOpenLabel(config?.external_player_kind ?? 'custom')}</span
										>
									</button>

									<button
										type="button"
										class="more-item"
										role="menuitem"
										onclick={() => {
											closeMore();
											onDownload();
										}}
										disabled={!downloadOpen}
									>
										<svg
											class="more-icon"
											viewBox="0 0 24 24"
											width="18"
											height="18"
											aria-hidden="true"
										>
											<path
												d="M12 4v12m0 0l-4-4m4 4l4-4M5 20h14"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
												stroke-linecap="round"
												stroke-linejoin="round"
											/>
										</svg>
										<span>{m.play_controls_menu_download()}</span>
									</button>

									<!-- "Watch together" lives here in addition to the
							     in-player hamburger (pc-menu) because the
							     hamburger is gated on use_custom_player_controls.
							     When the user opts into Chromium's native
							     controls the hamburger disappears, and the
							     more-menu becomes the only reachable surface
							     for Syncplay launches. -->
									<button
										type="button"
										class="more-item"
										role="menuitem"
										disabled={!syncplayOpen}
										onclick={() => {
											closeMore();
											void onSyncplay();
										}}
									>
										<svg
											class="more-icon"
											viewBox="0 0 24 24"
											width="18"
											height="18"
											aria-hidden="true"
										>
											<circle
												cx="9"
												cy="8"
												r="3"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
											/>
											<path
												d="M3 19c0-3 3-5 6-5s6 2 6 5"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
												stroke-linecap="round"
											/>
											<circle
												cx="17"
												cy="9"
												r="2.4"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
											/>
											<path
												d="M15 19c0-2 2-3.5 4-3.5s2 1 2 3"
												fill="none"
												stroke="currentColor"
												stroke-width="2.25"
												stroke-linecap="round"
											/>
										</svg>
										<span>
											{syncplayBusy
												? m.play_hamburger_syncplay_busy_label()
												: m.play_hamburger_syncplay_label()}
										</span>
									</button>
									<!-- Quality, while the custom controls are off: the native
     controls have no quality menu and the in-player one goes with
     the custom bar. Last, so the actions above keep their places.
     A stream of one level names it with nothing to open. -->
									{#if moreQuality}
										<button
											type="button"
											class="more-item more-row-value"
											class:more-row-still={!moreQuality.choosable}
											role="menuitem"
											aria-haspopup={moreQuality.choosable ? 'menu' : undefined}
											aria-disabled={moreQuality.choosable ? undefined : 'true'}
											data-opens="quality"
											onclick={openMoreQuality}
										>
											<svg
												class="more-icon"
												viewBox="0 0 24 24"
												width="18"
												height="18"
												aria-hidden="true"
											>
												<path
													d="M4 7h9m4 0h3M4 17h3m4 0h9"
													fill="none"
													stroke="currentColor"
													stroke-width="2.25"
													stroke-linecap="round"
												/>
												<circle
													cx="15"
													cy="7"
													r="2"
													fill="none"
													stroke="currentColor"
													stroke-width="2.25"
												/>
												<circle
													cx="9"
													cy="17"
													r="2"
													fill="none"
													stroke="currentColor"
													stroke-width="2.25"
												/>
											</svg>
											<span>{m.play_controls_menu_quality_label()}</span>
											<span class="more-value">{moreQuality.menu.current}</span>
											{#if moreQuality.choosable}
												<svg
													class="more-icon more-chev more-flip"
													viewBox="0 0 24 24"
													width="16"
													height="16"
													aria-hidden="true"
												>
													<path
														d="M9 6l6 6-6 6"
														fill="none"
														stroke="currentColor"
														stroke-width="2.25"
														stroke-linecap="round"
														stroke-linejoin="round"
													/>
												</svg>
											{/if}
										</button>
									{/if}
								</div>
							{/if}
						</div>
					{/if}
				</div>
			</div>
		</header>

		{#if detailError}
			<p class="player-empty">{detailError}</p>
		{/if}

		<!-- Episodes carousel — already a horizontal-scroll strip. Drives
		     the same paginated data model as the detail page (toolbar
		     above for jump/seek; cards below). Single-video shows skip
		     this entirely: a movie's one-tile strip is pure padding. -->
		{#if !singleVideo}
			<section class="ep-section" aria-label={m.play_episodes_section_aria_label()}>
				<!-- Single compact toolbar: heading + range on the left, jump
			     pill + prev/next chevrons on the right. No scrubber here
			     (the /play page should stay compact under the player —
			     scrubber lives on the detail page where the user is
			     browsing). -->
				<div class="ep-toolbar">
					<div class="ep-toolbar-left">
						<h2 class="ep-section-heading">{m.play_episodes_section_heading()}</h2>
						<span class="ep-range">
							{#if episodes && episodes.length > 0 && namedTotal}
								{#if totalEpisodePages !== 1}
									{m.play_episodes_range_pagination({
										epStart: String(epStart),
										epEnd: String(epEnd),
										total: String(namedTotal)
									})}
								{:else}
									{m.play_episodes_range_all({ count: String(namedTotal) })}
								{/if}
							{:else if episodes && episodes.length > 0}
								{m.play_episodes_range_page({ page: String(episodesPage) })}
							{:else if episodesError}
								{m.play_episodes_range_unavailable()}
							{:else}
								{m.play_episodes_range_loading()}
							{/if}
						</span>
					</div>

					{#if nextPage !== null || episodesPage > 1}
						<div class="ep-toolbar-right">
							<form class="ep-jump" novalidate onsubmit={jumpToEpisode}>
								<span class="ep-jump-key" aria-hidden="true">{m.play_episodes_jump_label()}</span>
								<span class="ep-jump-pill">
									<input
										class="jump-input"
										bind:this={jumpBox}
										type="number"
										min="1"
										max={jumpMax}
										step="1"
										placeholder={m.play_episodes_jump_placeholder()}
										aria-label={m.play_episodes_jump_placeholder()}
										bind:value={jumpInput}
										oninput={dropLook}
									/>
									<button
										type="submit"
										class="ep-jump-go"
										disabled={!jumpInput || episodesLoading || jumpLooking}
										aria-label={m.play_episodes_jump_submit_aria_label()}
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
								aria-label={m.play_episodes_pager_aria_label()}
							>
								<button
									type="button"
									class="ep-pager-mini-btn"
									onclick={() => browseTo(pageBefore(pagerList, episodesPage))}
									disabled={episodesPage <= 1 || episodesLoading}
									aria-label={m.play_episodes_pager_previous_aria_label()}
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
									aria-label={m.play_episodes_pager_next_aria_label()}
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

				{#if episodes && episodes.length > 0}
					<!-- Single fluid row of 5 cards. No scroll: cards shrink/
				     grow with the container so all 5 are always visible. -->
					<ol
						class="ep-row"
						aria-label={m.play_episodes_section_aria_label()}
						style:--ep-columns={stripColumns(
							withoutJoinedTails(episodes, cardNumber, stripOffered).length,
							UI_PAGE_SIZE
						)}
					>
						<!-- A file that holds several episodes is one card, at its
						     first: the others draw none of their own, and it is the
						     card playing while any episode it holds plays. -->
						{#each withoutJoinedTails(episodes, cardNumber, stripOffered) as ep, i (ep.id)}
							{@const n = ep.number ?? ep.relative_number ?? 0}
							<!-- Every card of an episode the video playing holds is the
							     one playing, where the strip draws them apart. -->
							{@const isCurrent = n === stripTile || unitHolds(unit, n)}
							{@const epStill = firstUnfailed([ep.thumbnail?.original], failedImages)}
							{@const epThumb = imageProxyUrl(epStill)}
							{@const air = epAirState(n, airing)}
							{@const capGated = !air.unaired && beyondOffered(n, playableEpisodeCount, offered)}
							{@const join = joinStartingAt(n, stripOffered)}
							{@const meta = tileMeta({
								unaired: air.unaired,
								hasThumb: Boolean(epThumb),
								notListed: capGated && showListed !== false,
								held: sourcesOn,
								length: join ? joinedMinutes(join) : (ep.length ?? null)
							})}
							<!-- in: only, no out:. With a 5-col grid, simultaneously
						     mounting outgoing + incoming cards wraps to two
						     rows for ~320ms during a page change, pushing the
						     strip below down. Letting old cards unmount
						     instantly keeps the row at one row's height; the
						     staggered in: still gives the new cards a settle
						     feel as they land. -->
							<li
								class:ep-highlight={n === highlightTile}
								data-ep-num={n}
								in:settle={{ duration: 620, delay: i * 45 }}
							>
								<button
									type="button"
									class="ep-card"
									class:ep-card-current={isCurrent}
									class:ep-card-unaired={air.unaired || showListed === false}
									class:ep-card-recheck={capGated && showListed !== false}
									disabled={(switchBusy && !isCurrent) || airingIsPending || showListed === false}
									data-joined={join ? joinedRange(join) : undefined}
									title={air.unaired
										? m.detail_ep_unaired_recheck_tooltip()
										: showListed === false
											? m.detail_ep_disabled_tooltip()
											: capGated
												? heldTooltip(sourcesOn)
												: join
													? m.detail_ep_joined_tooltip({ range: joinedRange(join) })
													: undefined}
									onclick={() => {
										// Unaired is the schedule's word, and cached: ask again.
										if (air.unaired) return void onUnairedEpisode(n);
										// Cap-gated is not "disabled": the count is a
										// snapshot, so re-ask before refusing.
										if (capGated) void onRecheckEpisode(n);
										else onPickEpisode(ep);
									}}
								>
									<span class="ep-card-thumb">
										{#if epThumb}
											<img
												class="img-fade"
												use:fadeOnLoad
												src={epThumb}
												alt=""
												loading="lazy"
												use:recordImageFailure={epStill}
											/>
										{:else if air.unaired}
											<span class="ep-card-thumb-placeholder ep-card-airs" aria-hidden="true">
												{unairedLabel(air.airsAt)}
											</span>
										{:else}
											<span class="ep-card-thumb-placeholder" aria-hidden="true">
												{n.toString().padStart(2, '0')}
											</span>
										{/if}
										<span class="ep-card-thumb-play" aria-hidden="true">
											<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
												<path d="M8 5v14l11-7z" fill="currentColor" />
											</svg>
										</span>
										{#if isCurrent}
											<!-- The words where they fit on one line, the dot alone
											     where they do not (see `.ep-card-thumb-flag`). The
											     words are part of the card's name either way; the
											     dot says them under the mouse. -->
											<span class="ep-card-thumb-flag">
												<span
													class="ep-card-thumb-flag-dot"
													aria-hidden="true"
													title={m.play_episode_now_playing()}
												></span>
												<span class="ep-card-thumb-flag-words">{m.play_episode_now_playing()}</span>
											</span>
										{/if}
									</span>
									<span class="ep-card-foot">
										<span class="ep-card-foot-row">
											<span class="ep-card-foot-num"
												>{m.play_episode_card_num({
													episode: join ? joinedRange(join) : String(n)
												})}</span
											>
											<!-- The dot travels with the words, so when they move
											     under the number it does not stay behind on its line. -->
											{#if meta?.kind === 'unaired' && air.unaired}
												<span class="ep-card-foot-len">{unairedLabel(air.airsAt)}</span>
											{:else if meta?.kind === 'not-listed'}
												<span class="ep-card-foot-len">{m.detail_ep_not_listed()}</span>
											{:else if meta?.kind === 'held'}
												<span class="ep-card-foot-len ep-card-held"
													>{m.play_episode_held_short()}</span
												>
											{:else if meta?.kind === 'length'}
												<span class="ep-card-foot-len"
													>{m.play_episode_card_length_minutes({
														minutes: String(meta.minutes)
													})}</span
												>
											{/if}
										</span>
										<span class="ep-card-foot-title">
											{ep.canonical_title ??
												fallbackTileTitle(
													n,
													(x) => m.play_episode_card_title_fallback({ num: x }),
													(x) => m.play_episode_card_extra_title_fallback({ num: x })
												)}
										</span>
									</span>
								</button>
							</li>
						{/each}
					</ol>
				{:else if episodesError}
					<p class="ep-list-empty">{m.play_episodes_error_message({ reason: episodesError })}</p>
				{:else}
					<p class="ep-list-empty">{m.play_episodes_loading_message()}</p>
				{/if}
			</section>
		{/if}

		<!-- "More like this" strip — recommendations seeded from the
	     show's first 1-2 title words via Kitsu search. Wrapped to
	     align with the player + ep section above. -->
		{#if similar && similar.length > 0}
			<div class="similar-wrap">
				<Strip eyebrow={m.play_similar_strip_eyebrow()} pad="0" cardWidth="11.25rem">
					{#each similar as hit (hit.id)}
						<PosterCard anime={hit} />
					{/each}
				</Strip>
			</div>
		{/if}
	</div>
	{#if playLink.offer}
		<LinkShowDialog
			open={playLink.open}
			savedTitle={playLink.offer.entry.title}
			episode={playLink.episode}
			playing
			currentLabel={m.play_link_playing_now()}
			candidates={playLink.candidates}
			failed={playLink.failed}
			chosen={playLink.chosen}
			warnings={playLink.warnings}
			rowCount={playLink.group?.length ?? null}
			busy={playLink.busy}
			error={playLink.error}
			onSearch={(q) => void playLink.search(q)}
			onChoose={(c) => playLink.choose(c)}
			onConfirm={() => void playLink.confirm()}
			onCancel={() => playLink.cancel()}
			switchAt={formatTime(switchStepNow.seconds)}
			switchEpisode={String(switchFrom.episode)}
			switchRange={switchStepNow.range}
			unitRange={pickerRange}
			unitLast={pickerLast}
			switchOwn={switchStepNow.own}
			shown={detail}
			onSwitch={async () => {
				// Only a pick that was saved, on the session still on screen: a
				// failed one leaves its error in the picker, an earlier pick's
				// switch is not this one, and a session the player moved to
				// meanwhile is not the one the pick was made on. From the place
				// the step names: the one the picker opened at.
				const from = switchFrom;
				if (await playLink.confirmHere()) void switchToPick(from);
			}}
		/>
	{/if}
</main>

<LoadingOverlay visible={switchBusy} progress={switchProgress} />

{#if playFailure}
	<ErrorOverlay
		headline={singleVideo
			? m.play_error_play_headline_single()
			: playFailure.range
				? m.play_error_play_headline_range({ range: playFailure.range })
				: m.play_error_play_headline({ episode: String(playFailure.episode) })}
		body={playFailure.message}
		onDismiss={() => (playFailure = null)}
	/>
{/if}

{#if noDubOffer}
	<!-- Not a failure: what is so, and the one way on. The dub stays the
	     choice for the next episode ($lib/play/no-dub). -->
	<ErrorOverlay
		headline={dubNoneCopy(singleVideo).headline}
		body={dubNoneCopy(singleVideo).body}
		onDismiss={() => (noDubOffer = null)}
		pickLabel={m.play_dub_none_watch_subbed()}
		onPick={() => {
			const offer = noDubOffer;
			noDubOffer = null;
			if (offer) void switchToEpisode(offer.episode, offer.place, { mode: 'sub' });
		}}
	/>
{/if}

{#if externalError}
	<ErrorOverlay
		headline={singleVideo
			? m.play_error_external_headline_single()
			: externalError.range
				? m.play_error_external_headline_range({ range: externalError.range })
				: m.play_error_external_headline({ episode: String(externalError.episode) })}
		body={externalError.message}
		onDismiss={() => (externalError = null)}
	/>
{/if}

<!--
  Syncplay launch failures. Same modal as the external-player
  failure (ErrorOverlay → oxblood-accented alarm) but the
  action affordance is a link to syncplay.pl/download/ —
  mirrors how the ffmpeg-missing dialog links to ffmpeg.org.
  Electron's setWindowOpenHandler routes the <a target=_blank>
  through shell.openExternal so the link opens in the user's
  system browser rather than inside Electron.
-->
{#if syncplayError}
	<ErrorOverlay
		headline={singleVideo
			? m.play_error_syncplay_headline_single()
			: syncplayError.range
				? m.play_error_syncplay_headline_range({ range: syncplayError.range })
				: m.play_error_syncplay_headline({ episode: String(syncplayError.episode) })}
		body={syncplayError.message}
		actionLabel={syncplayError.isSpawnFailure
			? m.play_error_syncplay_get_action_label()
			: undefined}
		actionHref={syncplayError.isSpawnFailure ? 'https://syncplay.pl/download/' : undefined}
		onDismiss={() => (syncplayError = null)}
	/>
{/if}

<DownloadConfirm
	bind:open={downloadModalOpen}
	args={downloadArgs}
	single={singleVideo}
	defaultDir={downloadDefaultDir}
	availableEpisodes={downloadLast}
	thisRange={downloadPlaying.range}
	thisAudio={thisEpisodeAudio(downloadPlaying.subbed, audio)}
	captionIn={(mode) => storedCaption(id, mode)}
	countPending={downloadCheck.out}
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
		otherAudio: otherOnScreen || downloadOtherAudio,
		showThisEpisode: true
	})}
	waitToStart={downloadWait}
	onClose={() => (downloadModalOpen = false)}
/>

<style>
	/* Page is full content area; the inner .watch-column carries
	   the viewport-aware width cap. The page background spreads
	   the atmospheric glow across the full screen so wide /
	   ultrawide windows still feel "lit" outside the column. */
	.page {
		position: relative;
		display: flex;
		flex-direction: column;
		padding-block: var(--space-7) var(--space-8);
		padding-inline: var(--space-6);
		inline-size: 100%;
		isolation: isolate;
	}
	.page::before {
		content: '';
		position: absolute;
		inset-block-start: 0;
		inset-inline: 0;
		block-size: 50rem;
		z-index: -1;
		pointer-events: none;
		background: radial-gradient(
			ellipse 80rem 32rem at 50% 0%,
			color-mix(in oklab, var(--accent) 35%, transparent) 0%,
			color-mix(in oklab, var(--accent) 20%, transparent) 25%,
			color-mix(in oklab, var(--accent) 8%, transparent) 55%,
			transparent 100%
		);
		filter: blur(50px);
		opacity: 0.95;
	}

	/* Watch column: viewport-aware width cap so the player never
	   pushes the rest of the page off the fold on tall windows or
	   stretches absurdly wide on ultrawides. The min() of:
	     • 100% of the page padding box,
	     • 1360px — sane absolute ceiling,
	     • height-derived width (100dvh − chrome) × 16/9.
	   The chrome reserve is --player-reserved-height (tokens.css,
	   which says what it leaves room for), so the start of the
	   Episodes section is visible below the player on a typical
	   viewport. */
	.watch-column {
		display: flex;
		flex-direction: column;
		gap: var(--space-7);
		/* Single source of truth for column width: same formula as the
		   player frame. Every child below stretches to 100% of this
		   column, so the now-playing row, the episodes toolbar/cards,
		   and the similar-titles strip all share one left/right edge
		   with the player above them. */
		inline-size: min(100%, 1360px, calc((100dvh - var(--player-reserved-height)) * 16 / 9));
		margin-inline: auto;
		/* Named, so the row under the player can ask how wide the column
		   is: the width follows the window's height as well as its width,
		   which no media query on either can say. */
		container: watch-column / inline-size;
	}

	/* Now-playing row — compact breadcrumb under the player. Replaces the
	   old multi-row hero (poster + meta + ep-nav + action-row) so the
	   page hierarchy reads "video → context → carousel → similar". One
	   line at every width: show identity (poster + title + meta) at the
	   start, the controls cluster at the end at the same y. */
	.now-playing {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-5);
		/* No-wrap: controls must never drop to a second line. The
		   np-link inside shrinks via flex + ellipsis, and in a narrow
		   column the controls drop labels (the container rules below
		   .ep-toggle), so the row stays on a single line and the title
		   keeps its room. */
		flex-wrap: nowrap;
		margin-block-start: var(--space-2);
	}
	.np-link {
		display: inline-flex;
		align-items: stretch;
		/* Don't grow — the link should only be as wide as its
		   content (poster + title stack), so the empty space
		   between the link and the np-actions cluster isn't a
		   click-trap. .now-playing's justify-content: space-between
		   pushes the actions to the inline-end while the link
		   stays at the inline-start. */
		flex: 0 1 auto;
		min-inline-size: 0;
		/* As tall as the show's poster (`.np-poster`), which arrives
		   with the show: the episode list under the row then stays where
		   it stood while the show was read. */
		min-block-size: 3.25rem;
		gap: var(--space-3);
		color: inherit;
		text-decoration: none;
		overflow: hidden;
	}
	/* Poster — anchors the now-playing block on its left edge.
	   aspect-ratio matches the 5:7 poster ratio used elsewhere; the
	   block-size matches the stack's two-line height so the poster
	   reads as a card edge rather than an inline thumbnail. */
	.np-poster {
		flex: 0 0 auto;
		display: block;
		aspect-ratio: 5 / 7;
		block-size: 3.25rem;
		overflow: hidden;
		border-radius: var(--radius-card);
		background: var(--ink-100);
	}
	.np-poster img {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		display: block;
	}
	.np-stack {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		min-inline-size: 0;
		flex: 1 1 auto;
	}
	.np-show {
		font-family: var(--font-body);
		font-size: var(--type-body-l);
		font-weight: 600;
		color: var(--bone-100);
		transition: color var(--dur-fast) var(--ease-out-soft);
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.np-link:hover .np-show {
		color: var(--accent);
	}
	.np-meta {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-2);
		min-inline-size: 0;
		overflow: hidden;
	}
	.np-ep {
		flex: 0 0 auto;
		font-family: var(--font-body);
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--accent);
	}
	.np-strut {
		inline-size: 0;
		/* The row's gap is not spent on them. */
		margin-inline-start: calc(-1 * var(--space-2));
		visibility: hidden;
	}
	.np-strut-title {
		font-family: var(--font-body);
		font-size: var(--type-meta);
	}
	.np-em-dash {
		flex: 0 0 auto;
		color: color-mix(in oklab, var(--bone-100) 30%, transparent);
	}
	.np-ep-title {
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: color-mix(in oklab, var(--bone-100) 78%, transparent);
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.np-actions {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		flex: 0 0 auto;
	}
	.ep-nav {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	.ep-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-pill);
		background: color-mix(in oklab, var(--ink-050) 70%, transparent);
		color: var(--bone-200);
		font-family: var(--font-body);
		font-size: 0.8125rem; /* 13px */
		font-weight: 500;
		cursor: pointer;
		transition:
			border-color var(--dur-fast) var(--ease-out-soft),
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.ep-btn:hover:not(:disabled, .ep-btn-pending) {
		border-color: var(--accent);
		color: var(--bone-100);
	}
	.ep-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	/* A step waiting for where it goes: its contents and edge dimmed as
	   a shut one is, so it does not read open and then shut, while still
	   taking a press. The button itself stays whole, so its focus ring
	   does too. */
	.ep-btn-pending {
		cursor: progress;
		border-color: color-mix(in oklab, var(--ink-300) 40%, transparent);
	}
	.ep-btn-pending > * {
		opacity: 0.4;
	}

	/* Filled-accent current-episode pill — communicates "playing
	   right now" with the animated bars icon below. */
	.ep-current-btn {
		background: color-mix(in oklab, var(--accent) 65%, var(--ink-000));
		color: var(--bone-100);
		border-color: color-mix(in oklab, var(--accent) 90%, var(--bone-100));
	}
	.ep-current-btn:disabled {
		opacity: 1;
		cursor: default;
	}
	/* Icon-only buttons (auto-play toggle, kebab) — drop the textual
	   label's horizontal padding so they render as squares with the
	   18px icon centred. Width matches block-size so the hit target
	   stays comfortably tappable. */
	.ep-icon-btn {
		padding-inline: var(--space-2);
		min-inline-size: 2.25rem;
		justify-content: center;
	}
	/* Auto-play "off" state: matches the neighbouring Prev /
	   Next pills (default .ep-btn color, var(--bone-200)). The
	   on/off distinction is carried by the icon
	   (outlined-vs-filled) and the accent fill on the on state,
	   not by changing the label color. */
	.ep-toggle[aria-pressed='false'] {
		color: var(--bone-200);
	}
	/* aria-pressed=true paints the toggle button accent so the on
	   state reads at a glance — accent fill + filled icon
	   (rendered in markup), but the LABEL stays white so the
	   "Auto-play" text matches the rest of the episode controls
	   instead of disappearing into the per-show accent. */
	.ep-toggle[aria-pressed='true'] {
		background: color-mix(in oklab, var(--accent) 32%, var(--ink-050));
		border-color: color-mix(in oklab, var(--accent) 70%, var(--bone-400));
		color: #fff;
	}
	.ep-toggle[aria-pressed='true']:hover:not(:disabled) {
		background: color-mix(in oklab, var(--accent) 42%, var(--ink-050));
	}

	/* A narrow column. A short window narrows it as much as a narrow
	   one does: it is 533px at the smallest window the app opens. The
	   controls take the width they need and the show takes what is left,
	   which at that width was nothing: the title was cut to a letter or
	   gone, and in the longest locale the controls ran past the column.
	   So the controls give room back in two steps, every one of them
	   still there and on one line. A button that drops its label is
	   drawn as the menu's icon button is (.ep-icon-btn) and keeps its
	   name and its tooltip (aria-label, title).

	   The widths are set by the longest locale's labels (Russian), at
	   a one-digit episode number: above the first, the whole row leaves
	   the title ten rem or more; between the two, the row without the
	   auto-play label does; under the second, the row with arrows alone
	   does down to the smallest window. The widths were taken before
	   the app shipped its faces, under Noto Sans and under the wider
	   DejaVu Sans, and left the title about fifty pixels over ten rem
	   just above either step under the wider one; the labels are now
	   drawn in the body face the app ships, whose row the spec named
	   below measures. That margin is also what a longer episode
	   number draws on: each further digit widens every pill that shows
	   the number, and the title gives up that much, still ending in an
	   ellipsis.
	   electron/e2e/now-playing-fit.spec.ts measures the row in every
	   locale at episode 6, a column just under and just over each step
	   among them. */
	@container watch-column (max-inline-size: 53rem) {
		/* First the auto-play switch: its label is the longest in every
		   locale, and its icon and fill already say on or off. */
		.ep-toggle {
			padding-inline: var(--space-2);
			min-inline-size: 2.25rem;
			justify-content: center;
		}
		.ep-toggle .ep-btn-label {
			display: none;
		}
	}
	@container watch-column (max-inline-size: 42rem) {
		/* Then the buttons either side of the current episode: their
		   arrows stay, and the current episode keeps its label. */
		.ep-nav .ep-btn:not(.ep-current-btn) {
			padding-inline: var(--space-2);
			min-inline-size: 2.25rem;
			justify-content: center;
		}
		.ep-nav .ep-btn-label {
			display: none;
		}
	}

	/* "..." overflow menu — anchored absolute relative to the wrapper
	   so the popover sits under the trigger without disturbing the
	   np-actions row's flexbox flow. */
	.more-wrap {
		position: relative;
	}
	.more-menu {
		position: absolute;
		inset-block-start: calc(100% + var(--space-2));
		inset-inline-end: 0;
		display: flex;
		flex-direction: column;
		min-inline-size: 12rem;
		padding: var(--space-2);
		background: color-mix(in oklab, var(--ink-050) 92%, var(--accent));
		border: 1px solid color-mix(in oklab, var(--accent) 25%, var(--bone-400));
		border-radius: var(--radius-card);
		box-shadow: var(--shadow-card-hover);
		z-index: 10;
	}
	.more-item {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		background: transparent;
		border: 0;
		color: var(--bone-100);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		text-align: start;
		border-radius: calc(var(--radius-card) - var(--space-1));
		cursor: pointer;
		transition: background var(--dur-fast) var(--ease-out-soft);
	}
	.more-item:hover:not(:disabled),
	.more-item:focus-visible {
		background: color-mix(in oklab, var(--accent) 18%, transparent);
		outline: none;
	}
	.more-item:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.more-icon {
		flex-shrink: 0;
	}
	/* A pane is the menu's column; opening the levels swaps one pane
	   for another, so the two never show at once. */
	.more-pane {
		display: flex;
		flex-direction: column;
	}
	.more-row-value {
		inline-size: 100%;
	}
	/* One level: the row names it, with nothing to open. */
	.more-row-still {
		cursor: default;
	}
	.more-item.more-row-still:hover:not(:disabled) {
		background: transparent;
	}
	/* Heights line up down the list: tabular figures, so 1080p and
	   720p share a column edge rather than wobbling with digit width. */
	.more-value {
		margin-inline-start: auto;
		padding-inline-start: var(--space-3);
		color: var(--bone-300);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.more-chev {
		color: var(--bone-300);
		margin-inline-start: calc(var(--space-1) * -1);
	}
	.more-back {
		font-weight: 600;
		border-block-end: 1px solid color-mix(in oklab, var(--accent) 20%, var(--bone-400));
		border-end-start-radius: 0;
		border-end-end-radius: 0;
		margin-block-end: var(--space-1);
	}
	/* The check sits in the icon column, so the level names share one
	   edge with the back row's label and the main list's. */
	.more-radio {
		font-variant-numeric: tabular-nums;
	}
	.more-radio-on {
		background: color-mix(in oklab, var(--accent) 10%, transparent);
	}
	.more-check {
		display: inline-flex;
		justify-content: center;
		inline-size: 18px;
		flex-shrink: 0;
		font-weight: 700;
		color: var(--accent);
	}
	/* Chevrons point along the inline axis, so they turn round in RTL. */
	:global([dir='rtl']) .more-flip {
		transform: scaleX(-1);
	}
	.bars {
		display: inline-flex;
		align-items: end;
		gap: 2px;
		block-size: 0.85rem;
	}
	.bars span {
		inline-size: 2px;
		background: var(--bone-100);
		border-radius: 1px;
		transform-origin: bottom;
		animation: bars-bounce 0.9s var(--ease-in-out) infinite;
	}
	.bars span:nth-child(1) {
		block-size: 50%;
		animation-delay: 0s;
	}
	.bars span:nth-child(2) {
		block-size: 90%;
		animation-delay: 0.18s;
	}
	.bars span:nth-child(3) {
		block-size: 65%;
		animation-delay: 0.36s;
	}
	@keyframes bars-bounce {
		0%,
		100% {
			transform: scaleY(0.4);
		}
		50% {
			transform: scaleY(1);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.bars span {
			transform: scaleY(0.7);
		}
	}

	.player-frame {
		position: relative;
		/* Full-bleed Patreon-style player: escapes both .page's
		   inline padding (--space-6 = 32px) AND the layout's
		   .main-area inline padding (--space-7 = 48px), so the
		   frame touches the rail on the left and the window edge
		   on the right. Negative block-start margin pulls it up to
		   touch the topbar's bottom edge (escaping .page's
		   padding-block-start). */
		--player-edge-escape: calc(var(--space-7) + var(--space-6));
		inline-size: calc(100% + 2 * var(--player-edge-escape));
		margin-inline: calc(-1 * var(--player-edge-escape));
		margin-block-start: calc(-1 * var(--space-7));
		block-size: clamp(20rem, calc(100dvh - var(--player-reserved-height)), 50rem);
		background: #000;
		/* Margin under the player so the now-playing row gets
		   breathing room. The watch-column gap normally handles
		   that, but the player is now its sibling — gap doesn't
		   apply. Tightened from space-7 to space-5 — the previous
		   gap dwarfed the now-playing row beneath. */
		margin-block-end: var(--space-5);
		/* No border / no radius / no glow — the frame is a true
		   full-bleed black surface, the way the Patreon player
		   reads. The ambient accent glow used to live on the
		   `.page::before` gradient instead. */
		overflow: hidden;
	}
	.page.theater .player-frame {
		/* Sizes the 16:9 frame to fit the largest rectangle that
		   simultaneously: (a) doesn't exceed the available width
		   from the rail edge to the viewport's right edge, and
		   (b) doesn't exceed the viewport height minus the chrome.
		   inline-size is the explicit driver — min() picks the
		   smaller of "what (100dvh − chrome) × 16/9 would need"
		   and "what's actually available horizontally". Inherited
		   aspect-ratio: 16/9 then computes block-size from that.
		   Centered over the (viewport − rail) midline via
		   translateX(-50%). */
		inline-size: min(calc((100dvh - 8rem) * 16 / 9), calc(100vw - var(--rail-width)));
		max-inline-size: none;
		block-size: auto;
		max-block-size: none;
		margin-inline: 0;
		position: relative;
		left: 50%;
		transform: translateX(-50%);
		border-radius: 0;
		box-shadow: none;
	}

	/* The page's video is made in lib/play/player-video and appended
	   into .player-video-slot, not rendered by this component's
	   markup, so style targets are :global(). */
	:global(.player-frame video) {
		inline-size: 100%;
		block-size: 100%;
		display: block;
		background: #000;
		cursor: pointer;
		/* Letterbox: 16:9 aspect, centered, black bars on whichever
		   axis has slack. */
		object-fit: contain;
	}
	.player-video-slot {
		inline-size: 100%;
		block-size: 100%;
		display: block;
		background: #000;
	}

	/* aniskip Skip OP / Skip Outro button. Anchored bottom-right
	   over the player frame, sits above Chromium's native controls
	   by ~5rem so it doesn't overlap the timeline. Heavy enough
	   to read against busy backgrounds — most anime OPs cut between
	   white-on-bright frames so a low-contrast pill disappears.
	   The two-tone background + drop shadow give it Crunchyroll-
	   style affordance: clearly tappable, not "subtle UI". */
	.player-skip-btn {
		position: absolute;
		/* Hug the actual letterboxed video edge, not the .player-frame
		   bounding box — on widescreen monitors the frame is wider
		   than 16:9 so the right edge sits in the black bars where
		   the user isn't looking. The CSS vars are JS-fed from the
		   video's bounding rect (recomputed on resize + metadata). */
		inset-inline-end: calc(1.5rem + var(--player-letterbox-x, 0px));
		inset-block-end: calc(5rem + var(--player-letterbox-y, 0px));
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.85rem 1.4rem;
		font: 600 0.95rem/1 var(--font-body);
		letter-spacing: 0.01em;
		color: #fff;
		background: rgba(15, 15, 17, 0.92);
		border: 1px solid color-mix(in oklab, var(--accent) 70%, #fff 0%);
		border-radius: var(--radius-pill);
		--skip-shadow-rest:
			0 1px 0 rgba(255, 255, 255, 0.08) inset, 0 8px 24px rgba(0, 0, 0, 0.45),
			0 2px 8px rgba(0, 0, 0, 0.3);
		box-shadow: var(--skip-shadow-rest);
		cursor: pointer;
		z-index: 3;
		transition:
			background 160ms ease,
			border-color 160ms ease,
			transform 160ms ease,
			box-shadow 160ms ease;
	}
	.player-skip-btn:hover {
		background: color-mix(in oklab, var(--accent) 92%, #000);
		border-color: color-mix(in oklab, var(--accent) 100%, #fff 10%);
		transform: translateY(-1px);
		box-shadow:
			0 1px 0 rgba(255, 255, 255, 0.12) inset,
			0 12px 28px rgba(0, 0, 0, 0.5),
			0 0 0 4px color-mix(in oklab, var(--accent) 25%, transparent);
	}
	/* The button's own shadow outranks the ring the app sets on focus
	   (tokens.css), so the ring is put back in front of it: the app's,
	   one colour on every page, never the show's. The resting shadows
	   go under it, without the spread the hover adds, which under the
	   mouse drew a second ring. */
	.player-skip-btn:focus-visible {
		box-shadow: var(--ring), var(--skip-shadow-rest);
	}
	.player-skip-btn:active {
		transform: translateY(0);
	}
	.player-skip-icon {
		font-size: 1rem;
		line-height: 1;
		display: inline-flex;
		opacity: 0.95;
	}

	/* Custom controls overlay — Chromium-style two-row layout:
	   the timeline runs the full width on top, with control
	   buttons (play / volume / fullscreen) on a row below. The
	   progress fill uses var(--accent) for per-show theming. */
	.player-controls {
		position: absolute;
		inset-inline: 0;
		inset-block-end: 0;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.5rem 2rem 0.4rem;
		background: linear-gradient(180deg, transparent 0%, rgb(0 0 0 / 0.85) 100%);
		color: #fff;
		opacity: 0;
		transition: opacity var(--dur-fast) var(--ease-out-soft);
	}
	.player-frame:hover .player-controls,
	.player-controls:focus-within,
	.player-controls.scrubber-hover,
	.player-controls.volume-revealed {
		opacity: 1;
	}
	/* Fullscreen idle override: when the JS-side state machine
	   decides the chrome should hide (mouse idle, not paused, no
	   scrubber drag, no keyboard focus), beat the :hover rule and
	   blank the cursor. The transition still inherits from
	   .player-controls so the fade is consistent both ways. */
	.player-frame.fs-controls-hidden .player-controls,
	.player-frame.fs-controls-hidden:hover .player-controls {
		opacity: 0;
	}
	/* While the resume seek is on its way the controls stay out of
	   sight as well as inert: a scrubber shown at zero would jump to
	   the point when it lands. */
	.player-frame.player-resuming .player-controls,
	.player-frame.player-resuming:hover .player-controls {
		opacity: 0;
	}
	/* From any other stream's attach to its first frame (the start
	   veil's `start`) the controls are out of sight and out of the
	   pointer's way: a timeline at 0:00 / 0:00 says nothing. They stay
	   in the keyboard's reach, and show while focus is in them, so a
	   menu open when a stream re-attaches under it stays usable. */
	.player-frame.player-starting .player-controls:not(:focus-within) {
		opacity: 0;
		pointer-events: none;
	}
	.player-frame.fs-controls-hidden,
	.player-frame.fs-controls-hidden :global(*) {
		cursor: none;
	}
	/* Top row — full-width timeline flanked by current / total
	   time. Tabular numerics so the digit jitter doesn't shift
	   the bar as time advances. */
	.pc-timeline-row {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		inline-size: 100%;
	}
	/* Bottom row — controls. Spacer pushes the fullscreen icon
	   to the right edge, mirroring native player layout. */
	.pc-buttons-row {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		inline-size: 100%;
	}
	.pc-spacer {
		flex: 1;
	}
	/* A debug build's source label: small and muted beside the time, so
	   it reads as a note on the chrome rather than part of it. It
	   shortens before anything else in the row gives way. */
	.pc-source {
		/* Shrinks far ahead of the buttons, whose fixed size shrinks too
		   by default. */
		flex: 0 1000 auto;
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding-inline-start: 0.75rem;
		font-family: var(--font-body);
		font-size: var(--type-micro);
		color: rgba(255, 255, 255, 0.6);
	}
	.pc-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 3rem;
		block-size: 3rem;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: #fff;
		cursor: pointer;
		transition: background var(--dur-fast) var(--ease-out-soft);
	}
	.pc-btn:hover {
		background: rgba(255, 255, 255, 0.18);
	}

	/* Captions toggle. Active state grows an accent-coloured
	   underline rule under the icon — same affordance YouTube uses
	   so users learn it instantly. The rule animates in/out so the
	   on/off transition reads as deliberate, not as a flicker. */
	.pc-cc {
		position: relative;
	}
	.pc-cc-rule {
		position: absolute;
		inset-block-end: 0.55rem;
		inset-inline-start: 50%;
		transform: translateX(-50%) scaleX(0);
		inline-size: 1.6rem;
		block-size: 2px;
		background: var(--accent, #fff);
		border-radius: 1px;
		transform-origin: center;
		transition: transform var(--dur-fast) var(--ease-out-soft);
		pointer-events: none;
	}
	.pc-cc-active .pc-cc-rule {
		transform: translateX(-50%) scaleX(1);
	}
	/* Faint dim on the icon when captions are off — mirrors the
	   off-state of the auto-play toggle in the now-playing row. */
	.pc-cc:not(.pc-cc-active) {
		color: rgba(255, 255, 255, 0.7);
	}
	.pc-cc-wrap {
		position: relative;
		display: inline-flex;
	}
	.pc-cc-menu {
		position: absolute;
		inset-inline-end: 0;
		inset-block-end: calc(100% + 0.5rem);
		min-inline-size: 14rem;
		/* With a provider listing thirty-odd languages the menu is
		   taller than the player: its height is capped at the room
		   above the button (set as it opens, and on resize) and it
		   scrolls inside that. */
		max-inline-size: min(22rem, calc(100vw - 2rem));
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		scrollbar-color: rgba(255, 255, 255, 0.28) transparent;
		padding: 0.45rem;
		background: rgba(28, 28, 32, 0.96);
		border: 1px solid rgba(255, 255, 255, 0.12);
		border-radius: 12px;
		box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		/* Higher than every other layer inside the player so the
		   popover always wins. The kebab menu uses 5; the player-skip
		   button is z-10 — we stay above both. */
		z-index: 50;
	}
	/* Each entry stays on one line, its name ellipsised only past the
	   menu's widest. */
	.pc-cc-menu > * {
		flex-shrink: 0;
	}
	.pc-cc-item {
		white-space: nowrap;
	}
	.pc-cc-name {
		flex: 1 1 auto;
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* The mark for a track for the deaf and hard of hearing: a small
	   outlined tag after the name, so "Thai" and its SDH twin read as
	   one language in two forms. */
	.pc-cc-sdh {
		flex-shrink: 0;
		padding: 0.05rem 0.35rem;
		border: 1px solid rgba(255, 255, 255, 0.3);
		border-radius: 4px;
		/* The scale's smallest step, on a line no taller than the name's
		   beside it (14px at 1.2): the tag adds nothing to its row. */
		font: 600 var(--type-micro) / 1.1 var(--font-mono);
		letter-spacing: 0.06em;
		color: rgba(255, 255, 255, 0.72);
		text-decoration: none;
	}
	.pc-cc-divider {
		block-size: 1px;
		margin: 0.3rem 0.6rem;
		background: rgba(255, 255, 255, 0.12);
	}
	.pc-cc-menu-heading {
		margin: 0.15rem 0.6rem 0.4rem;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: rgba(255, 255, 255, 0.55);
	}

	.pc-time {
		font-family: var(--font-body);
		font-size: 0.95rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		color: #fff;
		flex-shrink: 0;
		padding-inline-start: 0.5rem;
	}

	/* Volume control — Chromium-native pattern: a rounded dark
	   pill containing the slider on the left and the speaker
	   icon on the right. The pill is invisible (no background,
	   slider collapsed) until hover/focus, then the slider
	   slides into view inside a tinted pill. The thumb is
	   visible whenever the slider is. */
	.pc-volume {
		display: inline-flex;
		align-items: center;
		border-radius: 999px;
		padding-inline-start: 0;
		background: transparent;
		transition:
			background var(--dur-fast) var(--ease-out-soft),
			padding-inline-start var(--dur-fast) var(--ease-out-soft);
	}
	.pc-volume:hover,
	.pc-volume:focus-within,
	.pc-volume.is-revealed {
		background: rgba(40, 40, 44, 0.85);
		padding-inline-start: 1rem;
	}
	.pc-volume-slider {
		position: relative;
		display: flex;
		align-items: center;
		block-size: 1.5rem;
		inline-size: 0;
		margin-inline-end: 0;
		opacity: 0;
		transition:
			inline-size var(--dur-fast) var(--ease-out-soft),
			margin var(--dur-fast) var(--ease-out-soft),
			opacity var(--dur-fast) var(--ease-out-soft);
	}
	.pc-volume:hover .pc-volume-slider,
	.pc-volume:focus-within .pc-volume-slider,
	.pc-volume.is-revealed .pc-volume-slider {
		inline-size: 4.5rem;
		margin-inline-start: 0.4rem;
		margin-inline-end: 0.65rem;
		opacity: 1;
	}
	.pc-volume-track {
		position: relative;
		flex: 1;
		block-size: 3px;
		background: rgba(255, 255, 255, 0.32);
		border-radius: 999px;
		min-inline-size: 0;
	}
	.pc-volume-fill {
		display: block;
		block-size: 100%;
		background: #fff;
		border-radius: inherit;
		pointer-events: none;
	}
	.pc-volume-thumb {
		position: absolute;
		inset-block-start: 50%;
		inline-size: 11px;
		block-size: 11px;
		margin-inline-start: -5.5px;
		border-radius: 50%;
		background: #fff;
		transform: translateY(-50%);
		pointer-events: none;
	}
	.pc-volume-slider input[type='range'] {
		position: absolute;
		inset: -0.4rem -0.4rem;
		inline-size: calc(100% + 0.8rem);
		block-size: auto;
		margin: 0;
		padding: 0;
		background: transparent;
		appearance: none;
		-webkit-appearance: none;
		opacity: 0;
		cursor: pointer;
	}
	/* The slider's field is transparent, so the ring it takes from the
	   keyboard is drawn on the slider around it; in a forced-colours
	   theme, which drops shadows, as an outline. */
	.pc-volume-slider:has(input:focus-visible) {
		box-shadow: var(--ring);
		border-radius: 999px;
	}
	@media (forced-colors: active) {
		.pc-volume-slider:has(input:focus-visible) {
			outline: var(--ring-forced, 2px solid CanvasText);
			outline-offset: var(--ring-forced-offset, 2px);
		}
	}
	.pc-volume-slider input[type='range']::-webkit-slider-thumb {
		appearance: none;
		-webkit-appearance: none;
		inline-size: 14px;
		block-size: 14px;
	}
	.pc-volume-slider input[type='range']::-moz-range-thumb {
		appearance: none;
		inline-size: 14px;
		block-size: 14px;
		border: 0;
	}

	/* Hamburger / kebab overflow menu — anchored to its trigger
	   button via .pc-menu-wrap (relative). The menu pops above
	   the button (inset-block-end positions it up from the
	   bottom). Mirrors Chromium's native overflow popup. */
	.pc-menu-wrap {
		position: relative;
		display: inline-flex;
	}
	.pc-menu {
		position: absolute;
		inset-inline-end: 0;
		inset-block-end: calc(100% + 0.5rem);
		min-inline-size: 14rem;
		padding: 0.4rem;
		background: rgba(28, 28, 32, 0.96);
		border: 1px solid rgba(255, 255, 255, 0.12);
		border-radius: 12px;
		box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		z-index: 5;
	}
	.pc-menu-item {
		display: inline-flex;
		align-items: center;
		gap: 0.85rem;
		padding: 0.55rem 0.75rem;
		background: transparent;
		border: 0;
		border-radius: 8px;
		font: 500 0.875rem/1.2 var(--font-body);
		color: #fff;
		text-align: start;
		cursor: pointer;
		transition: background var(--dur-fast) var(--ease-out-soft);
	}
	.pc-menu-item:hover:not(:disabled),
	.pc-menu-item:focus-visible {
		background: rgba(255, 255, 255, 0.1);
		outline: none;
	}
	/* Greyed as the ⋯ menu's items are: Watch together and Download
	   wait out an episode switch ($lib/play/handoff-open). */
	.pc-menu-item:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.pc-menu-item svg {
		flex-shrink: 0;
		opacity: 0.92;
	}
	.pc-menu-row-arrow {
		justify-content: flex-start;
	}
	.pc-menu-current {
		margin-inline-start: auto;
		font-size: 0.75rem;
		color: rgba(255, 255, 255, 0.65);
	}
	.pc-menu-arrow {
		opacity: 0.6;
	}
	.pc-menu-back {
		font-weight: 600;
		border-block-end: 1px solid rgba(255, 255, 255, 0.08);
		border-radius: 8px 8px 0 0;
		margin-block-end: 0.15rem;
	}
	.pc-menu-speed-row {
		gap: 0.6rem;
		padding-inline-start: 0.5rem;
	}
	/* Heights line up down the list: tabular figures, so 1080p and
	   720p share a column edge rather than wobbling with digit width. */
	.pc-menu-quality-row,
	.pc-menu-quality-current {
		font-variant-numeric: tabular-nums;
	}
	/* "Auto · 1080p" is one value: on one line, however long the
	   locale's word for Auto. */
	.pc-menu-quality-current {
		white-space: nowrap;
	}
	.pc-menu-check {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 1.25rem;
		font-weight: 700;
		color: #fff;
	}
	.pc-menu-active {
		background: rgba(255, 255, 255, 0.06);
	}
	.pc-time-sep {
		color: rgba(255, 255, 255, 0.55);
		margin-inline: 0.25em;
	}

	.pc-scrubber {
		flex: 1;
		display: flex;
		align-items: center;
		block-size: 1.5rem;
		cursor: pointer;
		min-inline-size: 0;
	}
	.pc-scrubber:focus-visible {
		outline: none;
	}
	.pc-scrubber-track {
		position: relative;
		inline-size: 100%;
		block-size: 5px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--bone-100) 18%, transparent);
		transition: block-size var(--dur-fast) var(--ease-out-soft);
	}
	.pc-scrubber:hover .pc-scrubber-track,
	.pc-scrubber:focus-visible .pc-scrubber-track {
		block-size: 7px;
	}
	/* Dimmer fill showing how much of the video has been
	   preloaded ahead of the playhead. Same role as the lighter
	   grey segment on Chromium / YouTube's native scrubber. */
	.pc-scrubber-buffered {
		position: absolute;
		inset-block: 0;
		inset-inline-start: 0;
		background: rgba(255, 255, 255, 0.35);
		border-radius: inherit;
		pointer-events: none;
	}
	.pc-scrubber-fill {
		position: absolute;
		inset-block: 0;
		inset-inline-start: 0;
		background: var(--accent);
		border-radius: inherit;
	}
	.pc-scrubber-thumb {
		position: absolute;
		inset-block-start: 50%;
		inline-size: 10px;
		block-size: 10px;
		margin-inline-start: -5px;
		border-radius: 50%;
		background: var(--accent);
		transform: translateY(-50%) scale(1);
		transition: transform var(--dur-fast) var(--ease-out-soft);
		box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.25);
	}
	.pc-scrubber:hover .pc-scrubber-thumb,
	.pc-scrubber:focus-visible .pc-scrubber-thumb {
		transform: translateY(-50%) scale(1.5);
	}
	.player-empty {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		text-align: center;
		padding: var(--space-6);
		color: var(--bone-100);
		font-family: var(--font-body);
		font-size: var(--type-body-l);
		font-weight: 500;
		line-height: 1.5;
	}
	/* Stale-stream / playback error overlay. Lays a structured
	   headline + body + Reload + technical detail on top of the
	   same letterboxed region the video occupied. */
	.player-error {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		max-inline-size: 28rem;
		margin-inline: auto;
	}
	.player-error-headline {
		font-family: var(--font-display);
		font-size: var(--type-display-m);
		font-weight: 700;
		color: var(--bone-100);
		margin: 0;
		line-height: 1.2;
	}
	.player-error-body {
		font-size: var(--type-body);
		font-weight: 400;
		color: var(--bone-200);
		margin: 0;
		line-height: 1.5;
	}
	.player-error-action {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding-block: var(--space-2);
		padding-inline: var(--space-5);
		margin-block-start: var(--space-2);
		background: var(--accent);
		color: var(--ink-000);
		border: none;
		border-radius: var(--radius-control);
		font-family: var(--font-body);
		font-size: var(--type-body);
		font-weight: 600;
		text-decoration: none;
		cursor: pointer;
		transition:
			transform var(--dur-fast) var(--ease-out-soft),
			filter var(--dur-fast) var(--ease-out-soft);
	}
	.player-error-action:hover {
		filter: brightness(1.1);
	}
	.player-error-action:active {
		transform: scale(0.97);
	}
	.player-error-action:disabled {
		opacity: 0.4;
		cursor: not-allowed;
		transform: none;
		filter: none;
	}
	.player-error-detail {
		font-size: var(--type-meta);
		font-weight: 400;
		color: var(--bone-300);
		opacity: 0.7;
		margin: var(--space-2) 0 0;
		font-family: var(--font-mono, monospace);
		word-break: break-word;
	}
	:global(.player-busy video) {
		opacity: 0.5;
		transition: opacity var(--dur-med) var(--ease-out-soft);
	}
	/* The picture is hidden at once while the resume holds, and fades
	   in at the point when it reveals: the reveal takes the transition
	   from the slot's rule, the hide from none. */
	:global(.player-video-slot video) {
		transition: opacity var(--dur-med) var(--ease-out-soft);
	}
	:global(.player-frame.player-resuming video) {
		opacity: 0;
		transition: none;
	}

	/* Similar Titles wrapper — fills the watch-column (no per-section
	   cap). Zeroes Strip's internal --strip-pad (via :global pierce,
	   since the .strip element sets the variable on itself), so the
	   strip aligns flush with the player + episodes above. */
	.similar-wrap {
		inline-size: 100%;
	}
	/* "More like this" is demoted relative to the episodes above — it's
	   a recommendation, not a primary action. Eyebrow scales down from
	   the previous 28px display heading to a regular 20px section
	   heading (matching the Episodes toolbar h2 above), so the row
	   reads as supporting content, not a peer to the player. The
	   accent rule + bone-300 caption stay so the editorial voice
	   carries through. */
	.similar-wrap :global(.eyebrow) {
		font-family: var(--font-body);
		font-size: 1.25rem; /* 20px — matches Episodes toolbar h2 */
		font-weight: 600;
		line-height: 1.1;
		letter-spacing: -0.01em;
		color: var(--bone-100);
		text-transform: none;
	}
	.similar-wrap :global(.eyebrow-key) {
		color: var(--bone-100);
		font: inherit;
		letter-spacing: inherit;
		text-transform: inherit;
	}
	.similar-wrap :global(.eyebrow-rule) {
		background: var(--accent);
		inline-size: 2.5rem;
		block-size: 1px;
		align-self: center;
	}
	.similar-wrap :global(.eyebrow-value) {
		color: var(--bone-300);
		font-family: var(--font-body);
		font-style: normal;
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-meta);
		text-transform: uppercase;
	}

	/* — Episode section: same width as the player frame above, no
	     extra inner padding so the ep grid spans the full video
	     width (left edge of first card = left edge of video, right
	     edge of last column = right edge of video). — */
	.ep-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		min-inline-size: 0;
		/* Width comes from the watch-column above — no per-section cap
		   so the toolbar + card row align with the player + similar
		   strip on the same left/right edges. */
		inline-size: 100%;
	}
	/* Single horizontal toolbar — heading + range on the left, jump
	   pill + prev/next chevrons on the right. Same vocabulary as the
	   detail page (jump pill, the app's ring on focus, weighted SVG
	   chevrons), minus the editorial scrubber — the /play page should
	   stay compact under the player. */
	.ep-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
		/* As tall as the jump field (`.ep-jump-pill`), which arrives with
		   the episodes: the heading stays where it stood while they were
		   read. */
		min-block-size: 2rem;
		margin-block-end: var(--space-4);
	}
	.ep-toolbar-left {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-4);
		flex-wrap: wrap;
	}
	.ep-toolbar-right {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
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
		color: var(--bone-300);
	}

	/* Jump pill — same shape as the detail page version. JUMP eyebrow
	   outside, marquee numerals inside, the app's ring on focus, embedded
	   chevron submit. */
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
		inline-size: 8.25rem; /* 132px */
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
		min-inline-size: 0;
		padding: 0;
		background: transparent;
		border: 0;
		outline: 0;
		color: var(--bone-100);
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
	.jump-input:focus,
	.jump-input:focus-visible {
		outline: 0;
		box-shadow: none;
	}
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
	.ep-jump-pill:has(.jump-input:not(:placeholder-shown)) .ep-jump-go:not(:disabled) {
		color: var(--accent);
	}

	/* Prev/next chevrons — small bordered chips with weighted SVG
	   arrows. Hover lifts to accent + halo; chevron slides in its
	   pointing direction. */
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

	/* Horizontal scrolling episode strip — single row that slides
	   sideways. Each card is a fixed width so the row reads as a
	   strip of tiles, not a wrap-grid. Snap-stop on each card so
	   a flick lands cleanly. */
	/* Single fluid row: five cards a page, plus a column for each recap
	   beside them (`--ep-columns`, from stripColumns), so the count is
	   fixed regardless of viewport and nothing wraps; cards shrink/grow
	   with the container so all always fit. Block padding gives
	   breathing room so the active card's accent ring isn't shaved. */
	.ep-row {
		list-style: none;
		margin: 0;
		/* Zero ALL padding (the user agent's default
		   `padding-inline-start: 40px` on <ol> was pushing the first
		   card right while the last sat flush with the row's right
		   edge). Block-axis padding is restored selectively below
		   for the active card's accent ring + hover lift. */
		padding: var(--space-2) 0;
		display: grid;
		grid-template-columns: repeat(var(--ep-columns, 5), 1fr);
		gap: var(--space-3);
	}
	.ep-row > li {
		display: block;
		min-inline-size: 0;
	}

	/* Spotlight after a Jump-to-ep submit — same vocabulary as the
	   detail page. Targeted card pulses an accent ring; sibling
	   cards dim to 0.35 with asymmetric timing (fast dim-in, slow
	   restore-out) so the spotlight engages decisively and unwinds
	   gracefully as the highlight ends. Reduced-motion users see a
	   static accent ring with no dim. The dim sets only the opacity's
	   duration, which the card's own list reads, rather than a list of
	   its own: a transition list is replaced whole, and a dimmed card
	   keeps easing its hover lift. */
	.ep-row:has(li.ep-highlight) > li:not(.ep-highlight) .ep-card {
		opacity: 0.35;
		--spotlight-fade: 0.4s;
	}
	.ep-row > li.ep-highlight .ep-card-thumb {
		box-shadow:
			0 0 0 2px var(--accent),
			0 14px 36px -6px color-mix(in oklab, var(--accent) 55%, transparent);
		animation: ep-jump-pulse 1.6s var(--ease-out-soft) 2;
	}
	@keyframes ep-jump-pulse {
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
		.ep-row:has(li.ep-highlight) > li:not(.ep-highlight) .ep-card {
			opacity: 1;
		}
	}

	.ep-list-empty {
		margin: 0;
		padding: var(--space-4);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-300);
		text-align: center;
		border: 1px dashed var(--ink-300);
		border-radius: var(--radius-card);
	}

	/* Modern episode card — chunky 16:9 thumb with the ep number +
	   title floated on top under a top→bottom fade so they stay
	   readable on bright frames. Hover lifts the card and reveals
	   an accent-tinted play glyph; active card gets an accent ring
	   and a "Now playing" pill. */
	.ep-card {
		position: relative;
		display: block;
		padding: 0;
		inline-size: 100%;
		border: 0;
		border-radius: var(--radius-card);
		background: transparent;
		color: inherit;
		text-align: start;
		cursor: pointer;
		isolation: isolate;
		/* The opacity is the spotlight's slow restore-out, and its fast
		   dim-in while the spotlight's rule (above) sets the duration. It
		   lives in this one list because a transition list is replaced
		   whole: a second one for the card would drop it. */
		transition:
			transform var(--dur-fast) var(--ease-out-soft),
			opacity var(--spotlight-fade, 1.4s) var(--ease-out-soft);
	}
	.ep-card:hover:not(:disabled) {
		transform: translateY(-2px);
	}
	/* Half opacity through a filter, not `opacity`: the card's
	   opacity carries the spotlight's slow fade back, while a card
	   that a switch in flight disables greys and comes back at once. */
	.ep-card:disabled {
		filter: opacity(0.5);
		cursor: not-allowed;
	}
	.ep-card-thumb {
		position: relative;
		display: block;
		aspect-ratio: 16 / 9;
		background: linear-gradient(
			135deg,
			var(--ink-100),
			color-mix(in oklab, var(--accent) 14%, var(--ink-100))
		);
		border-radius: 12px;
		overflow: hidden;
		box-shadow:
			0 1px 2px rgb(0 0 0 / 0.45),
			inset 0 0 0 1px color-mix(in oklab, var(--ink-300) 80%, transparent);
		transition:
			box-shadow var(--dur-med) var(--ease-out-soft),
			transform var(--dur-fast) var(--ease-out-soft);
	}
	.ep-card:hover:not(:disabled) .ep-card-thumb {
		box-shadow:
			0 12px 28px -6px color-mix(in oklab, var(--accent) 28%, transparent),
			0 4px 10px -4px rgb(0 0 0 / 0.45),
			inset 0 0 0 1px color-mix(in oklab, var(--accent) 80%, var(--bone-300));
	}
	.ep-card-current .ep-card-thumb {
		box-shadow:
			0 0 0 2px var(--accent),
			0 14px 36px -6px color-mix(in oklab, var(--accent) 55%, transparent);
	}
	/* A card the keyboard focused carries the app's ring: the current or
	   jumped-to card's thumb keeps its glow and drops its own accent
	   ring, a second one around the same tile. The jump's two pulses
	   are that ring again, and an animation outranks this rule, so a
	   card focused while it is highlighted does not run them. */
	.ep-card-current:focus-visible .ep-card-thumb,
	.ep-row > li.ep-highlight .ep-card:focus-visible .ep-card-thumb {
		box-shadow: 0 14px 36px -6px color-mix(in oklab, var(--accent) 55%, transparent);
		animation: none;
	}
	.ep-card-thumb img {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		filter: brightness(0.92);
		/* Opacity: the fade in on load (.img-fade, tokens.css). */
		transition:
			transform var(--dur-med) var(--ease-out-soft),
			filter var(--dur-med) var(--ease-out-soft),
			opacity var(--dur-med) var(--ease-out-soft);
	}
	.ep-card:hover:not(:disabled) .ep-card-thumb img {
		transform: scale(1.04);
		filter: brightness(1);
	}
	.ep-card-thumb-placeholder {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		font-family: var(--font-body);
		font-size: var(--type-display-m);
		font-weight: 600;
		font-variant-numeric: tabular-nums lining-nums;
		color: var(--bone-300);
	}

	/* Unaired cards (and cards of a show the provider does not carry):
	   the same greyed treatment as the detail page's grid. An unaired
	   card stays clickable — the schedule is cached, so a click checks
	   it again — and keeps the pointer; a delisted one is disabled and
	   keeps the default cursor. */
	.ep-card-unaired {
		cursor: default;
	}
	.ep-card-unaired:not(:disabled) {
		cursor: pointer;
	}
	.ep-card-unaired .ep-card-thumb-play {
		display: none;
	}
	/* Aired, but above the provider's last reported count. Dimmed like an
	   unaired card, but it keeps the pointer and the play icon: the
	   click re-asks the provider and, when the count has caught up, plays
	   the episode. Hiding the icon would advertise the opposite. */
	.ep-card-recheck {
		cursor: pointer;
	}
	/* Both stay clickable, so their words stay readable: the picture
	   dims and the title steps down a tier, where fading the whole card
	   took the title to 4.0:1 and the number line to 2.6:1. A disabled
	   card (a delisted show, a switch in flight) keeps fading whole
	   through `.ep-card:disabled`, so these rules leave it alone. Hover
	   lifts the brightness as on any card but keeps the desaturation. */
	.ep-card-unaired:not(:disabled) .ep-card-thumb img,
	.ep-card-recheck:not(:disabled) .ep-card-thumb img {
		opacity: 0.45;
		filter: brightness(0.92) saturate(0.35);
	}
	.ep-card-unaired:not(:disabled):hover .ep-card-thumb img,
	.ep-card-recheck:not(:disabled):hover .ep-card-thumb img {
		filter: brightness(1) saturate(0.35);
	}
	.ep-card-unaired:not(:disabled) .ep-card-foot-title,
	.ep-card-recheck:not(:disabled) .ep-card-foot-title {
		color: var(--bone-300);
	}
	/* The thumb loses its accent warmth, and a placeholder's words step
	   down to the faintest tier, which still clears AA on ink-100
	   (5.4:1). */
	.ep-card-unaired:not(:disabled) .ep-card-thumb,
	.ep-card-recheck:not(:disabled) .ep-card-thumb {
		background: var(--ink-100);
	}
	.ep-card-unaired:not(:disabled) .ep-card-thumb-placeholder,
	.ep-card-recheck:not(:disabled) .ep-card-thumb-placeholder {
		color: var(--bone-400);
	}
	/* Center-of-thumb airs label replaces the display-size number.
	   Smaller than the detail grid's — these cards are ~1/5 row. */
	.ep-card-airs {
		font-size: 0.85rem;
		letter-spacing: 0.03em;
		line-height: 1.3;
		text-align: center;
		padding-inline: 0.5rem;
		text-wrap: balance;
		font-variant-numeric: normal;
	}

	/* Card foot — sits BELOW the 16:9 thumb. EP number + duration on
	   one row (mono, dense), short title clamped to 2 lines below. No
	   description, no large metadata — the row's job is "what is the
	   next/nearby episode", not "browse the catalogue". */
	.ep-card-foot {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: var(--space-2) var(--space-2) 0;
	}
	.ep-card-foot-row {
		/* A card is narrow at the smallest window (five to a row): the
		   number keeps its line, and the length or the words beside it
		   move under it and wrap between words when they do not fit,
		   inside the card. */
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: var(--space-2);
		row-gap: 0;
		min-inline-size: 0;
		font-family: var(--font-body);
		font-size: var(--type-micro);
		font-weight: 600;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.ep-card-foot-num {
		font-variant-numeric: tabular-nums lining-nums;
		white-space: nowrap;
	}
	/* The dot before the length or the words, drawn with them so it
	   moves under the number with them; not read out. */
	.ep-card-foot-len::before {
		content: '·' / '';
		margin-inline-end: var(--space-2);
		font-family: var(--font-body);
		color: color-mix(in oklab, var(--bone-100) 24%, transparent);
	}
	.ep-card-foot-len {
		min-inline-size: 0;
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		letter-spacing: 0;
		text-transform: none;
	}
	/* An episode that cannot be played right now says so in one word,
	   the full sentence in the card's tooltip. At the smallest window a
	   card is about 81px wide: the word is set in the body face, the
	   narrower, so "Indisponível" fits whole, and without the dot, which
	   with it would wrap off on its own. */
	.ep-card-held {
		font-family: var(--font-body);
	}
	.ep-card-held::before {
		content: none;
	}
	.ep-card-foot-title {
		font-family: var(--font-body);
		font-size: 0.875rem; /* 14px */
		font-weight: 500;
		line-height: 1.3;
		color: var(--bone-100);
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
	}
	.ep-card-current .ep-card-foot-num {
		color: var(--accent);
	}

	/* Play glyph — fades in on hover, bottom-right of thumb */
	.ep-card-thumb-play {
		position: absolute;
		inset-block-end: var(--space-2);
		inset-inline-end: var(--space-2);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 2.4rem;
		block-size: 2.4rem;
		border-radius: var(--radius-pill);
		background: color-mix(in oklab, var(--accent) 80%, var(--ink-000));
		color: var(--bone-100);
		opacity: 0;
		transform: scale(0.78);
		transition:
			opacity var(--dur-fast) var(--ease-out-soft),
			transform var(--dur-fast) var(--ease-out-elastic);
		box-shadow: 0 4px 12px -2px color-mix(in oklab, var(--accent) 50%, transparent);
	}
	.ep-card:hover:not(:disabled) .ep-card-thumb-play {
		opacity: 1;
		transform: scale(1);
	}
	/* The playing card has its flag where the glyph would come up, and
	   at a small window the two would sit one on the other. It is
	   playing already: it offers no glyph, not even as a card that
	   re-asks the provider (`.ep-card-recheck`), which keeps one
	   anywhere else in the row. */
	.ep-card-current .ep-card-thumb-play {
		display: none;
	}

	/* "Now playing" on the playing episode's thumbnail, at its top and
	   inline end: a pill with a "live" dot and the words where the
	   words fit on one line, and the dot alone, in a round pill, where
	   they do not. The thumbnail is a fifth of the column under the
	   player, 97px at the smallest window, and the words are as long
	   as the locale and the face make them ("EN REPRODUCCIÓN"
	   is a third longer than "NOW PLAYING"), so which of the two
	   shows is decided by the words' own width, not by a width written
	   here.

	   The flag is a strip across the thumbnail, one pill tall, that
	   lays its items out in a wrapping row and shows its first line
	   only. Its first item is an empty one, so the words' pill, which
	   never shrinks, moves to a second line the moment it is wider
	   than the strip, and there it is clipped away whole. The round
	   pill sits where the words' pill ends, under it: covered while
	   the words are on the first line, and all there is to see once
	   they are not.

	   The dot pulses, and the words' pill breathes a ring of the
	   accent, so the card reads as playing and not as labelled. The
	   round pill has no ring of its own: under the words' pill it
	   would double theirs where the two end. The glow under them is
	   the strip's, drawn once from whatever shows. All of it stops
	   under reduced motion. */
	.ep-card-thumb-flag {
		--flag-size: 1.625rem;
		position: absolute;
		inset-block-start: var(--space-2);
		inset-inline: var(--space-2);
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		/* The second line starts well clear of the margin the clip
		   leaves for the ring. */
		row-gap: var(--space-8);
		block-size: var(--flag-size);
		overflow: clip;
		overflow-clip-margin: var(--space-2);
		font-family: var(--font-body);
		font-size: var(--type-micro);
		font-weight: 600;
		line-height: 1;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-100);
		filter: drop-shadow(0 4px 7px color-mix(in oklab, var(--accent) 50%, transparent))
			drop-shadow(0 1px 1px rgb(0 0 0 / 0.4));
	}
	/* The empty first item: with it on the line, a pill that does not
	   fit is not the line's first item, and wraps. */
	.ep-card-thumb-flag::before {
		content: '';
	}
	.ep-card-thumb-flag-words,
	.ep-card-thumb-flag-dot {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		block-size: var(--flag-size);
		border-radius: var(--radius-pill);
		background: linear-gradient(
			135deg,
			var(--accent),
			color-mix(in oklab, var(--accent) 70%, var(--ink-000))
		);
	}
	.ep-card-thumb-flag-words {
		/* Above the round pill, which it covers. */
		position: relative;
		flex: none;
		animation: now-playing-breathe 2.4s var(--ease-in-out) infinite;
		gap: 6px;
		padding-inline: 8px 10px;
		white-space: nowrap;
	}
	.ep-card-thumb-flag-dot {
		position: absolute;
		inset-block-start: 0;
		inset-inline-end: 0;
		inline-size: var(--flag-size);
	}
	.ep-card-thumb-flag-words::before,
	.ep-card-thumb-flag-dot::before {
		content: '';
		display: inline-block;
		inline-size: 7px;
		block-size: 7px;
		border-radius: 50%;
		background: var(--bone-100);
		flex: 0 0 auto;
		animation: now-playing-pulse 1.4s var(--ease-in-out) infinite;
	}
	@keyframes now-playing-pulse {
		0%,
		100% {
			opacity: 0.55;
			transform: scale(0.9);
		}
		50% {
			opacity: 1;
			transform: scale(1.15);
		}
	}
	@keyframes now-playing-breathe {
		0%,
		100% {
			box-shadow: 0 0 0 0 color-mix(in oklab, var(--accent) 60%, transparent);
		}
		50% {
			box-shadow: 0 0 0 6px color-mix(in oklab, var(--accent) 0%, transparent);
		}
	}
	/* A forced-colours theme (a Windows contrast theme) drops each
	   pill's fill, which would leave the round one a bare dot on the
	   picture. There a pill is drawn in the theme's own colours, with
	   an edge, and without the accent's glow and ring. */
	@media (forced-colors: active) {
		.ep-card-thumb-flag {
			filter: none;
		}
		.ep-card-thumb-flag-words,
		.ep-card-thumb-flag-dot {
			forced-color-adjust: none;
			border: 1px solid CanvasText;
			background: Canvas;
			color: CanvasText;
		}
		.ep-card-thumb-flag-words {
			animation: none;
		}
		.ep-card-thumb-flag-words::before,
		.ep-card-thumb-flag-dot::before {
			background: Highlight;
		}
	}
	/* Heard, not seen: the load tip's and the audio note's announcements. */
	.load-tip-said,
	.dub-slip-said {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.pc-volume-fill,
		.pc-scrubber-fill {
			forced-color-adjust: none;
			background: Highlight;
		}
		.pc-volume-thumb,
		.pc-scrubber-thumb {
			forced-color-adjust: none;
			background: CanvasText;
			/* The timeline's thumb rests on a shadow, which the opt-out
			   would bring back. */
			box-shadow: none;
		}
	}
</style>
