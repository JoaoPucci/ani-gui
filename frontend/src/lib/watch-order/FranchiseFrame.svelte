<!--
  The franchise page's frame: the show page's hero band
  ($lib/hero/HeroBand.svelte) and, rising into its foot, a masthead of
  a poster and a column of text, with the rest of the page under it.

  Both things the franchise route draws in this frame use it: the page
  (`FranchiseView.svelte`) and the placeholder it draws while its
  answer is being read (`FranchiseSkeleton.svelte`). The rules that
  place the band, the masthead, the poster and the text are stated
  here once, so a change to where the page stands moves the
  placeholder with it. The placeholder used to restate them, and stood
  in the old frame when the page's was changed.

  `art` is null while the answer is out. The band then draws its own
  placeholder, as on a show's page while the show loads, and the
  poster's frame pulses with it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	import type { HeroImageInput } from '$lib/hero/framing';
	import HeroBand from '$lib/hero/HeroBand.svelte';

	let {
		art,
		poster,
		heading,
		children
	}: {
		/** The band's artwork, or null while the page's answer is out. */
		art: HeroImageInput | null;
		/** What stands in the poster's frame. */
		poster?: Snippet;
		/** The masthead's text. */
		heading: Snippet;
		/** The page under the masthead. */
		children: Snippet;
	} = $props();
</script>

<HeroBand {art} />

<div class="content">
	<section class="masthead">
		<div class="poster-frame" class:waiting={art === null}>{@render poster?.()}</div>
		<div class="masthead-text">{@render heading()}</div>
	</section>
	{@render children()}
</div>

<style>
	.content {
		max-inline-size: 90rem;
		margin-inline: auto;
		padding-block-end: var(--space-8);
	}
	.masthead {
		position: relative;
		display: grid;
		grid-template-columns: minmax(10rem, 13rem) 1fr;
		gap: var(--space-7);
		align-items: end;
		/* Into the band's foot, as far as the show page's masthead rises
		   into its own. The poster rides up onto the foot (.poster-frame);
		   the words do not (.masthead-text). */
		margin-block-start: calc(-1 * var(--hero-masthead-rise));
		padding-inline: var(--space-8);
	}
	.poster-frame {
		position: relative;
		/* At the masthead's head, on the band's foot, however tall the
		   text beside it runs: bottom-aligned with a text column taller
		   than itself, it sat wholly below the band. */
		align-self: start;
		aspect-ratio: var(--poster-aspect);
		overflow: hidden;
		border-radius: var(--radius-card);
		background: var(--ink-100);
		box-shadow:
			0 1px 0 1px color-mix(in oklab, var(--accent) 40%, transparent),
			0 24px 48px -16px rgb(0 0 0 / 0.7);
	}
	/* While the answer is out the frame is the poster's placeholder: the
	   show page's, pulsing as its band does. */
	.poster-frame.waiting {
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
	.masthead-text {
		min-inline-size: 0;
		/* The words start where the band ends. The masthead's rise takes
		   it across the gap the band's frame leaves beneath it
		   ($lib/hero/HeroBand.svelte: --space-7 and the topbar's height)
		   and on over the band's foot; this is that last part, given
		   back to the text, so it is read over the page and never over
		   the image, whatever the image is. A margin, not padding: the
		   box the page's tour lights up is the words' own, and the page
		   marks it just inside this one (`FranchiseMasthead.svelte`). */
		margin-block-start: calc(var(--hero-masthead-rise) - var(--space-7) - var(--topbar-h));
	}
	@media (max-width: 1100px) {
		.masthead {
			grid-template-columns: 9rem 1fr;
			gap: var(--space-5);
		}
	}
	/* A forced-colours theme paints every fill in its canvas colour,
	   and drops shadows: the waiting poster would not show. There it
	   draws its outline in the theme's grey text colour, as on a show's
	   page. */
	@media (forced-colors: active) {
		.poster-frame.waiting {
			border: 1px solid GrayText;
		}
	}
</style>
