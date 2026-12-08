<!--
  The franchise page while its answer is being read: the page's own
  frame in placeholder fills, as a show's page draws while it loads
  (routes/anime/[id]). The frame is the page's, not a copy of it
  (`./FranchiseFrame.svelte`): the hero band, which draws its own
  placeholder when it has no artwork, and where the masthead, its
  poster and its text stand.

  Where a show page's answer has named the franchise and the order
  already (`./franchise-preview`), the masthead is the page's own
  (`./FranchiseMasthead.svelte`), its words drawn as bars: the name and
  the note about the order wrap where the page's will, at any window,
  in any language and in whatever font the machine has, so the first
  rows under them stand where the page then puts its rows. With nothing
  naming the franchise yet, it draws only the band and the poster's
  frame, which no word moves: how many lines the name takes, and so
  where everything under it stands, is not known. It says nothing the
  answer has not said: no count, no rows' titles, and no name but the
  one the show page's answer gave.

  It arrives only once the read has lasted a beat, as the player's
  start veil's loader does (`$lib/play/StartVeil.svelte`): a franchise
  the backend already holds answers within a few frames, and a
  placeholder flashed for those would be noise. The beat is the
  app-wide `.after-beat` (`tokens.css`), a transition delay that
  reduced motion keeps while it takes the pulse off. It is not a rule
  of this component's own: this stylesheet can land after the
  component is drawn, and the beat has to hold from the first frame.
-->
<script lang="ts">
	import FranchiseFrame from './FranchiseFrame.svelte';
	import FranchiseMasthead from './FranchiseMasthead.svelte';
	import type { FranchisePreview } from './franchise-preview';

	let {
		preview
	}: {
		/** What a show page's answer said of the franchise, or null. */
		preview: FranchisePreview | null;
	} = $props();
</script>

<div class="franchise after-beat" aria-busy="true">
	<FranchiseFrame art={null}>
		{#snippet heading()}
			{#if preview}
				<FranchiseMasthead
					waiting
					name={preview.name}
					order={preview.order}
					start={{ href: null, resume: false }}
				/>
			{/if}
		{/snippet}

		{#if preview}
			<section class="main-story">
				<div class="eyebrow section-eyebrow slot"><span class="fill bar eyebrow-bar"></span></div>
				<div class="story-list">
					{#each [0, 1, 2] as i (i)}
						<div class="story-item">
							<div class="story-row">
								<span class="fill row-num"></span>
								<span class="fill row-poster"></span>
								<span class="row-text">
									<span class="fill bar row-title"></span>
									<span class="fill bar row-meta"></span>
								</span>
							</div>
						</div>
					{/each}
				</div>
			</section>
		{/if}
	</FranchiseFrame>
</div>

<style>
	/* The band and where the masthead, its poster and its text stand
	   are the frame's (`./FranchiseFrame.svelte`), and the masthead's
	   words are the page's own (`./FranchiseMasthead.svelte`): nothing
	   of them is stated here. What follows is the rows under them,
	   restated from `FranchiseView.svelte`, whose styles are scoped to
	   it. `electron/e2e/franchise-loading.spec.ts` and
	   `franchise-placeholder-wrap.spec.ts` measure the two against each
	   other. */
	/* — The rows' heading, as a slot. It wears the app's own `.eyebrow`
	   (tokens.css). An empty box has no line in it: the zero-width space
	   gives the slot the one line of its font, and the baseline the
	   page's heading has. */
	.slot::before {
		content: '\200b';
	}
	/* That empty item is still an item: the eyebrow's own gap would
	   set its bar in from the others. */
	.slot {
		gap: 0;
	}
	.main-story {
		padding-inline: var(--space-8);
		margin-block: var(--space-7);
	}
	.section-eyebrow {
		margin-block-end: var(--space-4);
	}
	.story-list {
		display: grid;
		max-inline-size: 60rem;
		border-block-start: 1px solid var(--ink-200);
	}
	.story-row {
		display: grid;
		grid-template-columns: 4.5rem 3.5rem minmax(0, 1fr) 9rem;
		gap: var(--space-4);
		align-items: center;
		padding-block: var(--space-3);
		padding-inline: var(--space-2) var(--space-4);
		border-inline-start: 2px solid transparent;
	}
	.story-item {
		border-block-end: 1px solid var(--ink-200);
	}
	.row-num {
		justify-self: end;
		inline-size: 2.5rem;
		block-size: 2rem;
		border-radius: 2px;
	}
	.row-poster {
		aspect-ratio: var(--poster-aspect);
		border-radius: calc(var(--radius-card) - 2px);
	}
	.row-text {
		display: grid;
		gap: var(--space-2);
		min-inline-size: 0;
	}

	/* — The fills, and their pulse: the show page's. The band's fill
	   and the poster's are the frame's own. */
	.fill {
		background: var(--ink-100);
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	.bar {
		display: block;
		flex: none;
		block-size: 0.75rem;
		border-radius: 2px;
	}
	.eyebrow-bar {
		inline-size: 9rem;
	}
	.row-title {
		inline-size: 55%;
		block-size: 1rem;
	}
	.row-meta {
		inline-size: 30%;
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
	/* A forced-colours theme paints every fill in its canvas colour,
	   and a placeholder drawn by fills alone would leave the page
	   looking empty while it loads. There each part draws its outline
	   in the theme's grey text colour instead, as on a show's page. */
	@media (forced-colors: active) {
		.fill {
			border: 1px solid GrayText;
		}
	}
</style>
