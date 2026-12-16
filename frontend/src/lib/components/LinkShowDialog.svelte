<!--
  LinkShowDialog — says which show a guessed history row really is.

  Opened from the show page's quiet note, the player's slip and ⋯ menu,
  and Home's guessed cards, never on arrival. A modal <dialog> in the
  top layer (showModal()), so it shows over a fullscreen player too,
  and a modal of the app's modal layer ($lib/components/modal-layer):
  Tab cycles inside it, the page behind is inert and its shortcuts
  stand down, and Escape closes it, as every dialog of the app does.
  Two steps in one card: "Which show is it?", a pick from the
  candidates (or a search for one), then the answer, with anything
  worth a second look. On the player (`switchAt`), a pick of another
  show than the one playing is answered "Switch to it now" (focused)
  or "Keep watching this": the pick is saved either way. Anywhere else,
  and for the show playing, the answer is one button. The candidates,
  their warnings, the search and saving the pick are the caller's
  ($lib/history/link-offer.ts, from the backend); this only renders them
  and reports the choice. It speaks of shows, never of links or guesses.

  Esc and the backdrop close it while nothing is in flight. The show
  the card shows now is labelled as the surface it opened from names
  it (`currentLabel`): on this page, playing now, on the card.
-->
<script lang="ts">
	import { modal } from './modal-layer';
	import { m } from '$lib/paraglide/messages';
	import { imageProxyUrl, type KitsuAnimeRef } from '$lib/api';
	import type { LinkCandidate, LinkWarning } from '$lib/api';
	import {
		candidateMeta,
		createDialogFocus,
		listBody,
		listStatus,
		switchHint
	} from '$lib/history/link-dialog-state';
	import { episodeWarning, warnsOfCount } from '$lib/history/link-warning';
	import type { SwitchOwn } from '$lib/play/switch-preview.svelte';

	interface Props {
		open: boolean;
		/** The title the history row saved. */
		savedTitle: string;
		/** The episode the picker names for the card's line: on Home the
		 *  card's Continue's, on the show page the one Play opens from the
		 *  row it resumes or else Play's rule from the card's line — or, on
		 *  the player (`playing`), the
		 *  episode of the place playback stood at as the picker opened,
		 *  which the body names where the video holds that episode alone
		 *  (else `unitRange`). Empty when none could be had. */
		episode: string;
		/** Whether `episode` is the one playing now, not the one Continue
		 *  Watching picks up at. */
		playing?: boolean;
		/** Where focus goes on close when nothing had it as the picker
		 *  opened, or what had it is gone, as a failed resume's overlay
		 *  is. */
		returnFocus?: () => HTMLElement | null;
		/** What the show the card shows now is called where the picker
		 *  opened: "On this page", "Playing now", "On the card". */
		currentLabel: string;
		/** The shows offered; null while they load. */
		candidates: LinkCandidate[] | null;
		/** Whether the last load or search failed. */
		failed: boolean;
		/** The show picked, once one is. */
		chosen: LinkCandidate | null;
		warnings: LinkWarning[];
		/** How many history rows the link moves — the card's and those it
		 *  hides — or null while that is being worked out. */
		rowCount: number | null;
		/** A link in flight. */
		busy: boolean;
		/** Why the last link failed, when it did. */
		error: string | null;
		onSearch: (query: string) => void;
		onChoose: (candidate: LinkCandidate | null) => void;
		onConfirm: () => void;
		onCancel: () => void;
		/** On the player: the time into the episode the switch picks up
		 *  from, where playback stood as the picker opened, as the switch
		 *  question says it; null anywhere else. */
		switchAt?: string | null;
		/** On the player: the episode the switch picks up from, the one
		 *  the moment was in as the picker opened (the later one a file
		 *  holds past where it begins), kept while it is open, which the
		 *  step names unless the pick's own
		 *  episode is further along or the pick is a single video;
		 *  `episode` when not given. */
		switchEpisode?: string | null;
		/** "Switch to it now": save the pick and switch to it. */
		onSwitch?: () => void;
		/** On the player: where the switch opens the pick, as the backend
		 *  answers it for the pick chosen ($lib/play/switch-preview). */
		switchOwn?: SwitchOwn;
		/** On the player: the episodes of the video the switch opens, when
		 *  it holds several ($lib/play/switch-opening), `switchAt` being
		 *  the time in it. */
		switchRange?: string | null;
		/** On the player: the show playing, known before the candidates
		 *  are. */
		shown?: KitsuAnimeRef | null;
		/** The episodes the video holds, when it holds more than one
		 *  ("1–2", $lib/play/playing-unit): on the player the video
		 *  playing, as the picker opened; on Home and the show page the
		 *  video the card's episode starts ($lib/history/link-unit). Its
		 *  body and its warning name them. */
		unitRange?: string | null;
		/** The last episode of that video, when it holds several, which
		 *  a pick's count is measured against for its warning: on the
		 *  player wherever playback is in the video. */
		unitLast?: number | null;
	}
	let {
		open,
		savedTitle,
		episode,
		playing = false,
		returnFocus,
		currentLabel,
		candidates,
		failed,
		chosen,
		warnings,
		rowCount,
		busy,
		error,
		onSearch,
		onChoose,
		onConfirm,
		onCancel,
		switchAt = null,
		switchEpisode = null,
		onSwitch,
		switchOwn = null,
		switchRange = null,
		shown = null,
		unitRange = null,
		unitLast = null
	}: Props = $props();

	/** Whether the answer is "switch now or keep watching". */
	const asksSwitch = $derived(switchAt !== null && chosen !== null && !chosen.current);
	/** The answer given, while it is being saved. */
	let answer = $state<'keep' | 'switch' | null>(null);
	$effect(() => {
		if (!busy) answer = null;
	});

	let query = $state('');
	let dialog: HTMLDialogElement | undefined = $state();
	let searchInput: HTMLInputElement | undefined = $state();
	let confirmBtn: HTMLButtonElement | undefined = $state();
	let list: HTMLUListElement | undefined = $state();
	/** Where focus goes as the picker opens, picks, goes Back and closes
	 *  ($lib/history/link-dialog-state.ts). */
	const focus = createDialogFocus();

	// Into the top layer once it is in the document.
	$effect(() => {
		if (dialog && !dialog.open) dialog.showModal();
	});
	$effect.pre(() => {
		if (open) focus.opened(document.activeElement, document.body);
	});
	$effect(() => {
		if (!open) focus.closed(returnFocus)?.focus();
	});
	$effect(() => {
		if (!open) return;
		const target = focus.focusFor(chosen?.ref.id ?? null);
		if (target.to === 'confirm') return confirmBtn?.focus();
		const row =
			target.to === 'row'
				? list?.querySelector<HTMLButtonElement>(`button[data-id="${CSS.escape(target.id)}"]`)
				: null;
		(row ?? searchInput)?.focus();
	});

	const status = $derived(listStatus(candidates, failed));

	function close() {
		if (!busy) onCancel();
	}
