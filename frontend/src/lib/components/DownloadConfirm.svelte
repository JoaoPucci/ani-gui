<!--
  DownloadConfirm — modal that confirms a download before kicking it
  off. Shows the episode being saved + the destination directory,
  with a Browse… button that opens the OS folder picker (via the
  Electron preload bridge). Confirm starts the download via
  `startDownload` and closes; Cancel closes without doing anything.

  The default destination comes from the backend's `download_dir()`
  resolver — XDG_DOWNLOAD_DIR/ani-gui or HOME/Downloads/ani-gui — and
  is editable inline before confirming.
-->
<script lang="ts">
	import { flushSync, onDestroy, tick, untrack } from 'svelte';
	import { followPending } from '$lib/download/pending-range';
	import { startDownload } from '$lib/download/start';
	import { startPress, type StartNotice } from '$lib/download/start-press';
	import { modal } from './modal-layer';
	import { downloadQualityLabel } from '$lib/download/download-quality';
	import { knownRange, RANGE_FALLBACK_CAP } from '$lib/download/default-range';
	import { allOffReason, namesNothingYet } from '$lib/download/count-wait';
	import { episodeChoice, opensOn, type EpisodeMode } from '$lib/download/episode-choice';
	import { folderFollower } from '$lib/download/folder-fill';
	import { rangeSeed, seedLook } from '$lib/download/range-seed';
	import { selectSettled, writeRange } from '$lib/download/written-field';
	import {
		inputsInvalid,
		rangeError as rangeErrorFor,
		waitsOnCount
	} from '$lib/download/range-error';
	import { startedDownload } from '$lib/download/build-args';
	import { audioLabel, downloadedAudio, inOtherAudio } from '$lib/download/audio-label';
	import type { DownloadArgs } from '$lib/api';
	import { m } from '$lib/paraglide/messages';
	import { settleOnThrow } from '$lib/settle-on-throw';
	import type { SettingsWait } from '$lib/play/settings-press';

	interface Props {
		open: boolean;
		args: DownloadArgs | null;
		/** The show is one video: a failed download names no episode. */
		single?: boolean;
		defaultDir: string;
		/** The last episode the page offers ($lib/download/download-top),
		 *  which overrides args.episode_count for "All" and Range's upper
		 *  bound: a season on air has fewer out than it announces. Null when
		 *  nothing counts the show. */
		availableEpisodes?: number | null;
		/** Whether to offer the "This episode" segment. The /play page
		 *  passes true (the playing episode is the obvious default);
		 *  the detail page passes false — there's no current episode
		 *  there, so Range with equal start/end covers the single-ep
		 *  case. When false it opens on All, or on Range while no
		 *  count is known. */
		showThisEpisode?: boolean;
		/** On the player: "This episode" downloads the video playing, whose
		 *  episodes these are when it holds more than one ("1–2",
		 *  $lib/play/playing-unit). */
		thisRange?: string | null;
		/** The audio that video plays in. The other one for an episode that
		 *  fell back to the subtitles, while All and Range stay in the
		 *  audio of `args`: the dialog and the downloads panel then name
		 *  it. */
		thisAudio?: 'sub' | 'dub' | null;
		/** The captions choice remembered for the show in an audio
		 *  (`storedCaption` in `$lib/play/caption-choice.ts`), which a
		 *  download in the other audio than that of `args` names in place
		 *  of theirs. */
		captionIn?: (audio: 'sub' | 'dub') => string | undefined;
		/** The episodes the dialog may offer are being checked: the page's
		 *  first check of the show, on the player, which offers its download
		 *  before that is in, or the check of an audio its late Settings
		 *  turned it to.
		 *  All and Range then name no count, Range's inputs hold nothing
		 *  and take nothing, and Start download waits, as while Range's
		 *  own opening range is out; the count that check brings could
		 *  take back one named before it. Once it is in, Range asks afresh,
		 *  unless the dialog opened on Range by itself and the count it
		 *  brings turns it to All. A range the viewer typed is theirs: it
		 *  stays in the inputs, which go on taking it, only Start download
		 *  waits, and the count the check brings is what can refuse it. */
		countPending?: boolean;
		/** Something that may bring the show's count is still out: the check
		 *  of its episodes, a source still being read behind that check's
		 *  answer, or, while nothing counts the show, Kitsu's list.
		 *  While no count is known the dialog says it is checking, rather
		 *  than that there is none, and All waits for it. A range past the
		 *  last episode known, or past the fallback cap, waits for it too.
		 *  Everything else goes on as it is. */
		countAwaited?: boolean;
		/** What would count the show could not be read
		 *  ($lib/download/count-wait `countUnread`): the check of its
		 *  episodes failed, gave no verdict, or was out for longer than the
		 *  page waits ($lib/download/check-wait), or Kitsu's list was not
		 *  read. With no count known, All then says it could not be checked,
		 *  rather than that it is off for the show. */
		countUnchecked?: boolean;
		/** Set once the sources are all in and none has the show in the
		 *  audio of `args`: what the dialog says of it
		 *  ($lib/download/none-here). All and Range then start nothing,
		 *  whatever total the show announces: All is off, and Range's inputs
		 *  hold nothing and take nothing, but for a range the viewer typed,
		 *  which stays. "This episode" goes on as it is. */
		noneHere?: string | null;
		/** What a press of Start download waits for, null when nothing is
		 *  out ($lib/download/start-wait). `counted` says the press goes by
		 *  the listing. `args` and `availableEpisodes` are read once it is
		 *  in. */
		waitToStart?: (counted: boolean) => Promise<SettingsWait> | null;
		/** What takes focus as the dialog closes when what opened it is no
		 *  longer on the page. */
		returnFocus?: () => HTMLElement | null;
		onClose: () => void;
	}
	let {
		open = $bindable(),
		args,
		single = false,
		defaultDir,
		availableEpisodes = null,
		showThisEpisode = true,
		thisRange = null,
		thisAudio = null,
		captionIn,
		countPending = false,
		countAwaited = false,
		countUnchecked = false,
		noneHere = null,
		waitToStart,
		returnFocus,
		onClose
	}: Props = $props();

	// Effective max — what "All" actually targets and what Range
	// inputs clamp to. Falls back to the announced count when we
	// don't have a tighter bound.
	const maxEpisode = $derived(
		noneHere === null ? (availableEpisodes ?? args?.episode_count ?? null) : null
	);
	// Range has nothing to offer: the episodes are being checked, or there
	// are none.
	const rangeHeld = $derived(countPending || noneHere !== null);
	const announcedEpisode = $derived(args?.episode_count ?? null);
	const hasGap = $derived(
		availableEpisodes != null && announcedEpisode != null && availableEpisodes < announcedEpisode
	);
	// Why All is off, while no count is known ($lib/download/count-wait).
	const ALL_OFF_WORDS = {
		checking: m.download_range_checking,
		unchecked: m.download_range_unchecked,
		uncounted: m.download_disabled_all_tooltip
	};
	const allOffWhy = $derived(
		noneHere ?? ALL_OFF_WORDS[allOffReason({ countPending, countAwaited, countUnchecked })]()
	);
	// The episode the dialog opened from.
	const clickedEp = $derived.by(() => {
		const episode = args ? Number.parseInt(args.episode, 10) : 1;
		return Number.isFinite(episode) && episode > 0 ? episode : 1;
	});
	// Range upper bound. When the episode count is unknown (Kitsu
	// gap, ova, currently-airing without count), cap at 10 so a
	// stray "200" in the To input can't kick off a runaway loop. The
	// episode the dialog opened from is never past it.
	const rangeMax = $derived(maxEpisode ?? Math.max(RANGE_FALLBACK_CAP, clickedEp));

	// Range's opening range, asked for as the dialog enters Range and
	// written once it lands, or the whole listed range when it could not
	// be asked, unless the viewer typed meanwhile or the dialog left Range
	// ($lib/download/range-seed). While it is asked for the inputs hold
	// nothing and Start download waits: a range shown then could be taken
	// back by the answer.
	const seed = rangeSeed({
		// No answer is written while the episodes offered are being checked:
		// Range asks once they are in, if there are any.
		inRange: () => mode === 'range' && !rangeHeld,
		// Written into fields the viewer may already be in
		// ($lib/download/written-field).
		apply: (range) =>
			writeRange(
				() => {
					startEp = range.start;
					endEp = range.end;
				},
				{
					flush: flushSync,
					fields: [fromField, toField],
					focused: () => document.activeElement
				}
			),
		// The whole listed range, for an ask that could not be answered.
		opening: knownRange,
		// What each state draws ($lib/download/range-seed `seedLook`).
		state: (s) => {
			const look = seedLook(s);
			rangeTyped = false;
			rangeAsking = look.asking;
			rangeUnchecked = look.unchecked;
			if (look.clears) {
				startEp = null;
				endEp = null;
			}
		}
	});

	/** Range holds nothing, and asks for nothing. */
	function letGo() {
		seed.drop();
		startEp = null;
		endEp = null;
	}
	/** The dialog enters Range: it asks for the opening range, or holds
	 *  nothing while the episodes offered are being checked. An
	 *  answer asked for then would never be written; Range asks once they
	 *  are in. */
	function enterRange() {
		if (rangeHeld) letGo();
		else seed.ask(maxEpisode);
	}

	let dir = $state('');
	// The folder field, while drawn.
	let dirField = $state<HTMLInputElement | null>(null);
	// Start download was pressed, and waits (`waitToStart`).
	let starting = $state(false);
	// Why the last press started nothing, if it said so
	// ($lib/download/start-press).
	let notice = $state<StartNotice | null>(null);
	// Mode picker — three explicit choices instead of asking the user
	// to derive "I want all episodes" from typing 1..N into From/To.
	// "this" defaults to args.episode (the episode the user clicked
	// from); "range" surfaces From/To inputs; "all" expands 1..episode_count.
	let mode = $state<EpisodeMode>('this');
	// Null while empty: an input the viewer cleared (as Svelte binds an
	// empty number input), or the opening range still being asked for.
	// Read as numbers, null is 0, as it always was here.
	let startEp = $state<number | null>(1);
	let endEp = $state<number | null>(1);
	// Range's From and To fields, while drawn.
	let fromField = $state<HTMLInputElement | null>(null);
	let toField = $state<HTMLInputElement | null>(null);
	// Whether Range's opening range is out, and whether the last one could
	// not be asked and the whole listed range was written instead.
	let rangeAsking = $state(false);
	let rangeUnchecked = $state(false);
	// Whether the range in the inputs is one the viewer typed.
	let rangeTyped = $state(false);
	// What the viewer pressed ($lib/download/episode-choice).
	const choice = episodeChoice();
	function press(pressed: EpisodeMode) {
		if (!choice.press(pressed, maxEpisode)) return;
		// Entering Range from another mode asks for the range it opens on.
		// Pressed again while already in it, the inputs keep what they hold.
		if (pressed === 'range' && mode !== 'range') enterRange();
		mode = pressed;
	}
	function onRangeTyped() {
		seed.typed();
		rangeTyped = seed.typedHeld();
	}

	// The folder the dialog holds ($lib/download/folder-fill), on its own:
	// the pages read the default once and may hand it after the dialog
	// opened, and that moves neither the choice of episodes nor Range's
	// question.
	// A folder handed late lands where the viewer may already be
	// ($lib/download/written-field).
	const fillFolder = folderFollower();
	$effect(() => {
		const [isOpen, handed] = [open, args?.download_dir || defaultDir];
		untrack(() => {
			const fill = fillFolder(isOpen, handed, dir);
			dir = fill.folder;
			if (fill.late) {
				void selectSettled(tick, {
					fields: [dirField],
					focused: () => document.activeElement
				});
			}
		});
	});
	// What it opens on, made again when a count comes or goes.
	const openingMode = $derived(opensOn({ showThisEpisode, maxEpisode, single }));
	$effect(() => {
		if (open) {
			// IMPORTANT: never *read* a piece of $state inside this
			// effect after writing to it elsewhere — any read makes it
			// a reactive dep, and the user clicking Range/All would
			// immediately retrigger this effect and snap state back to
			// the modal-open defaults (i.e. the picker locks on This).
			// Compute every initial value into a local before writing. The
			// audio and quality of `args` are not among them: the Settings
			// landing late change those, and that alone moves no choice made
			// here.
			const openedFrom = clickedEp;
			const desiredMode = openingMode;
			// A count, the Settings landing late or the check they send take
			// the viewer out of no Range they pressed or typed in. One the
			// dialog opened on by itself, for want of a count, is All's once
			// a count is known.
			if (choice.keepsRange(seed.typedHeld())) return;
			startEp = openedFrom;
			endEp = openedFrom;
			mode = desiredMode;
			// Starting directly in Range (detail page, count unknown):
			// seed with the backend's opening range (the whole listed range
			// when it cannot be asked) so the user lands on a useful default
			// rather than clicked-ep..clicked-ep.
			if (desiredMode === 'range') untrack(enterRange);
		} else {
			// Closed: an opening range still out answers to nothing.
			seed.drop();
			choice.closed();
			untrack(startNow.drop);
		}
	});
	// Out of Range, an opening range still out answers to nothing: it is
	// written only in Range, and every way back into Range asks afresh.
	$effect(() => {
		if (mode !== 'range') seed.drop();
	});
	// The episodes offered being checked (`countPending`): Range
	// lets go of what it holds, and asks afresh once they are in. It asks
	// afresh for a count that moves with no check out too. A range the
	// viewer typed is left as it is ($lib/download/pending-range).
	const onPending = followPending(false, {
		ask: () => seed.ask(maxEpisode),
		letGo
	});
	$effect(() => {
		const [held, count] = [rangeHeld, maxEpisode];
		untrack(() => onPending(held, open && mode === 'range' && !seed.typedHeld(), count));
	});
	onDestroy(() => seed.drop());

	// The audio downloaded, named where it is not the one chosen
	// ($lib/download/audio-label).
	const downloadAudio = $derived(downloadedAudio(mode, thisAudio, args));
	const otherAudio = $derived(inOtherAudio(downloadAudio, args));

	// The modal hands focus back to what opened it as it goes; what was
	// drawn anew meanwhile left it on nothing.
	let wasOpen = false;
	$effect(() => {
		const closed = wasOpen && !open;
		wasOpen = open;
		if (closed && document.activeElement === document.body) returnFocus?.()?.focus();
	});

	const episodeArg = $derived.by(() => {
		if (mode === 'this') return args ? args.episode : '1';
		if (mode === 'all') {
			return `1-${Math.max(1, maxEpisode ?? 1)}`;
		}
		// range — clamp end to the rangeMax so the unknown-count case
		// can't ask the provider for episodes 1-200.
		const s = Math.max(1, Math.floor(Number(startEp)));
		const eRaw = Math.floor(Number(endEp));
		const e = Math.max(s, Math.min(rangeMax, eRaw));
		return s === e ? String(s) : `${s}-${e}`;
	});
	const rangeCount = $derived.by(() => {
		if (mode === 'this') return 1;
		if (mode === 'all') return Math.max(1, maxEpisode ?? 1);
		return Math.max(1, Math.floor(Number(endEp)) - Math.floor(Number(startEp)) + 1);
	});

	// Range validation lives in $lib/download/range-error: null when
	// valid, the inline error row's message when not. A range still being
	// asked for is neither: it is not shown yet, nor is anything else the
	// dialog would name before it is known ($lib/download/count-wait).
	const asking = $derived(
		namesNothingYet({ mode, countPending, countAwaited, rangeAsking, maxEpisode })
	);
	// Range with an input empty names no range: neither the eyebrow nor
	// the hint counts one, and the error row says what is missing.
	const rangeWhole = $derived(startEp !== null && endEp !== null);
	const rangeInput = $derived({ mode, startEp, endEp, rangeMax, maxEpisode });
	// A range past the last episode known, or the fallback cap, while the
	// count is still awaited: the count can make it right, so the dialog
	// says it is checking and Start download waits, rather than name an
	// end of the show it can take back.
	const pastCap = $derived(countAwaited && !asking && waitsOnCount(rangeInput));
	const waiting = $derived(asking || pastCap);
	const rangeError = $derived(waiting || noneHere !== null ? null : rangeErrorFor(rangeInput));
	// What no source has: the episodes past this one, or, for a show of
	// one video on its own page, the video itself. The player is playing
	// it, whatever the listing says of the audio.
	const noneOfIt = $derived(noneHere !== null && single && !showThisEpisode);
	const startsNothing = $derived(noneHere !== null && (mode !== 'this' || noneOfIt));
	// All chosen for a count the show no longer has: there is no last
	// episode to name, the hint points to Range, and nothing starts.
	const allUncounted = $derived(mode === 'all' && !maxEpisode);
	// Which inputs are marked wrong ($lib/download/range-error).
	const invalid = $derived(inputsInvalid({ ...rangeInput, waiting, none: startsNothing }));
	const startInvalid = $derived(invalid.start);
	const endInvalid = $derived(invalid.end);

	// The picker is the desktop shell's, over IPC: a call that fails is
	// logged, and the folder is left as it was.
	const browse = () => settleOnThrow('download: the folder picker could not open', pickFolder);
	async function pickFolder() {
		const picker = typeof window !== 'undefined' ? window.aniGui?.pickDirectory : null;
		if (!picker) return; // dev-mode browser without preload — leave dir as-is
		const picked = await picker({
			title: m.download_browse_dialog_title(),
			defaultPath: dir
		});
		if (picked) dir = picked;
	}

	// A press of Start download, and what it waits for.
	const startNow = startPress({
		choice: () => ({
			mode,
			episode: episodeArg,
			typed: rangeTyped,
			maxEpisode,
			refused: rangeError !== null,
			none: startsNothing
		}),
		wait: (counted) => waitToStart?.(counted) ?? null,
		hold: (busy) => (starting = busy),
		said: (said) => (notice = said),
		start: (episode) => {
			// The wait can bring word that the show is not there in this
			// audio: the dialog says so, and the press starts nothing and
			// says nothing more (`none`). A check still out once the wait is
			// over is not waited for again: the press goes by the count
			// known ($lib/download/start-press).
			if (!args || startsNothing) return;
			// The episode is either "5" or "5-12" — the backend accepts
			// both and loops a range sequentially.
			// Only This episode is in the other audio: `thisAudio`'s
			// ($lib/download/build-args `startedDownload`).
			startDownload(
				startedDownload(args, {
					episode,
					dir,
					audio: downloadAudio,
					thisAudio,
					captionIn,
					single
				})
			);
			open = false;
			onClose();
		}
	});

	function close() {
		startNow.drop();
		open = false;
		onClose();
	}

	function confirm() {
		if (!args || !dir.trim() || waiting || startsNothing || allUncounted) return;
		return settleOnThrow('download: Start download could not go on', startNow.press, startNow.drop);
	}
