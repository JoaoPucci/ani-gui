<!--
  DubSlip — the play page's note about an episode's audio, with the
  video sources on. It takes the guess slip's place and look
  (GuessSlip.svelte): attached to the now-playing row under the player,
  never over the picture, never in fullscreen.

  What it says is $lib/play/dub-caught's: a dub play found to be the
  original audio, with one button, "Look for the dub"; while that looks
  the button is busy and the slip cannot be hidden, so the answer has
  somewhere to land; then the dub found, or no dub and the subtitles
  playing. Auto-play onto an episode with no dub opens it on that last
  sentence. Every state stays until hidden. It never names a source, a
  check or a site.

  It keeps the height of its tallest state while it is up: the answer
  is shorter than the question, and a slip that shrank would move the
  row under the player. The button the viewer pressed leaves with the
  answer, so their place moves to the one control left.
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { slide } from '$lib/motion/transitions';
	import { dubSlipAria, dubSlipCopy, type DubSlip } from '$lib/play/dub-caught';
	import { DubSlipKeeper, focusFollows } from '$lib/play/dub-slip-keeper';

	let {
		slip,
		waiting = false,
		single = false,
		onlook,
		onhide
	}: {
		slip: Exclude<DubSlip, 'hidden'>;
		/** The show is one video: the slip names no episode. */
		single?: boolean;
		/** Another action holds the page (a switch to another episode):
		 *  the look waits with the rest. */
		waiting?: boolean;
		/** "Look for the dub". */
		onlook: () => void;
		onhide: () => void;
	} = $props();

	const copy = $derived(dubSlipCopy(slip, single));
	const looking = $derived(slip === 'looking');

	let slipEl = $state<HTMLElement | null>(null);
	let hideEl = $state<HTMLButtonElement | null>(null);
	let floor = $state(0);
	// Its height and the focus after a look ($lib/play/dub-slip-keeper).
	const keeper = new DubSlipKeeper();
	$effect(() => {
		const now = slip;
		const el = slipEl;
		if (!el) return;
		untrack(() => {
			const kept = keeper.settle(now, el.offsetHeight);
			floor = kept.floor;
			if (kept.refocus)
				void tick().then(() => {
					if (focusFollows(document.activeElement, document.body, el)) hideEl?.focus();
				});
		});
	});
</script>

<aside
	class="dub-slip"
	aria-label={dubSlipAria(single)}
	data-testid="dub-slip"
	data-state={slip}
	bind:this={slipEl}
	style:min-block-size={floor > 0 ? `${floor}px` : undefined}
	out:slide={{ duration: 180 }}
>
	<svg class="mark" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
		{#if slip === 'found'}
			<path
				d="M5 12.5l4.5 4.5L19 7.5"
				fill="none"
				stroke="currentColor"
				stroke-width="2.25"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		{:else if slip === 'not_found'}
			<!-- A frame with two lines of text along its foot: subtitles. -->
			<rect
				x="3.5"
				y="5.5"
				width="17"
				height="13"
				rx="2"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
			/>
			<path
				d="M7 12.5h4M13.5 12.5H17M7 15.5h7"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
				stroke-linecap="round"
			/>
		{:else}
			<!-- A speaker, for the audio in question. -->
			<path
				d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z M15 9.2a4 4 0 0 1 0 5.6 M17.6 6.8a7.4 7.4 0 0 1 0 10.4"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		{/if}
	</svg>
	<p class="text">{copy?.text}</p>
	{#if copy?.action}
		<span class="actions">
			<button
				type="button"
				class="act act-strong"
				aria-disabled={looking || waiting}
				aria-busy={looking}
				onclick={() => {
					if (waiting) return;
					if (keeper.press(slip)) onlook();
				}}
			>
				{#if looking}
					<span class="spin" aria-hidden="true"></span>
				{/if}
				{copy.action}
			</button>
		</span>
	{/if}
	{#if !looking}
		<button
			type="button"
			class="hide"
			aria-label={m.play_link_hide_aria()}
			bind:this={hideEl}
			onclick={onhide}
		>
			<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"
				><path
					d="M6 6 18 18 M18 6 6 18"
					fill="none"
					stroke="currentColor"
					stroke-width="2.25"
					stroke-linecap="round"
				/></svg
			>
		</button>
	{/if}
</aside>

<style>
	/* The guess slip's box, rule for rule (GuessSlip.svelte): the two
	   share one place under the player and read as one family. */
	.dub-slip {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-3);
		min-inline-size: 0;
		min-block-size: 2.5rem;
		margin-block-end: calc(var(--space-3) - var(--space-7));
		padding-block: var(--space-1);
		padding-inline: var(--space-4) 2.75rem;
		border: 1px solid var(--ink-200);
		border-inline-start: 2px solid color-mix(in oklab, var(--accent) 70%, transparent);
		border-radius: var(--radius-control);
		background: color-mix(in oklab, var(--accent) 5%, var(--ink-050));
		font-size: var(--type-meta);
		line-height: var(--leading-prose);
		color: var(--bone-300);
	}
	.mark {
		flex: none;
		color: color-mix(in oklab, var(--accent) 85%, var(--bone-100));
	}
	.text,
	.actions {
		animation: slip-text-in var(--dur-med) var(--ease-out-soft) both;
	}
	/* Wraps rather than cuts: two sentences in Portuguese or Russian
	   take a second line in a narrow window. */
	.text {
		flex: 1 1 18rem;
		min-inline-size: 0;
		margin: 0;
	}
	.actions {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.act {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: 4px var(--space-3);
		border: 1px solid transparent;
		border-radius: var(--radius-pill);
		background: none;
		font: inherit;
		color: var(--bone-200);
		white-space: nowrap;
		cursor: pointer;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft);
	}
	.act-strong {
		border-color: color-mix(in oklab, var(--accent) 55%, var(--ink-300));
		color: var(--bone-100);
	}
	/* Under the mouse the edge takes the show's colour. Keyboard focus
	   changes no edge: it is the app's ring, one colour everywhere. */
	.act:hover:not([aria-disabled='true']) {
		border-color: var(--accent);
	}
	/* Busy keeps the button where it is and focusable: the answer
	   arrives in the sentence beside it. */
	.act[aria-disabled='true'] {
		color: var(--bone-300);
		cursor: progress;
	}
	.spin {
		inline-size: 0.75rem;
		block-size: 0.75rem;
		border-radius: 999px;
		border: 1.5px solid var(--ink-300);
		border-block-start-color: var(--bone-200);
		animation: slip-spin 0.9s linear infinite;
	}
	.hide {
		position: absolute;
		inset-block-start: 50%;
		inset-inline-end: var(--space-1);
		translate: 0 -50%;
		inline-size: 2rem;
		block-size: 2rem;
		display: grid;
		place-items: center;
		border: 0;
		border-radius: var(--radius-pill);
		background: none;
		color: var(--bone-400);
		cursor: pointer;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.hide:hover,
	.hide:focus-visible {
		color: var(--bone-100);
		background: var(--ink-200);
	}
	@keyframes slip-text-in {
		from {
			opacity: 0;
			transform: translateY(2px);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	@keyframes slip-spin {
		to {
			rotate: 1turn;
		}
	}
	/* Still under reduced motion: a ring three quarters drawn says busy
	   without turning. */
	@media (prefers-reduced-motion: reduce) {
		.text,
		.actions,
		.spin {
			animation: none;
		}
	}
</style>
