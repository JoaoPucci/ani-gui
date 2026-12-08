<!--
  The franchise page's masthead words: the eyebrow, the franchise's
  name, the button row and the line about the watch order. The page
  (`FranchiseView.svelte`) draws them, and so does its placeholder
  (`FranchiseSkeleton.svelte`) while the page's answer is read, from
  what a show page's answer already said (`./franchise-preview`).

  They are one component so the placeholder sets the page's own words
  in the page's own boxes and fonts, and wraps them where the page
  will, at any window, in any language and whatever font the machine
  draws them in: the rows under the masthead then stand where the page
  puts them. A placeholder that held one line for each moved them by a
  line whenever the name or the note wrapped.

  Waiting, each run of words is drawn as the bar it stands for, a fill
  laid under its glyphs line by line, and the glyphs are not drawn; the
  button is a filled box of the button's size, the link a run of
  words. Nothing in it can be pressed, and it is hidden from screen
  readers: the region around it says it is busy.

  The button row is one line, the button and, beside it on the page,
  the caption of the title being watched, which the placeholder cannot
  know of: the caption gives up width rather than take the row onto a
  second line.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import type { WatchOrder } from '$lib/api';
	import { m } from '$lib/paraglide/messages';

	let {
		name,
		order,
		total = null,
		start,
		caption,
		waiting = false
	}: {
		/** The franchise's name. */
		name: string;
		/** The order the note is about. */
		order: WatchOrder;
		/** How many titles the page lists, where it says. */
		total?: number | null;
		/** The button: where it leads and whether it resumes. Null for none. */
		start: { href: string | null; resume: boolean } | null;
		/** What stands beside the button: the title being watched. */
		caption?: Snippet;
		/** Drawn as the placeholder's bars. */
		waiting?: boolean;
	} = $props();
</script>

{#snippet play()}
	<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"
		><path d="M8 5v14l11-7z" fill="currentColor" /></svg
	>
	<span class="words"
		>{start?.resume ? m.watchorder_franchise_resume() : m.watchorder_franchise_start()}</span
	>
{/snippet}

{#snippet note()}
	<span class="words"
		>{order === 'linked'
			? m.watchorder_franchise_order_note_linked()
			: m.watchorder_franchise_order_note_released()}</span
	>
	{#if waiting}
		<span class="text-link"><span class="words">{m.watchorder_franchise_order_change()}</span></span
		>
	{:else}
		<a class="text-link" href={resolve('/settings')}>{m.watchorder_franchise_order_change()}</a>
	{/if}
{/snippet}

{#snippet words()}
	<p class="eyebrow">
		<span class="eyebrow-key"><span class="words">{m.watchorder_franchise_eyebrow()}</span></span>
		{#if total !== null}
			<span class="eyebrow-rule" aria-hidden="true"></span>
			<span class="eyebrow-value"
				><span class="words">{m.watchorder_franchise_count({ count: total })}</span></span
			>
		{/if}
	</p>
	<svelte:element this={waiting ? 'p' : 'h1'} class="title"
		><span class="words">{name}</span></svelte:element
	>
	<div class="actions">
		{#if start}
			{#if waiting || start.href === null}
				<span class="btn">{@render play()}</span>
			{:else}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller resolves it -->
				<a class="btn btn-glass" style:--btn-glow="var(--accent)" href={start.href}
					>{@render play()}</a
				>
			{/if}
		{/if}
		{@render caption?.()}
	</div>
	<!-- The tour's anchors are the page's alone, written out so the
	     onboarding check finds each once (tests/arch/onboarding_places). -->
	{#if waiting}
		<p class="order-note">{@render note()}</p>
	{:else}
		<p class="order-note" data-onboard="franchise-order">{@render note()}</p>
	{/if}
{/snippet}

<!-- The words, as one box for the page's tour to light up. It adds
     nothing to the frame: no rule names it. -->
{#if waiting}
	<div class="words-box pending" aria-hidden="true">{@render words()}</div>
{:else}
	<div class="words-box" data-onboard="franchise-masthead">{@render words()}</div>
{/if}

<style>
	.title {
		margin: var(--space-3) 0 var(--space-5);
		font-family: var(--font-display);
		font-style: italic;
		/* Stated, not left to the heading's default: the placeholder
		   sets the name in a paragraph, and the two must be the same
		   width to wrap alike. */
		font-weight: 700;
		font-size: clamp(2rem, 4vw, var(--type-display-xl));
		line-height: var(--leading-tight);
		letter-spacing: var(--tracking-display);
		overflow-wrap: anywhere;
		text-wrap: balance;
	}
	/* One line: the caption beside the button gives up width first
	   (`FranchiseView.svelte`), so the row is as tall with it as the
	   placeholder's button alone. */
	.actions {
		display: flex;
		flex-wrap: nowrap;
		align-items: center;
		gap: var(--space-4);
		min-inline-size: 0;
	}
	.btn {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-5);
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		font-weight: 600;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		white-space: nowrap;
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-control);
	}
	.text-link {
		margin-inline-start: var(--space-2);
		font-weight: 600;
		color: var(--bone-100);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--bone-100) 30%, transparent);
		text-underline-offset: 0.25em;
	}
	.order-note {
		margin: var(--space-4) 0 0;
		font-size: var(--type-meta);
		color: var(--bone-300);
	}

	/* — Waiting: the same boxes, drawn as the show page's placeholder
	   fills and pulsing with them. Each run of words is a bar under
	   its own glyphs, cut where the line breaks, so a wrapped line is
	   two bars; the glyphs and the link's underline are not drawn. */
	/* Held, not drawn: nothing in it can be selected, and a theme that
	   forces colours keeps the glyphs transparent rather than paint
	   them in its text colour (the forced-colours block below draws an
	   outline in place of the fill). */
	.pending {
		user-select: none;
	}
	.pending .words {
		forced-color-adjust: none;
		color: transparent;
		background: linear-gradient(var(--ink-100), var(--ink-100)) 0 50% / 100% var(--bar, 0.75rem)
			no-repeat;
		-webkit-box-decoration-break: clone;
		box-decoration-break: clone;
		border-radius: 2px;
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	.pending .title {
		--bar: 0.72em;
	}
	/* No underline, rather than a transparent one: a theme that forces
	   colours would paint its colour. Drawn or not, it takes no room. */
	.pending .text-link {
		text-decoration: none;
	}
	.pending .btn {
		border-color: transparent;
		background: var(--ink-100);
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	.pending .btn > * {
		visibility: hidden;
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
	/* A forced-colours theme paints every fill in its canvas colour:
	   there each bar and the button draw their outline in the theme's
	   grey text colour instead, as on a show's page. The words keep
	   their own colours there, transparent, so their fill is taken off
	   by hand. */
	@media (forced-colors: active) {
		.pending .words,
		.pending .btn {
			outline: 1px solid GrayText;
			outline-offset: -1px;
		}
		.pending .words {
			background: none;
		}
	}
</style>
