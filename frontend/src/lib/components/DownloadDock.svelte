<!--
  DownloadDock — topbar icon + popover dock for the download list.
  Mounted globally from +layout.svelte; observes the shared
  downloadStore so it can show progress regardless of which route
  the user is on.

  States:
    - Idle (no items): faint icon, no badge.
    - Active (≥1 pending/active item): accent-tinted icon + count
      badge.
    - Click: opens a popover anchored to the icon listing every
      item with progress / status / per-row actions.
-->
<script lang="ts">
	import { settleOnThrow } from '$lib/settle-on-throw';
	import { flushSync } from 'svelte';
	import { slide } from '$lib/motion/transitions';
	import { cubicOut } from 'svelte/easing';
	import { downloadStore, type DownloadItem } from '$lib/download/store.svelte';
	import { progressTitle, terminalReportText } from '$lib/download/report-copy';
	import { rowState } from '$lib/download/row-state';
	import { formatSpeed, totalSpeed } from '$lib/download/speed';
	import { audioLabel } from '$lib/download/audio-label';
	import { dockLabel } from '$lib/download/dock-label';
	import { episodeLabel, type EpisodeLabel } from '$lib/download/episode-label';
	import {
		focusAfter,
		focusFirstItem,
		focusedIndex,
		onMenuKey,
		refocusMenu
	} from '$lib/menu/menu-dom';
	import { m } from '$lib/paraglide/messages';

	let open = $state(false);
	let trigger = $state<HTMLButtonElement | null>(null);
	let wrap = $state<HTMLElement | null>(null);

	const itemsView = $derived(downloadStore.items as DownloadItem[]);
	const activeCount = $derived(downloadStore.active.length);
	const speed = $derived(totalSpeed(itemsView));
	const unseenCount = $derived(downloadStore.unseenCount);
	const triggerLabel = $derived(dockLabel(downloadStore.active, unseenCount));

	/** A row's episode label, in the form $lib/download/episode-label
	 *  picks; a show of one video names none. */
	function epText(ep: EpisodeLabel): string | null {
		switch (ep.kind) {
			case 'video':
				return null;
			case 'single':
				return m.download_dock_ep_label_single({ episode: ep.episode });
			case 'range-progress':
				return m.download_dock_ep_label_range_progress({ current: ep.currentEp, total: ep.total });
			case 'range-place':
				return m.download_dock_ep_label_range_place({
					episode: ep.episode,
					position: ep.position,
					total: ep.total
				});
			case 'range-static':
				return m.download_dock_ep_label_range_static({ episode: ep.episode });
		}
	}

	// Hide the dock entirely when there are no downloads — the icon
	// only earns space in the topbar when there's something to surface.
	// Slide transition animates the inline-size, so the topbar's search
	// flex sibling expands/contracts smoothly as the dock enters/leaves.
	const hasItems = $derived(itemsView.length > 0);

	// Clear the unseen flag whenever the dock opens — opening the
	// popover counts as the user seeing the latest completions.
	$effect(() => {
		if (open) downloadStore.markAllSeen();
	});

	// A dock that goes with its last row takes its menu with it, and
	// the next download's dock comes back closed. Focus in it moves on,
	// before it goes, to the next tab stop after it ($lib/menu/menu-dom).
	$effect.pre(() => {
		if (hasItems || !wrap) return;
		if (wrap.contains(document.activeElement)) focusAfter(wrap);
	});
	$effect(() => {
		if (!hasItems) open = false;
	});

	// The rows' actions are the menu's items, and they change while it
	// is open: a download that ends swaps Cancel for Reveal and Dismiss,
	// a dismissed row takes its actions with it. Read before the rows
	// redraw, the place focus was on; after, focus that went with its
	// item moves to the item now at that place ($lib/menu/menu-dom).
	const rowShape = $derived(itemsView.map((i) => `${i.id}:${i.status}`).join(' '));
	let focusWas: number | null = null;
	$effect.pre(() => {
		void rowShape;
		focusWas = open ? focusedIndex(document.getElementById('dl-dock-pop')) : null;
	});
	$effect(() => {
		void rowShape;
		if (open) refocusMenu(document.getElementById('dl-dock-pop'), focusWas, trigger);
	});

	// The menu's keys ($lib/menu/menu-keys): arrows, Home and End move
	// between the items; Escape, Tab and Shift+Tab close it.
	function onMenuKeydown(e: KeyboardEvent) {
		onMenuKey(e, { anchor: trigger, close: () => flushSync(() => (open = false)) });
	}

	$effect(() => {
		if (!open) return;
		// Opened: focus goes to the first item, as the play page's menus do.
		focusFirstItem(document.getElementById('dl-dock-pop'));
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (trigger?.contains(target)) return;
			const dock = document.getElementById('dl-dock-pop');
			if (dock?.contains(target)) return;
			open = false;
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') open = false;
		};
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKey);
		};
	});

	function reveal(dir: string) {
		const open = typeof window !== 'undefined' ? window.aniGui?.revealInFolder : null;
		// Over IPC: a call that fails is logged, and nothing else changes.
		if (open) void settleOnThrow('download dock: the folder could not be opened', () => open(dir));
	}

	function confirmCancel(item: DownloadItem) {
		// Native confirm — minimal but unambiguous. Dock has no
		// other modal pattern yet; can be swapped for an inline
		// "Confirm? [yes][no]" later if multiple destructive
		// affordances accumulate.
		const ok =
			typeof window !== 'undefined'
				? window.confirm(m.download_bar_cancel_confirm_single({ title: item.title }))
				: true;
		if (ok) downloadStore.cancel(item.id);
	}
