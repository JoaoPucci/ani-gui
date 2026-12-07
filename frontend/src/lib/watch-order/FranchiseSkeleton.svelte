<!--
  The franchise page while its answer is being read: the page's own
  frame in placeholder fills, as a show's page draws while it loads
  (routes/anime/[id]). The band, the poster, each line of the masthead
  and the first rows of the main story sit where `FranchiseView.svelte`
  puts them for a name and a note that each fit one line, so the page
  lands in the frame that was waiting. Where either wraps, the page's
  masthead is a line taller than this one, and what was drawn moves by
  part of that line when the page lands (11px for a note of two lines
  at 960 wide). The name is not known yet, and how wide the note runs
  is its language's and the machine's font's. It says nothing the
  answer has not said yet: no name, no count, no rows' titles.

  Each line of text is a slot: an empty box in the page's own font for
  that line, so it is as tall as the line and sits where it will, with
  a bar drawn inside it. A bar sized by hand drifts from the line it
  stands for as soon as a font size changes with the window.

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
		<div class="hero-scrim"></div>
	</section>

	<div class="content">
		<section class="masthead">
			<div class="poster-frame fill"></div>
			<div class="masthead-text">
				<div class="eyebrow slot"><span class="fill bar eyebrow-bar"></span></div>
				<div class="title slot"><span class="fill bar title-bar"></span></div>
				<div class="actions"><span class="btn slot fill"></span></div>
				<div class="order-note slot"><span class="fill bar note-bar"></span></div>
			</div>
		</section>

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
	/* The band is the page's band with no image: the card colour, a
	   step under the bars' and the poster's. Under 1100px the
	   masthead's lines stand over it, and in their own colour they
	   would be fills on a fill. */
	.fill.hero-fill {
		inline-size: 100%;
		block-size: 100%;
		background: var(--ink-050);
	}
	/* The page's scrim over its band, which fades it into the page at
	   its foot. */
	.hero-scrim {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			180deg,
			color-mix(in oklab, var(--ink-000) 20%, transparent) 0%,
			transparent 30%,
			color-mix(in oklab, var(--ink-000) 70%, transparent) 75%,
			var(--ink-000) 100%
		);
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
		/* An edge, as the page's poster has one over its band. */
		box-shadow: 0 0 0 1px var(--ink-200);
	}
	.masthead-text {
		min-inline-size: 0;
	}
	/* — The masthead's lines and the rows' heading, as slots. The two
	   eyebrows wear the app's own `.eyebrow` (tokens.css). An empty
	   box has no line in it: the zero-width space gives each slot the
	   one line of its font, and the baseline the page's text has. */
	.slot::before {
		content: '\200b';
	}
	/* That empty item is still an item: the eyebrow's own gap would
	   set its bar in from the others. */
	.slot {
		gap: 0;
	}
	.title {
		display: flex;
		align-items: center;
		margin: var(--space-3) 0 var(--space-5);
		font-family: var(--font-display);
		font-style: italic;
		font-size: clamp(2rem, 4vw, var(--type-display-xl));
		line-height: var(--leading-tight);
		letter-spacing: var(--tracking-display);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-4);
	}
	.btn {
		display: inline-flex;
		align-items: center;
		inline-size: 16rem;
		max-inline-size: 100%;
		padding: var(--space-3) var(--space-5);
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		font-weight: 600;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		border: 1px solid transparent;
		border-radius: var(--radius-control);
	}
	.order-note {
		display: flex;
		align-items: center;
		margin: var(--space-4) 0 0;
		font-size: var(--type-meta);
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

	/* — The fills, and their pulse: the show page's, but for the band,
	   which is a step darker (above). */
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
	.title-bar {
		inline-size: min(24rem, 60%);
		block-size: 0.72em;
	}
	.note-bar {
		inline-size: min(22rem, 45%);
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
