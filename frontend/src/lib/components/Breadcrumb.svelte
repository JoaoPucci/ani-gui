<!--
  Breadcrumb trail — Home › Anime › Episode style.
  Reads from $lib/breadcrumb (a writable store) so each route
  contributes its own segments after data loads. The leading chevron
  preserves the back-affordance affordance the standalone BackButton
  used to provide; clicking it takes the user one hop up the trail
  (the second-to-last segment, or the last when the trail ends on a
  link; $lib/breadcrumb-up).

  Visual: pill-shaped container, chevron + segments separated by a
  middot (·) for compact spacing. A segment with no link is plain text
  in bone-100 weight 600 — it's the "you are here" cue. A trail that
  ends on a link (the player's for a film) names no current page.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { goesBack, yieldingSegment, type BreadcrumbSegment } from '$lib/breadcrumb';
	import { upFrom } from '$lib/breadcrumb-up';
	import { tooltipWhenCut } from '$lib/cut-tooltip';
	import { m } from '$lib/paraglide/messages';

	let { segments, back = null }: { segments: BreadcrumbSegment[]; back?: string | null } = $props();

	// The chevron walks "up" one level ($lib/breadcrumb-up).
	const upHref = $derived<string>(upFrom(segments));

	// The label that ellipsises first when the topbar runs short. A
	// label carries its whole text as a tooltip while it is cut, so a
	// cut one can be read ($lib/cut-tooltip).
	const yielding = $derived(yieldingSegment(segments));

	// A hop to the page behind steps back to its history entry, so it
	// comes back as it was left (the search page restores its results
	// and scroll from it); any other hop opens the page.
	function goUp(e: MouseEvent) {
		e.preventDefault();
		if (goesBack(upHref, back)) window.history.back();
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		else void goto(upHref);
	}

	function stepBack(e: MouseEvent, href: string) {
		if (!goesBack(href, back)) return;
		e.preventDefault();
		window.history.back();
	}
</script>

{#if segments.length > 0}
	<nav class="crumbs" aria-label={m.app_nav_breadcrumb_aria_label()}>
		<!-- Chevron walks the trail "up" one level. href is the parent
		     segment's URL — already an app-relative path (resolve()-d
		     by the contributing route), so the no-resolve rule's
		     pattern matcher trips on the dynamic value. -->
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a
			class="up"
			href={upHref}
			onclick={goUp}
			aria-label={m.breadcrumb_up_aria_label()}
			title={m.breadcrumb_up_aria_label()}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true">
				<path
					d="M10.5 3.5 6 8l4.5 4.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<ol>
			{#each segments as seg, i (i)}
				{#if i > 0}
					<li class="sep" aria-hidden="true">·</li>
				{/if}
				<li class:current={!seg.href} class:yields={i === yielding} class:title-slot={seg.show}>
					{#if seg.href}
						<!-- href is `/` literal or `/anime/[id]` etc; the no-resolve
						     rule pattern-matches a literal `resolve(...)` and trips
						     on the conditional, so wrap with a disable. -->
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={seg.href === '/' ? resolve('/') : seg.href}
							use:tooltipWhenCut={seg.label}
							onclick={(e) => stepBack(e, seg.href ?? '')}>{seg.label}</a
						>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					{:else}
						<span aria-current="page" use:tooltipWhenCut={seg.label}>{seg.label}</span>
					{/if}
				</li>
			{/each}
		</ol>
	</nav>
{/if}

<style>
	/* The trail shares the topbar's row with the search pill and the
	   window controls, and it is the one that gives way: with
	   `min-inline-size: 0` the row may narrow it below its full width,
	   and the label that gives way then ellipsises (the labels clip,
	   so a flex item's automatic minimum is zero for them). Without it a
	   long title at the smallest window pushed the window controls,
	   and the page with them, past the window's edge.
	   It gives way down to the title's minimum and no further: the rest
	   of the row makes room in a set order before the title is cut
	   shorter, and last the trail moves to a row of its own
	   ($lib/topbar/fold). The search pill's width does not follow the
	   trail's text; see `.topbar-search` in +layout.svelte. */
	.crumbs {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-inline-size: 0;
		padding: 0.4rem 0.6rem 0.4rem 0.4rem;
		margin-inline-start: calc(-1 * var(--space-2));
		border-radius: var(--radius-pill);
	}
	.up {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		inline-size: 1.6rem;
		block-size: 1.6rem;
		color: var(--bone-300);
		border-radius: var(--radius-pill);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.up:hover {
		color: var(--bone-100);
		background: color-mix(in oklab, var(--ink-100) 80%, transparent);
	}
	.up svg {
		inline-size: 16px;
		block-size: 16px;
	}
	ol {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		list-style: none;
		margin: 0;
		padding: 0;
		font-family: var(--font-mono);
		/* --type-meta (14px): a 12px trail felt swallowed by the
		   topbar's other elements. */
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-meta);
		min-inline-size: 0;
	}
	/* One label gives way: the show's title, or the word standing in
	   for it while the show is read, and on a trail without one the
	   longest (`yields`, from yieldingSegment). The others hold their
	   width: any share of the shrink, however small, would ellipsise
	   them. */
	li {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		min-inline-size: 0;
	}
	li.yields {
		flex-shrink: 1;
	}
	li.sep {
		color: var(--bone-400);
		font-weight: 400;
	}
	/* Ellipsis applies to the inline text node, not the flex `<li>`
	   wrapper — `text-overflow` is silently a no-op on flex
	   containers. inline-block + a max width gives the browser the
	   block context it needs to clamp. 28ch fits "Naruto:
	   Shippuuden" verbatim and softly trims anything longer
	   ("JoJo no Kimyou na Bouken Part 6: Stone Ocean" → "JoJo no
	   Kimyou na Bouken Part 6:…"). */
	li a,
	li.current span {
		display: inline-block;
		max-inline-size: 28ch;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: bottom;
	}
	li a {
		color: var(--bone-300);
		font-weight: 500;
		text-decoration: none;
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	li a:hover {
		color: var(--bone-100);
	}
	li.current span {
		color: var(--bone-100);
		font-weight: 600;
	}
	/* On a row of its own (the top bar's last step, $lib/topbar/fold)
	   the trail shares it with nothing: the title is cut by the row's
	   end alone, not by the cap that keeps it from crowding the search
	   pill on a shared row. */
	:global(.topbar[data-fold~='tworows']) li a,
	:global(.topbar[data-fold~='tworows']) li.current span {
		max-inline-size: none;
	}
	/* Tighter cap on narrow viewports — breadcrumbs share row with
	   the search pill which gets the dominant width allocation. */
	@media (max-inline-size: 720px) {
		li a,
		li.current span {
			max-inline-size: 16ch;
		}
	}
</style>
