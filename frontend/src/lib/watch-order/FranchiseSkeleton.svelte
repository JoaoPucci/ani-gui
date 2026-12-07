<!--
  The franchise page while its answer is being read: the page's own
  frame in placeholder fills, as a show's page draws while it loads
  (routes/anime/[id]). The band, the poster, the masthead's lines and
  the first rows of the main story sit where `FranchiseView.svelte`
  puts them, so nothing moves when the answer lands. It says nothing
  the answer has not said yet: no name, no count, no rows' titles.

  It arrives only once the read has lasted a beat, as the player's
  start veil's loader does (`$lib/play/StartVeil.svelte`): a franchise
  the backend already holds answers within a few frames, and a
  placeholder flashed for those would be noise. The beat is the
  app-wide `.after-beat` (`tokens.css`), a transition delay that
  reduced motion keeps while it takes the pulse off. It is not a rule
  of this component's own: this stylesheet can land after the
  component is drawn, and the beat has to hold from the first frame.
-->
<div class="franchise after-beat" aria-busy="true">
	<section class="hero">
		<div class="fill hero-fill"></div>
	</section>

	<div class="content">
		<section class="masthead">
			<div class="poster-frame fill"></div>
			<div class="masthead-text">
				<div class="line fill eyebrow-line"></div>
				<div class="line fill title-line"></div>
				<div class="line fill button-line"></div>
				<div class="line fill note-line"></div>
			</div>
		</section>

		<section class="main-story">
			<div class="line fill eyebrow-line"></div>
			<div class="story-list">
				{#each [0, 1, 2] as i (i)}
					<div class="story-row">
						<span class="fill row-num"></span>
						<span class="fill row-poster"></span>
						<span class="row-text">
							<span class="line fill row-title"></span>
							<span class="line fill row-meta"></span>
						</span>
					</div>
				{/each}
			</div>
		</section>
	</div>
</div>

<style>
	/* The frame: `FranchiseView.svelte`'s, restated, since its styles
	   are scoped to it. `electron/e2e/franchise-loading.spec.ts`
	   measures the two against each other. */
	.franchise {
		padding-block-end: var(--space-8);
	}
	.hero {
		position: relative;
		aspect-ratio: var(--hero-aspect);
		overflow: hidden;
	}
	.hero-fill {
		inline-size: 100%;
		block-size: 100%;
	}
	.content {
		max-inline-size: 90rem;
		margin-inline: auto;
	}
	.masthead {
		position: relative;
		display: grid;
		grid-template-columns: minmax(10rem, 13rem) 1fr;
		gap: var(--space-7);
		align-items: end;
		margin-block-start: -8rem;
		padding-inline: var(--space-8);
	}
	/* The page's own narrowing of the masthead, restated with it. */
	@media (max-width: 1100px) {
		.masthead {
			grid-template-columns: 9rem 1fr;
			gap: var(--space-5);
		}
	}
	.poster-frame {
		aspect-ratio: var(--poster-aspect);
		border-radius: var(--radius-card);
		/* Over the band's fill, which is the same colour: an edge keeps
		   the poster's frame apart from it. */
		box-shadow: 0 0 0 1px var(--ink-200);
	}
	.masthead-text {
		min-inline-size: 0;
	}
	.main-story {
		padding-inline: var(--space-8);
		margin-block: var(--space-7);
	}
	.story-list {
		display: grid;
		max-inline-size: 60rem;
		margin-block-start: var(--space-4);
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

	/* — The fills, and their pulse: the show page's. */
	.fill {
		background: var(--ink-100);
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	.line {
		display: block;
		block-size: 0.75rem;
		border-radius: 2px;
	}
	.masthead-text .line {
		margin-block-start: var(--space-3);
	}
	.eyebrow-line {
		inline-size: 9rem;
	}
	.title-line {
		inline-size: 60%;
		block-size: 2.5rem;
	}
	.button-line {
		inline-size: 11rem;
		block-size: 2.25rem;
	}
	.note-line {
		inline-size: 45%;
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