</script>

{#if hasItems}
	<div
		class="dl-dock-wrap"
		bind:this={wrap}
		transition:slide={{ axis: 'x', duration: 220, easing: cubicOut }}
	>
		<button
			bind:this={trigger}
			type="button"
			class="dl-dock-trigger"
			class:has-active={activeCount > 0}
			class:has-unseen={activeCount === 0 && unseenCount > 0}
			class:has-speed={speed !== null}
			class:open
			onclick={() => (open = !open)}
			aria-haspopup="menu"
			aria-expanded={open}
			aria-controls="dl-dock-pop"
			aria-label={triggerLabel.kind === 'active-queued'
				? m.download_dock_active_queued_speed_label({
						count: triggerLabel.count,
						queued: triggerLabel.queued,
						speed: formatSpeed(speed ?? 0)
					})
				: triggerLabel.kind === 'active'
					? m.download_dock_active_speed_label({
							count: triggerLabel.count,
							speed: formatSpeed(speed ?? 0)
						})
					: triggerLabel.kind === 'unseen'
						? m.download_dock_unseen_label({ count: triggerLabel.count })
						: m.download_dock_idle_label()}
			title={m.download_dock_title()}
		>
			<!-- The badge and the dot sit on the icon's corner, so a trigger
			     widened by the speed beside it keeps them on the icon. -->
			<span class="dl-icon">
				<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
					<path
						d="M12 4v12m0 0l-4-4m4 4l4-4M5 20h14"
						fill="none"
						stroke="currentColor"
						stroke-width="2.25"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
				{#if activeCount > 0}
					<span class="dl-badge" aria-hidden="true">{activeCount}</span>
				{:else if unseenCount > 0}
					<span class="dl-dot" aria-hidden="true"></span>
				{/if}
			</span>
			{#if speed !== null}
				<span class="dl-speed">{formatSpeed(speed)}</span>
			{/if}
		</button>

		{#if open}
			<div
				id="dl-dock-pop"
				class="dl-dock-pop"
				role="menu"
				aria-label={m.download_dock_title()}
				tabindex="-1"
				onkeydown={onMenuKeydown}
			>
				{#if itemsView.length === 0}
					<p class="dl-dock-empty">{m.download_dock_empty()}</p>
				{:else}
					<!-- A menu holds items, not a list: the rows step aside for
					     their actions. -->
					<ul class="dl-dock-list" role="none">
						{#each itemsView as item (item.id)}
							{@const epLabel = epText(episodeLabel(item))}
							<!-- Each action is described by its row: the title and
							     episode, where the download stands
							     ($lib/download/row-state), then the report a
							     finished row carries. Read when the item is
							     reached. Nothing here is a live region, though a
							     screen reader may speak a large change to the item
							     that has focus. -->
							{@const standing = rowState(item)}
							{@const described = [
								`${item.id}-text`,
								`${item.id}-state`,
								standing.note !== null ? `${item.id}-note` : null,
								(item.status === 'done' || item.status === 'error') && terminalReportText(item)
									? `${item.id}-report`
									: null
							]
								.filter((id) => id !== null)
								.join(' ')}
							<!-- The status is an attribute, not a `dl-row-<status>` class:
							     those names are the row's own parts (`dl-row-queued`,
							     `dl-row-error`), and a row carrying one took on that
							     part's size and shape. -->
							<li class="dl-row" data-status={item.status} title={item.title} role="none">
								<span class="dl-row-text" id="{item.id}-text">
									<span class="dl-row-title">{item.title}</span>
									<!-- A show of one video is named by its title alone. -->
									{#if epLabel !== null}
										<span class="dl-row-sep" aria-hidden="true">·</span>
										<span class="dl-row-ep">{epLabel}</span>
									{/if}
									{#if item.otherAudio}
										<span class="dl-row-sep" aria-hidden="true">·</span>
										<span class="dl-row-audio">{audioLabel(item.mode)}</span>
									{/if}
								</span>
								<span class="dl-sr" id="{item.id}-state">{standing.state}</span>
								{#if standing.note !== null}
									<span class="dl-sr" id="{item.id}-note">{standing.note}</span>
								{/if}

								<!-- Active/pending: a thin indeterminate bar, then a
								     single cancel (X). Queued: a label in the bar's place,
								     same cancel. -->
								{#if item.status === 'queued' || item.status === 'active' || item.status === 'pending'}
									{#if item.status === 'queued'}
										<!-- Waiting for one of the downloads running at once
										     to end ($lib/download/queue). -->
										<span class="dl-row-queued" aria-hidden="true">{m.download_dock_queued()}</span>
									{:else}
										<span
											class="dl-row-bar dl-row-bar-indet"
											aria-hidden="true"
											title={progressTitle(item) || undefined}
										>
											<span></span>
										</span>
									{/if}
									<button
										type="button"
										class="dl-row-act"
										role="menuitem"
										aria-describedby={described}
										onclick={() => confirmCancel(item)}
										aria-label={m.download_dock_cancel_aria_label()}
										title={m.download_dock_cancel_title()}
									>
										<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
											<path
												d="M6 6l12 12M6 18L18 6"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												stroke-linecap="round"
											/>
										</svg>
									</button>
								{:else if item.status === 'done'}
									<button
										type="button"
										class="dl-row-act"
										role="menuitem"
										aria-describedby={described}
										onclick={() => reveal(item.destDir)}
										aria-label={m.download_dock_reveal_aria_label()}
										title={m.download_dock_reveal_title()}
									>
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
									</button>
									<button
										type="button"
										class="dl-row-act"
										role="menuitem"
										aria-describedby={described}
										onclick={() => downloadStore.dismiss(item.id)}
										aria-label={m.download_dock_dismiss_aria_label()}
										title={m.download_dock_dismiss_title()}
									>
										<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
											<path
												d="M6 6l12 12M6 18L18 6"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												stroke-linecap="round"
											/>
										</svg>
									</button>
								{:else}
									<span
										class="dl-row-error"
										aria-hidden="true"
										title={item.error ?? m.errors_failed_default()}>!</span
									>
									<button
										type="button"
										class="dl-row-act"
										role="menuitem"
										aria-describedby={described}
										onclick={() => downloadStore.dismiss(item.id)}
										aria-label={m.download_dock_dismiss_aria_label()}
										title={m.download_dock_dismiss_title()}
									>
										<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
											<path
												d="M6 6l12 12M6 18L18 6"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												stroke-linecap="round"
											/>
										</svg>
									</button>
								{/if}
								{#if (item.status === 'done' || item.status === 'error') && terminalReportText(item)}
									<span class="dl-row-report" id="{item.id}-report">{terminalReportText(item)}</span
									>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.dl-dock-wrap {
		position: relative;
	}
	.dl-dock-trigger {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 2.5rem;
		block-size: 2.5rem;
		background: transparent;
		border: 1px solid transparent;
		/* Rounded square — radius-card (8px) gives noticeable corner
		   rounding without going full circle. `--radius-sm` was
		   an undefined token leaving the active state square at 0. */
		border-radius: var(--radius-card);
		color: var(--bone-300);
		cursor: pointer;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft);
	}
	.dl-dock-trigger:hover {
		color: var(--bone-100);
		background: color-mix(in oklab, var(--bone-100) 6%, transparent);
	}
	.dl-dock-trigger.has-active {
		color: var(--accent);
	}
	.dl-dock-trigger.has-unseen {
		color: var(--bone-100);
	}
	/* Open state — same surface as the popover so the trigger
	   reads as the popover's anchor handle rather than a separate
	   chip floating in the topbar. */
	.dl-dock-trigger.open {
		background: var(--ink-050);
		border-color: var(--ink-300);
		color: var(--bone-100);
	}
	/* Notification dot for completed/errored downloads the user
	   hasn't seen yet. Smaller than the active-count badge so the
	   two states are visually distinct: badge = "in progress",
	   dot = "ready for you". */
	.dl-dot {
		position: absolute;
		inset-block-start: -5px;
		inset-inline-end: -5px;
		inline-size: 8px;
		block-size: 8px;
		background: var(--accent);
		border-radius: 50%;
		box-shadow: 0 0 0 2px var(--ink-000);
	}
	.dl-icon {
		position: relative;
		display: inline-flex;
	}
	/* With a speed beside the icon the trigger grows to hold it, the
	   icon keeping the inset it has in the square. */
	.dl-dock-trigger.has-speed {
		inline-size: auto;
		padding-inline: 9px 10px;
	}
	/* How fast the running downloads are going, beside the icon. Mono
	   tabular figures so the width does not jitter as the number moves. */
	.dl-speed {
		margin-inline-start: 0.375rem;
		/* Wide enough for the longest reading ("123.4 MB/s"), so the
		   trigger keeps one width while the number changes. */
		min-inline-size: 10ch;
		text-align: end;
		font-family: var(--font-mono);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: var(--accent);
	}
	.dl-badge {
		position: absolute;
		inset-block-start: -7px;
		inset-inline-end: -7px;
		min-inline-size: 1rem;
		block-size: 1rem;
		padding: 0 4px;
		background: var(--accent);
		color: var(--ink-000);
		border-radius: 999px;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		font-weight: 600;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}
	/* Popover — opaque surface so list contents read clearly without
	   page imagery bleeding through the rows. Same radius/border/
	   shadow vocabulary as the topbar search-preview. */
	.dl-dock-pop {
		position: absolute;
		inset-block-start: calc(100% + var(--space-2));
		inset-inline-end: 0;
		/* Wide enough that the widest episode label a show of 1100
		   episodes gives a row, a range from a later episode ("Ep 1098
		   (1090 of 1092)"), leaves more than 32px of the title on show
		   in every locale, in the faces the app ships, with wider letter
		   spacing and a list long enough to scroll (its scrollbar takes
		   from every row). The tightest is Russian, at 44px; 28rem left
		   it 28px (electron/e2e/download-dock-rows.spec.ts). */
		inline-size: 29rem;
		max-block-size: 28rem;
		overflow-x: hidden;
		overflow-y: auto;
		padding: var(--space-2);
		background: var(--ink-050);
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-card);
		box-shadow: 0 18px 36px -12px rgb(0 0 0 / 0.6);
		z-index: 50;
	}
	.dl-dock-empty {
		margin: 0;
		padding: var(--space-3) var(--space-2);
		color: var(--bone-300);
		font-family: var(--font-body);
		font-size: var(--type-meta);
		text-align: center;
	}
	.dl-dock-list {
		list-style: none;
		padding: 0;
		margin: 0;
		display: flex;
		flex-direction: column;
	}
	/* One row per item, one line, browser-style: the text first, then
	   where the download stands (bar, Queued label or failure mark) and
	   the icon-only actions at the inline-end. The title gives way, with
	   an ellipsis, to everything after it. The row wraps only for an
	   ended download's report, which takes a line of its own under it. */
	.dl-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-control);
		transition: background var(--dur-fast) var(--ease-out-soft);
		min-inline-size: 0;
		overflow: hidden;
	}
	.dl-row:hover {
		background: color-mix(in oklab, var(--bone-100) 6%, transparent);
	}
	.dl-row + .dl-row {
		border-block-start: 1px solid color-mix(in oklab, var(--ink-200) 50%, transparent);
	}
	/* The text takes the room the row's other parts leave, from a basis
	   of zero: the row places its parts on lines by their basis before
	   anything shrinks, so a text sized by its title made a long title
	   wrap the row, and the bar or the actions went under it. From zero
	   it never does, and the title is cut instead. Every row's text
	   starts at the inline-start, and its state and actions end the line
	   at the same place on every row. */
	.dl-row-text {
		display: inline-flex;
		flex: 1 1 0;
		min-inline-size: 0;
		align-items: baseline;
		gap: var(--space-2);
		overflow: hidden;
	}
	.dl-row-title {
		font-family: var(--font-body);
		font-size: var(--type-meta);
		font-weight: 500;
		color: var(--bone-100);
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dl-row-sep {
		color: var(--bone-400);
		flex-shrink: 0;
	}
	.dl-row-audio {
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-200);
		white-space: nowrap;
		flex-shrink: 0;
	}
	/* The episode moves as episodes land: digits of one width keep the
	   row's title from shifting beside it. */
	.dl-row-ep {
		font-family: var(--font-body);
		font-size: var(--type-meta);
		font-variant-numeric: tabular-nums;
		color: var(--brand);
		white-space: nowrap;
		flex-shrink: 0;
	}
	/* Read by assistive technology, not shown: the row's bar, its Queued
	   label and its failure mark say the same to the eye. */
	.dl-sr {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
		border: 0;
	}
	/* At least the bar's width, so the label starts where a running
	   row's bar does and a queued title is cut where a running one is;
	   wider when a translation needs it, instead of overflowing. */
	.dl-row-queued {
		flex-shrink: 0;
		min-inline-size: 5rem;
		white-space: nowrap;
		font-family: var(--font-body);
		font-size: var(--type-micro);
		color: var(--bone-300);
		text-align: end;
	}

	.dl-row-bar {
		position: relative;
		/* Fixed width so every row's bar matches regardless of title
		   length — previously this was `flex: 1 1 auto`, which made
		   short-title rows show a wide sweep and truncated-title
		   rows show a narrow sweep. The text takes the free room; the
		   bar sits at the line's end, before the cancel. */
		flex-shrink: 0;
		inline-size: 5rem;
		block-size: 2px;
		background: color-mix(in oklab, var(--ink-200) 60%, transparent);
		border-radius: 999px;
		overflow: hidden;
	}
	.dl-row-bar-indet span {
		position: absolute;
		inset-block: 0;
		inline-size: 30%;
		background: var(--accent);
		animation: dl-indet 1.4s var(--ease-in-out) infinite;
	}
	@keyframes dl-indet {
		0% {
			inset-inline-start: -30%;
		}
		100% {
			inset-inline-start: 100%;
		}
	}
	/* Reduced motion: the sweep comes off (tokens.css), and a chunk left
	   at the start of the track would read as progress stuck part-way.
	   The whole track takes the colour at part strength instead. */
	@media (prefers-reduced-motion: reduce) {
		.dl-row-bar-indet span {
			inset-inline-start: 0;
			inline-size: 100%;
			opacity: 0.6;
		}
	}
	/* What an ended download still has to say — the already-here
	   report, the claim refusal with the path to delete — rendered as
	   the row's second line, visible without hover so touch and
	   keyboard users read it too. */
	.dl-row-report {
		flex-basis: 100%;
		min-inline-size: 0;
		font-size: var(--type-micro);
		color: var(--bone-300);
		overflow-wrap: anywhere;
	}
	.dl-row-error {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 1.25rem;
		block-size: 1.25rem;
		background: color-mix(in oklab, var(--accent-oxblood) 25%, transparent);
		border-radius: 50%;
		color: var(--accent-oxblood);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		font-weight: 700;
		flex-shrink: 0;
		cursor: help;
	}
	.dl-row-act {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 1.75rem;
		block-size: 1.75rem;
		padding: 0;
		background: transparent;
		border: 0;
		border-radius: var(--radius-control);
		color: var(--bone-300);
		cursor: pointer;
		flex-shrink: 0;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.dl-row-act:hover {
		color: var(--bone-100);
		background: color-mix(in oklab, var(--bone-100) 10%, transparent);
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.dl-row-bar span {
			forced-color-adjust: none;
			background: Highlight;
			/* Whole, not dimmed as under reduced motion: the theme's
			   highlight keeps the contrast it promises. */
			opacity: 1;
		}
	}
</style>