</script>

{#if open && args}
	<!-- Backdrop. A modal ($lib/components/modal-layer): its first
	     control takes focus, Tab stays inside it, the page behind it is
	     inert, Escape closes it, and focus goes back to what opened it.
	     Click on backdrop dismisses. -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		class="dl-backdrop"
		onclick={close}
		use:modal={{ onEscape: close }}
		role="dialog"
		aria-modal="true"
		aria-labelledby="dl-confirm-title"
		tabindex="-1"
	>
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div class="dl-card" onclick={(e) => e.stopPropagation()}>
			<header class="dl-head">
				<!-- Eyebrow is purely a label here. The earlier "episode N"
				     value made the modal read as fixed-on-one-episode even
				     though the body's From/To inputs let the user pick a
				     range; the body's hint line surfaces the live count
				     and is the source of truth. -->
				<p class="dl-eyebrow">
					<span class="dl-eyebrow-key">{m.download_eyebrow_key()}</span>
					<!-- A show of one video: "Download" alone, naming no episode. -->
					{#if !single}
						<span class="dl-eyebrow-rule" aria-hidden="true"></span>
						<span class="dl-eyebrow-value">
							{mode === 'this'
								? thisRange
									? m.download_eyebrow_value_this_range({ range: thisRange })
									: m.download_eyebrow_value_this({ episode: args.episode })
								: asking
									? m.download_range_checking()
									: mode === 'all'
										? startsNothing
											? m.download_mode_all()
											: m.download_eyebrow_value_all({ count: maxEpisode ?? '?' })
										: !rangeWhole
											? m.download_mode_range()
											: m.download_eyebrow_value_range({
													start: Math.floor(Number(startEp)),
													end: Math.floor(Number(endEp))
												})}
						</span>
					{/if}
					{#if otherAudio}
						<span class="dl-eyebrow-audio">{audioLabel(downloadAudio)}</span>
					{/if}
				</p>
				<h2 id="dl-confirm-title" class="dl-title">{args.title}</h2>
			</header>

			<!-- Held as it was pressed while Start download waits. -->
			<div class="dl-body" inert={starting}>
				<!-- A show of one video has no episodes to choose: the dialog
				     downloads the video ($lib/download/episode-choice). -->
				{#if !single}
					<span class="dl-label">{m.download_label_episodes()}</span>
					<!-- Order varies by surface: /play has a clear "current"
				     episode so This → Range → All keeps the obvious
				     default first. The detail page has no current
				     referent and the user is more likely to grab the
				     whole season than to dial in a range, so put All
				     ahead of Range there. -->
					<div class="dl-mode" role="group" aria-label={m.download_label_episodes()}>
						{#if showThisEpisode}
							<button
								type="button"
								class="dl-mode-btn"
								class:active={mode === 'this'}
								aria-pressed={mode === 'this'}
								onclick={() => press('this')}
							>
								{m.download_mode_this_episode()}
								<span class="dl-mode-num">{args.episode}</span>
							</button>
							<button
								type="button"
								class="dl-mode-btn"
								class:active={mode === 'range'}
								aria-pressed={mode === 'range'}
								onclick={() => press('range')}
							>
								{m.download_mode_range()}
							</button>
							<!-- aria-disabled keeps the button hoverable so the
						     custom tooltip fires immediately on hover. The
						     wrapper carries the tooltip; native title is
						     dropped because Chromium delays it ~600ms. -->
							<span class="dl-mode-tip-wrap">
								<button
									type="button"
									class="dl-mode-btn"
									class:active={mode === 'all'}
									class:dl-mode-btn-disabled={!maxEpisode}
									aria-pressed={mode === 'all'}
									aria-disabled={!maxEpisode}
									onclick={() => press('all')}
								>
									{m.download_mode_all()}
									{#if maxEpisode && !countPending}
										<span class="dl-mode-num">{maxEpisode}</span>
									{/if}
								</button>
								{#if !maxEpisode}
									<span class="dl-tip" role="tooltip">{allOffWhy}</span>
								{/if}
							</span>
						{:else}
							<!-- aria-disabled keeps the button hoverable so the
						     custom tooltip fires immediately on hover. The
						     wrapper carries the tooltip; native title is
						     dropped because Chromium delays it ~600ms. -->
							<span class="dl-mode-tip-wrap">
								<button
									type="button"
									class="dl-mode-btn"
									class:active={mode === 'all'}
									class:dl-mode-btn-disabled={!maxEpisode}
									aria-pressed={mode === 'all'}
									aria-disabled={!maxEpisode}
									onclick={() => press('all')}
								>
									{m.download_mode_all()}
									{#if maxEpisode && !countPending}
										<span class="dl-mode-num">{maxEpisode}</span>
									{/if}
								</button>
								{#if !maxEpisode}
									<span class="dl-tip" role="tooltip">{allOffWhy}</span>
								{/if}
							</span>
							<button
								type="button"
								class="dl-mode-btn"
								class:active={mode === 'range'}
								aria-pressed={mode === 'range'}
								onclick={() => press('range')}
							>
								{m.download_mode_range()}
							</button>
						{/if}
					</div>

					{#if mode === 'range'}
						<div class="dl-row dl-row-eps" aria-busy={asking ? 'true' : undefined}>
							<input
								id="dl-start-ep"
								class="dl-input dl-input-num"
								class:dl-input-error={startInvalid}
								type="number"
								min="1"
								max={rangeMax}
								bind:value={startEp}
								bind:this={fromField}
								disabled={rangeHeld && !rangeTyped}
								oninput={onRangeTyped}
								aria-label={m.download_range_from_aria_label()}
								aria-invalid={startInvalid}
							/>
							<span class="dl-range-sep" aria-hidden="true">{m.download_range_separator()}</span>
							<input
								class="dl-input dl-input-num"
								class:dl-input-error={endInvalid}
								type="number"
								min={Math.floor(Number(startEp))}
								max={rangeMax}
								bind:value={endEp}
								bind:this={toField}
								disabled={rangeHeld && !rangeTyped}
								oninput={onRangeTyped}
								aria-label={m.download_range_to_aria_label()}
								aria-invalid={endInvalid}
							/>
							{#if rangeHeld}
								<!-- No count while the episodes offered are checked, nor for none. -->
							{:else if maxEpisode}
								<span class="dl-range-total">
									{m.download_range_of({ total: maxEpisode })}
									{#if hasGap && announcedEpisode != null}
										<span class="dl-range-faint"
											>{m.download_range_announced_suffix({ count: announcedEpisode })}</span
										>
									{/if}
								</span>
							{:else if countAwaited}
								<span class="dl-range-total">{m.download_range_checking()}</span>
							{:else}
								<span class="dl-range-total">
									{m.download_range_max_prefix({ max: rangeMax })}
									<span class="dl-range-faint">{m.download_range_unknown_suffix()}</span>
								</span>
							{/if}
						</div>
						{#if rangeError}
							<p class="dl-error" role="alert" aria-live="polite">{rangeError}</p>
						{/if}
					{/if}
				{/if}

				<p class="dl-hint">
					{#if single}
						{#if noneOfIt}
							<span role="status">{noneHere}</span>
						{:else}
							{m.download_hint_single()}
						{/if}
					{:else if mode === 'this'}
						{thisRange
							? m.download_hint_this_range({ range: thisRange })
							: m.download_hint_this({ episode: args.episode })}
					{:else if waiting}
						<span role="status">{m.download_range_checking()}</span>
					{:else if noneHere !== null}
						<span role="status">{noneHere}</span>
					{:else if mode === 'all'}
						{#if maxEpisode}
							{hasGap
								? m.download_hint_all_total_aired({ count: maxEpisode })
								: m.download_hint_all_total({
										count: maxEpisode
									})}{#if hasGap && announcedEpisode != null}{m.download_hint_all_gap_suffix({
									announced: announcedEpisode,
									available: maxEpisode
								})}{:else}{m.download_hint_all_nogap_suffix()}{/if}
						{:else}
							{m.download_hint_all_unknown()}
						{/if}
					{:else if !rangeWhole}
						<!-- The error row says what is missing. -->
					{:else if rangeUnchecked}
						<span role="status">{m.download_range_unchecked()}</span>
						· {m.download_hint_range({ count: rangeCount })}
					{:else}
						{m.download_hint_range({ count: rangeCount })}
					{/if}
				</p>

				<label class="dl-label" for="dl-dir-input">{m.download_label_directory()}</label>
				<div class="dl-row">
					<input
						id="dl-dir-input"
						class="dl-input"
						type="text"
						bind:value={dir}
						bind:this={dirField}
						spellcheck="false"
						autocomplete="off"
					/>
					<button type="button" class="dl-btn dl-btn-quiet" onclick={browse}>
						<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
							<path
								d="M3 7h6l2 2h10v10H3z"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
							/>
						</svg>
						<span>{m.download_button_browse()}</span>
					</button>
				</div>
				<p class="dl-hint">
					{m.download_hint_filename_prefix()}<code
						>{m.download_hint_filename_template({ title: args.title })}</code
					>{m.download_hint_filename_suffix()}
				</p>
				<!-- The quality is Settings' alone: named here, changed there. -->
				<p class="dl-hint">
					{m.download_hint_quality({ quality: downloadQualityLabel(args.quality ?? 'best') })}
				</p>
			</div>

			{#if notice}
				<p class="dl-error" role="alert">
					{notice === 'settings' ? m.settings_load_failed() : m.detail_ep_recheck_failed()}
				</p>
			{/if}
			<footer class="dl-foot">
				<button type="button" class="dl-btn dl-btn-quiet" onclick={close}>
					{m.download_button_cancel()}
				</button>
				<button
					type="button"
					class="dl-btn dl-btn-accent"
					onclick={confirm}
					disabled={waiting || startsNothing || allUncounted || !dir.trim() || rangeError !== null}
					aria-disabled={starting ? 'true' : undefined}
					aria-busy={starting || waiting ? 'true' : undefined}
				>
					{starting ? m.download_button_confirming() : m.download_button_confirm()}
				</button>
			</footer>
		</div>
	</div>
{/if}

<style>
	.dl-backdrop {
		position: fixed;
		inset: 0;
		background: color-mix(in oklab, var(--ink-000) 70%, transparent);
		backdrop-filter: blur(4px);
		display: grid;
		place-items: center;
		z-index: 100;
		animation: dl-fade var(--dur-fast) var(--ease-out-soft) both;
	}
	@keyframes dl-fade {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	.dl-card {
		inline-size: min(32rem, calc(100vw - var(--space-6)));
		background: var(--ink-050);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-card);
		box-shadow: var(--shadow-card-hover);
		padding: var(--space-5);
		animation: dl-rise var(--dur-med) var(--ease-out-elastic) both;
	}
	@keyframes dl-rise {
		from {
			opacity: 0;
			transform: translateY(8px) scale(0.98);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	.dl-head {
		margin-block-end: var(--space-4);
	}
	.dl-eyebrow {
		margin: 0 0 var(--space-2);
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.dl-eyebrow-key {
		color: var(--brand);
	}
	.dl-eyebrow-audio {
		color: var(--bone-100);
	}
	.dl-eyebrow-rule {
		display: inline-block;
		inline-size: 2rem;
		block-size: 1px;
		background: var(--brand);
	}
	.dl-title {
		margin: 0;
		font-family: var(--font-display);
		font-size: var(--type-display-m);
		font-weight: 600;
		color: var(--bone-100);
		line-height: var(--leading-tight);
	}
	.dl-body {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-block-end: var(--space-4);
	}
	.dl-label {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.dl-row {
		display: flex;
		gap: var(--space-2);
	}
	.dl-row-eps {
		align-items: baseline;
		gap: var(--space-3);
		margin-block-start: var(--space-2);
	}
	.dl-mode {
		display: flex;
		gap: 1px;
		padding: 2px;
		background: var(--ink-000);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-control);
		margin-block-start: var(--space-2);
	}
	.dl-mode-btn {
		flex: 1 1 0;
		display: inline-flex;
		align-items: baseline;
		justify-content: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		background: transparent;
		border: 1px solid transparent;
		border-radius: calc(var(--radius-control) - 2px);
		color: var(--bone-200);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		font-weight: 500;
		cursor: pointer;
		transition:
			background var(--dur-fast) var(--ease-out-soft),
			color var(--dur-fast) var(--ease-out-soft);
	}
	.dl-mode-btn:hover:not(:disabled):not(.active) {
		background: color-mix(in oklab, var(--bone-100) 4%, transparent);
		color: var(--bone-100);
	}
	.dl-mode-btn.active {
		background: color-mix(in oklab, var(--brand) 22%, var(--ink-050));
		color: var(--bone-100);
		border-color: color-mix(in oklab, var(--brand) 50%, var(--bone-400));
	}
	.dl-mode-btn:disabled,
	.dl-mode-btn-disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	/* aria-disabled buttons stay hover-target so the custom tooltip
	   fires; visual disabled and hover suppression match :disabled. */
	.dl-mode-btn-disabled:hover:not(.active) {
		background: transparent;
		color: var(--bone-200);
	}
	/* Wrapper around an aria-disabled button so the tooltip can sit
	   above the segmented row without affecting flex layout. */
	.dl-mode-tip-wrap {
		position: relative;
		flex: 1 1 0;
		display: flex;
	}
	.dl-mode-tip-wrap > .dl-mode-btn {
		flex: 1 1 auto;
		inline-size: 100%;
	}
	/* Custom tooltip — fires immediately on hover (no native delay).
	   Anchored above the button with a small triangle pointer. */
	.dl-tip {
		position: absolute;
		inset-block-end: calc(100% + 6px);
		inset-inline: 50% auto auto auto;
		transform: translateX(-50%);
		left: 50%;
		min-inline-size: 12rem;
		max-inline-size: 16rem;
		padding: var(--space-2) var(--space-3);
		background: var(--ink-000);
		color: var(--bone-100);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-control);
		box-shadow: 0 8px 18px -6px rgb(0 0 0 / 0.55);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		line-height: 1.35;
		text-align: center;
		opacity: 0;
		pointer-events: none;
		transition: opacity 80ms var(--ease-out-soft);
		z-index: 50;
	}
	.dl-tip::after {
		content: '';
		position: absolute;
		inset-block-start: 100%;
		left: 50%;
		transform: translateX(-50%);
		border: 5px solid transparent;
		border-block-start-color: var(--ink-200);
	}
	.dl-mode-tip-wrap:hover > .dl-tip,
	.dl-mode-tip-wrap:focus-within > .dl-tip {
		opacity: 1;
	}
	.dl-mode-num {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		color: var(--bone-300);
	}
	.dl-mode-btn.active .dl-mode-num {
		color: color-mix(in oklab, var(--brand) 80%, var(--bone-100));
	}
	.dl-input-num {
		flex: 0 0 5rem;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}
	.dl-input-num::-webkit-outer-spin-button,
	.dl-input-num::-webkit-inner-spin-button {
		appearance: auto;
	}
	.dl-range-sep {
		color: var(--bone-300);
		font-family: var(--font-mono);
	}
	.dl-range-total {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		/* No uppercase here — "of {total}" turned into "OF 24" in
		   mono, where the capital O reads as a zero ("0F 24").
		   Lowercase "of" reads cleanly. */
		color: var(--bone-300);
	}
	.dl-range-faint {
		color: var(--bone-400);
		margin-inline-start: var(--space-1);
	}
	.dl-input {
		flex: 1 1 auto;
		min-inline-size: 0;
		padding: var(--space-2) var(--space-3);
		background: var(--ink-000);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-control);
		color: var(--bone-100);
		font-family: var(--font-mono);
		font-size: var(--type-meta);
	}
	/* Invalid Range input — oxblood border, faint background tint.
	   Focused, a field keeps the edge it rests with, this one included,
	   inside the app's ring (tokens.css). */
	.dl-input-error {
		border-color: var(--accent-oxblood);
		background: color-mix(in oklab, var(--accent-oxblood) 10%, var(--ink-000));
	}
	.dl-error {
		margin: var(--space-2) 0 0;
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--accent-oxblood);
	}
	.dl-hint {
		margin: 0;
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-300);
	}
	.dl-hint code {
		font-family: var(--font-mono);
		color: var(--bone-200);
	}
	.dl-foot {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
	.dl-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-control);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		font-weight: 500;
		cursor: pointer;
		transition: background var(--dur-fast) var(--ease-out-soft);
	}
	.dl-btn:disabled,
	.dl-btn[aria-disabled='true'] {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.dl-btn-quiet {
		background: transparent;
		border: 1px solid var(--ink-200);
		color: var(--bone-200);
	}
	.dl-btn-quiet:hover:not(:disabled) {
		background: color-mix(in oklab, var(--bone-100) 6%, transparent);
		color: var(--bone-100);
	}
	.dl-btn-accent {
		background: var(--brand);
		border: 1px solid var(--brand);
		color: var(--bone-100);
	}
	.dl-btn-accent:hover:not(:disabled, [aria-disabled='true']) {
		background: color-mix(in oklab, var(--brand) 80%, var(--bone-100));
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.dl-mode-btn.active {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			border-color: Highlight;
		}
		/* Named as the count's own colour rule names it, which would
		   otherwise outrank a bare descendant here and keep the accent. */
		.dl-mode-btn.active *,
		.dl-mode-btn.active .dl-mode-num {
			color: HighlightText;
		}
	}
</style>
