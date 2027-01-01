<!--
  DownloadBar — full-width status strip across the bottom edge of
  the viewport while one or more downloads are in flight. Modelled
  on Android Studio's status-bar pattern: indeterminate progress +
  adaptive label + Cancel-all X, all clustered on the right side
  of the strip; the rest of the strip is empty (frosted black).

  The bar sits below the rail in z-index so the rail visually
  covers the leftmost portion of the strip background. Content is
  right-aligned, so the controls never land under the rail.

  Label is driven by formatDownloadBarLabel — 1 item gets the
  episode (with range progress when known); 2+ items get a count.
  Long anime titles are truncated with an ellipsis.

  Cancel-all uses the same `window.confirm` pattern as the per-item
  cancel in DownloadDock for consistency. Bypasses if the user
  hits Escape — no item is touched.
-->
<script lang="ts">
	import { fly } from '$lib/motion/transitions';
	import { cubicOut } from 'svelte/easing';
	import { downloadStore } from '$lib/download/store.svelte';
	import { formatDownloadBarLabel } from '$lib/download/bar-label';
	import { formatSpeed, totalSpeed } from '$lib/download/speed';
	import { m } from '$lib/paraglide/messages';

	const active = $derived(downloadStore.active);
	const visible = $derived(active.length > 0);
	const label = $derived(formatDownloadBarLabel(active));
	const speed = $derived(totalSpeed(active));

	function cancelAll() {
		const count = active.length;
		if (count === 0) return;
		// Same single-prompt pattern as DownloadDock's per-item cancel
		// but properly Paraglide-localised (the dock's literal is a
		// pre-existing miss; this surface ships its translations).
		const msg =
			count === 1
				? m.download_bar_cancel_confirm_single({ title: active[0].title })
				: m.download_bar_cancel_confirm_multi({ count });
		const ok = typeof window !== 'undefined' ? window.confirm(msg) : true;
		if (!ok) return;
		// Snapshot ids first so the array can mutate during the loop
		// without skipping the second half (downloadStore.cancel removes
		// items synchronously from `items`, which would shift indices).
		const ids = active.map((i) => i.id);
		for (const id of ids) downloadStore.cancel(id);
	}
</script>

