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
	import { untrack } from 'svelte';
	import { startDownload } from '$lib/download/start';
	import { modal } from './modal-layer';
	import { downloadQualityLabel } from '$lib/download/download-quality';
	import { defaultRangeOnEnter } from '$lib/download/default-range';
	import { episodeChoice, opensOn, type EpisodeMode } from '$lib/download/episode-choice';
	import { folderFill } from '$lib/download/folder-fill';
	import { rangeError as rangeErrorFor } from '$lib/download/range-error';
	import type { DownloadArgs } from '$lib/api';
	import { m } from '$lib/paraglide/messages';
	import { settleOnThrow } from '$lib/settle-on-throw';
	import type { SettingsWait } from '$lib/play/settings-press';

	interface Props {
		open: boolean;
		args: DownloadArgs | null;
		defaultDir: string;
		/** Overrides args.episode_count for the "All" + Range upper
		 *  bound when Kitsu has indexed fewer episodes than the show
		 *  announces (e.g. currently-airing seasons: episode_count=19
		 *  but only 5 aired). Detail page passes its
		 *  knownAvailableEpisodes; otherwise null. */
		availableEpisodes?: number | null;
		/** Whether to offer the "This episode" segment. The /play page
		 *  passes true (the playing episode is the obvious default);
		 *  the detail page passes false — there's no current episode
		 *  there, so Range with equal start/end covers the single-ep
		 *  case. When false, default mode is "range". */
		showThisEpisode?: boolean;
		/** What a press of Start download waits for, null when nothing is
		 *  out ($lib/download/start-wait). `counted` says the press names
		 *  its last episode by the listing. `args` and `availableEpisodes`
		 *  are read once it is in. */
		waitToStart?: (counted: boolean) => Promise<SettingsWait> | null;
		onClose: () => void;
	}
	let {
		open = $bindable(),
		args,
		defaultDir,
		availableEpisodes = null,
		showThisEpisode = true,
		waitToStart,
		onClose
	}: Props = $props();

	// Effective max — what "All" actually targets and what Range
	// inputs clamp to. Falls back to the announced count when we
	// don't have a tighter bound.
	const maxEpisode = $derived(availableEpisodes ?? args?.episode_count ?? null);
	const announcedEpisode = $derived(args?.episode_count ?? null);
	const hasGap = $derived(
		availableEpisodes != null && announcedEpisode != null && availableEpisodes < announcedEpisode
	);
	// Range upper bound. When the episode count is unknown (Kitsu
	// gap, ova, currently-airing without count), cap at 10 so a
	// stray "200" in the To input can't kick off a runaway loop.
	const RANGE_FALLBACK_CAP = 10;
	const rangeMax = $derived(maxEpisode ?? RANGE_FALLBACK_CAP);

	// The episode the dialog opened from.
	const clickedEp = $derived.by(() => {
		const episode = args ? Number.parseInt(args.episode, 10) : 1;
		return Number.isFinite(episode) && episode > 0 ? episode : 1;
	});

	let dir = $state('');
	// Start download was pressed, and waits (`waitToStart`).
	let starting = $state(false);
	// The last press could not be answered: the settings, or the count All
	// goes by, had not come.
	let unchecked = $state(false);
	// Advances with each press, and as the dialog closes: a wait whose
	// press is no longer the last starts nothing.
	let presses = 0;
	// Mode picker — three explicit choices instead of asking the user
	// to derive "I want all episodes" from typing 1..N into From/To.
	// "this" defaults to args.episode (the episode the user clicked
	// from); "range" surfaces From/To inputs; "all" expands 1..episode_count.
	let mode = $state<EpisodeMode>('this');
	let startEp = $state(1);
	let endEp = $state(1);
	// What the viewer pressed ($lib/download/episode-choice), and whether
	// the range in the inputs is one they typed.
	const choice = episodeChoice();
	let rangeTyped = false;
	function press(pressed: EpisodeMode) {
		if (!choice.press(pressed, maxEpisode)) return;
		// Entering Range from another mode: seed with a useful default so
		// the user doesn't land on clicked-ep..clicked-ep (e.g. 13..13 on
		// the last episode of a 13-episode show). Pressed again while
		// already in Range, the inputs keep what they hold.
		if (pressed === 'range' && mode !== 'range') fillRange();
		mode = pressed;
	}
	function fillRange() {
		const r = defaultRangeOnEnter(maxEpisode, RANGE_FALLBACK_CAP);
		startEp = r.start;
		endEp = r.end;
		rangeTyped = false;
	}

	// The folder the dialog holds ($lib/download/folder-fill), on its own:
	// the page can hand the default after the dialog opened, and that
	// moves no choice of episodes.
	const fillFolder = folderFill();
	$effect(() => {
		const [isOpen, handed] = [open, args?.download_dir || defaultDir];
		dir = untrack(() => fillFolder(isOpen, handed, dir));
	});
	// What it opens on, made again when a count comes or goes.
	const openingMode = $derived(opensOn({ showThisEpisode, maxEpisode }));
	$effect(() => {
		if (open) {
			// IMPORTANT: never *read* a piece of $state inside this
			// effect after writing to it elsewhere — any read makes it
			// a reactive dep, and the user clicking Range/All would
			// immediately retrigger this effect and snap state back to
			// the modal-open defaults (i.e. the picker locks on This).
			// Compute every initial value into a local before writing. The
			// audio and quality of `args` are not among them: settings that
			// land late change those, and that alone moves no choice made
			// here.
			const openedFrom = clickedEp;
			const desiredMode = openingMode;
			// Nor does a count take the viewer out of a Range they pressed or
			// typed in.
			if (choice.keepsRange(rangeTyped)) return;
			startEp = openedFrom;
			endEp = openedFrom;
			mode = desiredMode;
			// Starting directly in Range (detail page, count unknown):
			// seed with 1..rangeMax so the user lands on a useful
			// default rather than clicked-ep..clicked-ep.
			if (desiredMode === 'range') untrack(fillRange);
		} else {
			choice.closed();
			rangeTyped = false;
			untrack(dropPress);
		}
	});
	// A range left as the dialog filled it goes by the count there is now.
	$effect(() => {
		void maxEpisode;
		untrack(() => {
			if (open && mode === 'range' && !rangeTyped) fillRange();
		});
	});

	const episodeArg = $derived.by(() => {
		if (mode === 'this') return args ? args.episode : '1';
		if (mode === 'all') {
			const last = maxEpisode ?? Math.floor(endEp);
			return `1-${Math.max(1, last)}`;
		}
		// range — clamp end to the rangeMax so the unknown-count case
		// can't ask the provider for episodes 1-200.
		const s = Math.max(1, Math.floor(startEp));
		const eRaw = Math.floor(endEp);
		const e = Math.max(s, Math.min(rangeMax, eRaw));
		return s === e ? String(s) : `${s}-${e}`;
	});
	const rangeCount = $derived.by(() => {
		if (mode === 'this') return 1;
		if (mode === 'all') return Math.max(1, maxEpisode ?? 1);
		return Math.max(1, Math.floor(endEp) - Math.floor(startEp) + 1);
	});

	// Range validation lives in $lib/download/range-error: null when
	// valid, the inline error row's message when not.
	const rangeError = $derived(rangeErrorFor({ mode, startEp, endEp, rangeMax, maxEpisode }));
	const startInvalid = $derived(
		mode === 'range' &&
			(!Number.isFinite(startEp) || Math.floor(startEp) < 1 || Math.floor(startEp) > rangeMax)
	);
	const endInvalid = $derived(
		mode === 'range' &&
			(!Number.isFinite(endEp) ||
				Math.floor(endEp) < 1 ||
				Math.floor(endEp) > rangeMax ||
				Math.floor(endEp) < Math.floor(startEp))
	);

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

	/** A press still waiting starts nothing. */
	function dropPress() {
		presses += 1;
		starting = false;
		unchecked = false;
	}

	function close() {
		dropPress();
		open = false;
		onClose();
	}

	function confirm() {
		if (!args || !dir.trim() || starting) return;
		return settleOnThrow('download: Start download could not go on', startPressed, () => {
			starting = false;
		});
	}
	async function startPressed() {
		// All, and a range left as the dialog filled it, go by the count.
		const counted = mode === 'all' || (mode === 'range' && !rangeTyped);
		const asked = { mode, episode: episodeArg };
		dropPress();
		const wait = waitToStart?.(counted) ?? null;
		if (wait) {
			const press = presses;
			starting = true;
			const came = await wait;
			// Cancelled meanwhile.
			if (press !== presses) return;
			starting = false;
			if (came === 'left') return;
			if (came === 'late') {
				unchecked = true;
				return;
			}
		}
		// The count All goes by can go while the press waits for it, or be
		// one the page could not read: how many it would be is not known.
		if (asked.mode === 'all' && (mode !== 'all' || !maxEpisode)) {
			unchecked = true;
			return;
		}
		if (!args) return;
		// Build the episode arg as either "5" or "5-12" — the backend
		// accepts both and loops a range sequentially.
		startDownload({
			...args,
			episode: counted ? episodeArg : asked.episode,
			download_dir: dir,
			destDir: dir
		});
		open = false;
		onClose();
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
					<span class="dl-eyebrow-rule" aria-hidden="true"></span>
					<span class="dl-eyebrow-value">
						{mode === 'this'
							? m.download_eyebrow_value_this({ episode: args.episode })
							: mode === 'all'
								? m.download_eyebrow_value_all({ count: maxEpisode ?? '?' })
								: m.download_eyebrow_value_range({
										start: Math.floor(startEp),
										end: Math.floor(endEp)
									})}
					</span>
				</p>
				<h2 id="dl-confirm-title" class="dl-title">{args.title}</h2>
			</header>

			<!-- Held as it was pressed while Start download waits. -->
			<div class="dl-body" inert={starting}>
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
								{#if maxEpisode}
									<span class="dl-mode-num">{maxEpisode}</span>
								{/if}
							</button>
							{#if !maxEpisode}
								<span class="dl-tip" role="tooltip">
									{m.download_disabled_all_tooltip()}
								</span>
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
								{#if maxEpisode}
									<span class="dl-mode-num">{maxEpisode}</span>
								{/if}
							</button>
							{#if !maxEpisode}
								<span class="dl-tip" role="tooltip">
									{m.download_disabled_all_tooltip()}
								</span>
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
					<div class="dl-row dl-row-eps">
						<input
							id="dl-start-ep"
							class="dl-input dl-input-num"
							class:dl-input-error={startInvalid}
							type="number"
							min="1"
							max={rangeMax}
							bind:value={startEp}
							oninput={() => (rangeTyped = true)}
							aria-label={m.download_range_from_aria_label()}
							aria-invalid={startInvalid}
						/>
						<span class="dl-range-sep" aria-hidden="true">{m.download_range_separator()}</span>
						<input
							class="dl-input dl-input-num"
							class:dl-input-error={endInvalid}
							type="number"
							min={Math.floor(startEp)}
							max={rangeMax}
							bind:value={endEp}
							oninput={() => (rangeTyped = true)}
							aria-label={m.download_range_to_aria_label()}
							aria-invalid={endInvalid}
						/>
						{#if maxEpisode}
							<span class="dl-range-total">
								{m.download_range_of({ total: maxEpisode })}
								{#if hasGap && announcedEpisode != null}
									<span class="dl-range-faint"
										>{m.download_range_announced_suffix({ count: announcedEpisode })}</span
									>
								{/if}
							</span>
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

				<p class="dl-hint">
					{#if mode === 'this'}
						{m.download_hint_this({ episode: args.episode })}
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

			{#if unchecked}
				<p class="dl-error" role="alert">{m.detail_ep_recheck_failed()}</p>
			{/if}
			<footer class="dl-foot">
				<button type="button" class="dl-btn dl-btn-quiet" onclick={close}>
					{m.download_button_cancel()}
				</button>
				<button
					type="button"
					class="dl-btn dl-btn-accent"
					onclick={confirm}
					disabled={!dir.trim() || rangeError !== null}
					aria-disabled={starting ? 'true' : undefined}
					aria-busy={starting ? 'true' : undefined}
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