</script>

{#if open}
	<!-- The dialog itself is the backdrop's click target: a click that
	     lands on it, not on the card, is a click outside. -->
	<dialog
		bind:this={dialog}
		class="ls-dialog"
		aria-labelledby="ls-title"
		use:modal={{ onEscape: close }}
		oncancel={(e) => {
			e.preventDefault();
			close();
		}}
		onclick={(e) => {
			if (e.target === e.currentTarget) close();
		}}
	>
		<div class="ls-card" role="document">
			<header class="ls-head">
				<p class="ls-eyebrow" aria-hidden="true">
					<span class="ls-eyebrow-rule"></span>
					<span>{m.detail_link_dialog_eyebrow()}</span>
				</p>
				{#if chosen && asksSwitch}
					<h2 id="ls-title" class="ls-title">
						{m.play_link_switch_heading({ title: chosen.ref.canonical_title })}
					</h2>
					<p class="ls-body">
						{switchHint({
							episode: switchEpisode ?? episode,
							time: switchAt ?? '',
							to: chosen.ref,
							own: switchOwn,
							range: switchRange
						})}
					</p>
				{:else if chosen}
					<h2 id="ls-title" class="ls-title">
						{m.detail_link_confirm_heading({ title: chosen.ref.canonical_title })}
					</h2>
					<p class="ls-body">{m.detail_link_confirm_body()}</p>
				{:else}
					<h2 id="ls-title" class="ls-title">{m.detail_link_dialog_title()}</h2>
					<p class="ls-body">
						{listBody({
							playing,
							episode,
							savedTitle,
							current: shown ?? candidates?.find((c) => c.current)?.ref ?? null,
							range: unitRange
						})}
					</p>
				{/if}
			</header>

			{#if chosen}
				{#if rowCount !== null && rowCount > 1}
					<p class="ls-body ls-rows">{m.detail_link_confirm_rows()}</p>
				{/if}
				{@const countWarned = warnsOfCount({
					warned: warnings.includes('episode'),
					last: unitLast,
					count: chosen.ref.episode_count ?? null
				})}
				{#if warnings.includes('season') || countWarned}
					<ul class="ls-warnings">
						{#if warnings.includes('season')}
							<li>{m.detail_link_warning_season()}</li>
						{/if}
						{#if countWarned}
							<li>
								{episodeWarning({
									playing,
									episode,
									count: String(chosen.ref.episode_count ?? ''),
									range: unitRange
								})}
							</li>
						{/if}
					</ul>
				{/if}
				{#if error}
					<p class="ls-error" role="alert">{error}</p>
				{/if}
				<footer class="ls-foot">
					<button
						type="button"
						class="ls-btn ls-btn-quiet"
						onclick={() => onChoose(null)}
						disabled={busy}
					>
						{m.detail_link_back_button()}
					</button>
					{#if asksSwitch}
						<span class="ls-foot-gap"></span>
						<button
							type="button"
							class="ls-btn ls-btn-quiet ls-btn-ring"
							onclick={() => {
								answer = 'keep';
								onConfirm();
							}}
							disabled={busy || rowCount === null}
							aria-busy={busy && answer === 'keep'}
						>
							{busy && answer === 'keep' ? m.detail_link_linking() : m.play_link_keep_watching()}
						</button>
						<button
							bind:this={confirmBtn}
							type="button"
							class="ls-btn ls-btn-accent"
							onclick={() => {
								answer = 'switch';
								onSwitch?.();
							}}
							disabled={busy || rowCount === null}
							aria-busy={busy && answer === 'switch'}
						>
							{busy && answer === 'switch' ? m.detail_link_linking() : m.play_link_switch_now()}
						</button>
					{:else}
						<button
							bind:this={confirmBtn}
							type="button"
							class="ls-btn ls-btn-accent"
							onclick={onConfirm}
							disabled={busy || rowCount === null}
							aria-busy={busy}
						>
							{busy ? m.detail_link_linking() : m.detail_link_confirm_button()}
						</button>
					{/if}
				</footer>
			{:else}
				<form
					class="ls-search"
					role="search"
					onsubmit={(e) => {
						e.preventDefault();
						if (query.trim()) onSearch(query);
					}}
				>
					<label class="ls-search-label" for="ls-query">{m.detail_link_search_label()}</label>
					<input
						bind:this={searchInput}
						id="ls-query"
						class="ls-input"
						type="search"
						autocomplete="off"
						placeholder={m.detail_link_search_placeholder()}
						bind:value={query}
					/>
					<button type="submit" class="ls-btn ls-btn-quiet">{m.detail_link_search_submit()}</button>
				</form>

				<p class="ls-live" role="status">{status}</p>
				{#if status}
					<p class="ls-status" aria-hidden="true">{status}</p>
				{/if}
				<!-- A list that could not be loaded may still hold the card's
				     own show, under the failure. -->
				{#if candidates && candidates.length > 0}
					<ul bind:this={list} class="ls-list" aria-label={m.detail_link_candidates_aria()}>
						{#each candidates as c (c.ref.id)}
							{@const poster = imageProxyUrl(c.ref.poster_image?.small ?? c.ref.poster_image?.tiny)}
							<li>
								<button
									type="button"
									class="ls-row"
									data-id={c.ref.id}
									title={c.ref.canonical_title}
									onclick={() => onChoose(c)}
								>
									<span class="ls-thumb">
										{#if poster}
											<img src={poster} alt="" loading="lazy" decoding="async" />
										{/if}
									</span>
									<span class="ls-row-text">
										<span class="ls-row-title">{c.ref.canonical_title}</span>
										<span class="ls-row-meta">
											{#each candidateMeta(c) as field, i (i)}
												{#if i > 0}<span class="ls-dot" aria-hidden="true">·</span>{/if}
												<span class:ls-num={field.num}>{field.text}</span>
											{/each}
										</span>
									</span>
									{#if c.current}
										<span class="ls-current">{currentLabel}</span>
									{/if}
								</button>
							</li>
						{/each}
					</ul>
				{/if}
				<footer class="ls-foot">
					<button type="button" class="ls-btn ls-btn-quiet" onclick={close}>
						{m.detail_link_cancel_button()}
					</button>
				</footer>
			{/if}
		</div>
	</dialog>
{/if}

<style>
	/* The top layer centres a modal dialog; it carries no box of its
	   own, only the card's. */
	.ls-dialog {
		padding: 0;
		margin: auto;
		border: 0;
		background: none;
		color: inherit;
		max-inline-size: none;
		max-block-size: none;
		overflow: visible;
	}
	.ls-dialog::backdrop {
		background: color-mix(in oklab, var(--ink-000, #000) 72%, transparent);
		animation: ls-fade var(--dur-fast, 120ms) ease-out both;
	}
	@keyframes ls-fade {
		from {
			opacity: 0;
		}
	}
	.ls-card {
		inline-size: min(34rem, calc(100vw - var(--space-6)));
		max-block-size: min(40rem, calc(100dvh - var(--space-6)));
		display: flex;
		flex-direction: column;
		background: var(--ink-050);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-card);
		box-shadow: var(--shadow-card-hover);
		padding: var(--space-5);
		animation: ls-rise var(--dur-med) var(--ease-out-elastic) both;
	}
	@keyframes ls-rise {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ls-dialog::backdrop,
		.ls-card {
			animation: none;
		}
	}
	.ls-head {
		margin-block-end: var(--space-4);
	}
	.ls-eyebrow {
		margin: 0 0 var(--space-2);
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--accent, var(--bone-300));
	}
	.ls-eyebrow-rule {
		display: inline-block;
		inline-size: 2rem;
		block-size: 1px;
		background: var(--accent, var(--bone-300));
	}
	.ls-title {
		margin: 0;
		font-family: var(--font-display);
		font-size: var(--type-body-l);
		font-weight: 600;
		font-style: italic;
		color: var(--bone-100);
		line-height: var(--leading-tight);
	}
	.ls-body {
		margin: var(--space-2) 0 0;
		font-size: var(--type-meta);
		line-height: var(--leading-prose);
		color: var(--bone-300);
	}
	.ls-search {
		display: flex;
		gap: var(--space-2);
		margin-block-end: var(--space-3);
	}
	.ls-search-label {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.ls-input {
		flex: 1;
		min-inline-size: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-pill);
		border: 1px solid var(--ink-300);
		background: var(--ink-000);
		color: var(--bone-100);
		font: inherit;
		font-size: var(--type-meta);
	}
	.ls-list {
		list-style: none;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		min-block-size: 0;
		flex: 1;
		border-block: 1px solid var(--ink-200);
	}
	.ls-row {
		display: grid;
		grid-template-columns: 2.5rem 1fr auto;
		align-items: center;
		gap: var(--space-3);
		inline-size: 100%;
		padding: var(--space-2) var(--space-1);
		background: transparent;
		border: 0;
		border-block-end: 1px solid color-mix(in oklab, var(--ink-200) 60%, transparent);
		color: inherit;
		font: inherit;
		text-align: start;
		cursor: pointer;
		transition: background var(--dur-fast) var(--ease-out-soft);
	}
	.ls-list li:last-child .ls-row {
		border-block-end: 0;
	}
	.ls-row:hover,
	.ls-row:focus-visible {
		background: color-mix(in oklab, var(--accent, var(--ink-200)) 12%, transparent);
		outline: none;
	}
	/* Inside the row's box: the list clips what overflows it, and a row
	   spans it edge to edge. */
	.ls-row:focus-visible {
		box-shadow: var(--ring-inset);
		/* A forced-colours theme's outline (tokens.css), inside too. */
		--ring-forced-offset: -4px;
	}
	.ls-thumb {
		inline-size: 2.5rem;
		aspect-ratio: 2 / 3;
		border-radius: 4px;
		overflow: hidden;
		background: var(--ink-200);
	}
	.ls-thumb img {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		display: block;
	}
	.ls-row-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-inline-size: 0;
	}
	.ls-row-title {
		color: var(--bone-100);
		font-size: var(--type-meta);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.ls-dot {
		color: var(--bone-400);
	}
	.ls-row-meta {
		display: flex;
		gap: var(--space-2);
		font-size: var(--type-micro);
		color: var(--bone-400);
	}
	.ls-num {
		font-variant-numeric: tabular-nums;
	}
	.ls-current {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--accent, var(--bone-300));
	}
	.ls-live {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.ls-rows {
		margin: 0 0 var(--space-4);
	}
	.ls-status {
		margin: var(--space-3) 0;
		font-size: var(--type-meta);
		color: var(--bone-300);
	}
	.ls-warnings {
		margin: 0 0 var(--space-4);
		padding-inline-start: var(--space-4);
		font-size: var(--type-meta);
		line-height: var(--leading-prose);
		color: var(--bone-200);
	}
	.ls-warnings li::marker {
		color: var(--accent-oxblood);
	}
	.ls-error {
		margin: 0 0 var(--space-4);
		font-size: var(--type-meta);
		color: var(--accent-oxblood);
	}
	.ls-foot {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-3);
		margin-block-start: var(--space-4);
	}
	.ls-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-pill);
		border: 1px solid transparent;
		font: inherit;
		font-size: var(--type-meta);
		font-weight: 500;
		line-height: 1;
		cursor: pointer;
	}
	.ls-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.ls-btn-quiet {
		background: transparent;
		color: var(--bone-200);
		border-color: var(--ink-300);
	}
	.ls-btn-quiet:hover:not(:disabled) {
		background: var(--ink-100);
		color: var(--bone-100);
	}
	/* The switch question's three answers wrap as one row: Back on its
	   own side, the two answers on the other. */
	.ls-foot-gap {
		flex: 1 1 auto;
	}
	.ls-btn-ring {
		border: 1px solid var(--ink-300);
	}
	.ls-btn-accent {
		background: var(--brand);
		color: var(--brand-ink);
	}
	.ls-btn-accent:hover:not(:disabled) {
		background: color-mix(in oklab, var(--brand) 88%, white 12%);
	}
</style>