{#if visible}
	<aside
		class="dl-bar"
		aria-label={m.download_bar_aria_label()}
		transition:fly={{ y: 16, duration: 220, easing: cubicOut }}
	>
		<span class="dl-bar-progress" aria-hidden="true">
			<span></span>
		</span>
		<span class="dl-bar-label">
			{#if label?.kind === 'video'}
				<span class="dl-bar-title">{label.title}</span>
			{:else if label?.kind === 'single'}
				<span class="dl-bar-title">{label.title}</span>
				<span class="dl-bar-sep" aria-hidden="true">·</span>
				<span class="dl-bar-suffix">
					{m.download_bar_ep_label_single({ episode: label.episode })}
				</span>
			{:else if label?.kind === 'single-range-progress'}
				<span class="dl-bar-title">{label.title}</span>
				<span class="dl-bar-sep" aria-hidden="true">·</span>
				<span class="dl-bar-suffix">
					{m.download_bar_ep_label_range_progress({
						current: label.currentEp,
						total: label.total
					})}
				</span>
			{:else if label?.kind === 'single-range-place'}
				<span class="dl-bar-title">{label.title}</span>
				<span class="dl-bar-sep" aria-hidden="true">·</span>
				<span class="dl-bar-suffix">
					{m.download_bar_ep_label_range_place({
						episode: label.episode,
						position: label.position,
						total: label.total
					})}
				</span>
			{:else if label?.kind === 'single-range-static'}
				<span class="dl-bar-title">{label.title}</span>
				<span class="dl-bar-sep" aria-hidden="true">·</span>
				<span class="dl-bar-suffix">
					{m.download_bar_ep_label_range_static({ episode: label.episode })}
				</span>
			{:else if label?.kind === 'multi'}
				<span class="dl-bar-suffix">
					{m.download_bar_label_multi({ count: label.episodeCount })}
				</span>
			{:else if label?.kind === 'multi-queued'}
				<span class="dl-bar-suffix">
					{m.download_bar_label_multi_queued({
						count: label.episodeCount,
						queued: label.queued
					})}
				</span>
			{/if}
		</span>
		{#if speed !== null}
			<span class="dl-bar-speed">{formatSpeed(speed)}</span>
		{/if}
		<button
			type="button"
			class="dl-bar-cancel"
			onclick={cancelAll}
			aria-label={m.download_bar_cancel_all_aria_label()}
			title={m.download_bar_cancel_all_title()}
		>
			<svg viewBox="0 0 24 24" aria-hidden="true">
				<path
					d="M6 6l12 12M18 6 6 18"
					stroke="currentColor"
					stroke-width="2"
					fill="none"
					stroke-linecap="round"
				/>
			</svg>
		</button>
	</aside>
{/if}

<style>
	.dl-bar {
		/* Full-viewport-wide strip across the bottom edge. Rail sits
		   at z-index 20; we sit below at 10 so the rail visually
		   covers our leftmost ~rail-width. Content is right-aligned
		   via justify-content so the controls live in the
		   rail-clear zone regardless of viewport width.
		   `pointer-events: none` on the container so the empty left
		   half of the strip doesn't intercept clicks meant for the
		   page underneath (player controls, scroll, etc.) — the
		   cancel button re-enables pointer events on itself. The
		   visible black band is purely a paint surface. */
		position: fixed;
		inset-inline: 0;
		inset-block-end: 0;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--space-3);
		padding-block: var(--space-2);
		padding-inline: var(--space-4);
		min-block-size: 2rem;
		pointer-events: none;
		/* Black, slightly transparent. Lets a hint of the page below
		   bleed through so the bar reads as overlay, not opaque slab. */
		background: color-mix(in oklab, #000 80%, transparent);
		backdrop-filter: blur(8px);
		-webkit-backdrop-filter: blur(8px);
		color: var(--bone-200);
		border-block-start: 1px solid color-mix(in oklab, var(--bone-100) 8%, transparent);
		font-family: var(--font-body);
		font-size: var(--type-meta);
	}
	.dl-bar-progress {
		position: relative;
		flex-shrink: 0;
		inline-size: 8rem;
		block-size: 3px;
		background: color-mix(in oklab, var(--bone-100) 14%, transparent);
		border-radius: 999px;
		overflow: hidden;
	}
	.dl-bar-progress span {
		position: absolute;
		inset-block: 0;
		inline-size: 30%;
		/* Use --brand (saffron-orange) rather than --accent — the
		   accent token cycles per-show, so the bar would flicker
		   between blue/jade/etc. as the user navigates. --brand is
		   the stable identity colour for downloads. */
		background: var(--brand, currentColor);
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
		.dl-bar-progress span {
			inset-inline-start: 0;
			inline-size: 100%;
			opacity: 0.6;
		}
	}
	.dl-bar-label {
		/* The label is composed: title + separator + episode marker.
		   Only the title truncates — the "Ep N" / "Ep N of M" / "Ep N (K of M)" suffix
		   should always be readable, so we put a max-width on the
		   title alone and keep the separator + suffix non-shrinking. */
		display: inline-flex;
		align-items: baseline;
		gap: 0.35rem;
		min-inline-size: 0;
		color: var(--bone-100);
	}
	.dl-bar-title {
		max-inline-size: 16rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dl-bar-sep {
		flex-shrink: 0;
		color: var(--bone-400);
	}
	/* The episode and the count move as episodes land: digits of one
	   width keep the label from shifting. */
	.dl-bar-suffix {
		flex-shrink: 0;
		white-space: nowrap;
		color: var(--brand);
		font-variant-numeric: tabular-nums;
	}
	/* The running downloads' total speed; mono tabular figures so the
	   bar does not shift as the number moves. */
	.dl-bar-speed {
		flex-shrink: 0;
		/* Wide enough for the longest reading, so the bar keeps one
		   layout while the number changes. */
		min-inline-size: 10ch;
		text-align: end;
		white-space: nowrap;
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: var(--brand);
	}
	.dl-bar-cancel {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 1.5rem;
		block-size: 1.5rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-control);
		background: transparent;
		color: var(--bone-300);
		cursor: pointer;
		/* Re-enable pointer events — the container disables them so
		   empty bar space doesn't swallow page clicks; the button
		   itself still needs to receive them. */
		pointer-events: auto;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}
	.dl-bar-cancel:hover {
		background: color-mix(in oklab, var(--bone-100) 12%, transparent);
		color: var(--bone-100);
	}
	.dl-bar-cancel:active {
		transform: scale(0.94);
	}
	.dl-bar-cancel svg {
		inline-size: 0.95rem;
		block-size: 0.95rem;
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.dl-bar-progress span {
			forced-color-adjust: none;
			background: Highlight;
			/* Whole, not dimmed as under reduced motion: the theme's
			   highlight keeps the contrast it promises. */
			opacity: 1;
		}
	}
</style>
