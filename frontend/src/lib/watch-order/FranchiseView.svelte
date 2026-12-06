<!--
  The franchise page, in the show page's frame: the show page's own
  hero band ($lib/hero/HeroBand.svelte), drawn for the title the
  franchise is named after from the artwork the backend hands over
  (`hero`), and a masthead whose poster rises into its foot, carrying
  the name the franchise read gives, then the main story as a numbered
  list, other versions, films, side stories and recaps. Numbered
  stretches carry the oversized numeral; ways to continue stand side
  by side and titles with no clear order form one group, both
  unnumbered. A franchise read in part has no numbers,
  title count or recap count. The title the page was opened from is
  "You are here". A row says how far it is watched in its right
  column: a caption, with a line under it only for a title part-way
  through a known total (`./row-progress`), in the one list-progress
  colour; the meta line keeps the episode count.
  Every reading is the backend's (`$lib/api` `FranchiseWire`); this
  component only words and draws it.
-->
<script lang="ts">
	import { firstRowId } from './first-row';
	import { resolve } from '$app/paths';
	import { imageProxyUrl, type FranchiseWire, type RowWire, type WatchOrder } from '$lib/api';
	import PosterCard from '$lib/components/PosterCard.svelte';
	import Strip from '$lib/components/Strip.svelte';
	import { accentFor } from '$lib/design/accent';
	import HeroBand from '$lib/hero/HeroBand.svelte';
	import { m } from '$lib/paraglide/messages';
	import MetaLine from './MetaLine.svelte';
	import { loopGroupText, metaLine, numeral, waysKeyText } from './meta';
	import { asRef } from './poster-ref';
	import { captionParts, rowProgress } from './row-progress';

	let { model, order }: { model: FranchiseWire; order: WatchOrder } = $props();

	const accent = $derived(accentFor(model.art.id));
	const firstRow = $derived(firstRowId(model.sections));
</script>

<div class="franchise" style:--accent={accent}>
	<HeroBand art={model.hero} showId={model.art.id} />

	<div class="content">
		<section class="masthead">
			<div class="poster-frame">
				{#if imageProxyUrl(model.art.poster)}<img
						src={imageProxyUrl(model.art.poster)}
						alt=""
					/>{/if}
			</div>
			<div class="masthead-text" data-onboard="franchise-masthead">
				<p class="eyebrow">
					<span class="eyebrow-key">{m.watchorder_franchise_eyebrow()}</span>
					{#if model.total !== null}
						<span class="eyebrow-rule" aria-hidden="true"></span>
						<span class="eyebrow-value">{m.watchorder_franchise_count({ count: model.total })}</span
						>
					{/if}
				</p>
				<h1 class="title">{model.name}</h1>
				<div class="actions">
					{#if model.resume ?? model.start}
						<a
							class="btn btn-glass"
							style:--btn-glow="var(--accent)"
							href={resolve('/anime/[id]', { id: (model.resume?.entry ?? model.start)!.id })}
						>
							<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"
								><path d="M8 5v14l11-7z" fill="currentColor" /></svg
							>
							{model.resume ? m.watchorder_franchise_resume() : m.watchorder_franchise_start()}
						</a>
					{/if}
					{#if model.resume}
						<span class="resume-caption">
							{#if model.resume.position !== null}<span class="caption-num"
									>{numeral(model.resume.position)}</span
								>{/if}
							<span class="caption-title" title={model.resume.entry.title}
								>{model.resume.entry.title}</span
							>
							<span class="caption-ep"
								>{m.watchorder_meta_progress_open({ episode: model.resume.episode })}</span
							>
						</span>
					{/if}
				</div>
				<p class="order-note" data-onboard="franchise-order">
					{order === 'linked'
						? m.watchorder_franchise_order_note_linked()
						: m.watchorder_franchise_order_note_released()}
					<a class="text-link" href={resolve('/settings')}
						>{m.watchorder_franchise_order_change()}</a
					>
				</p>
			</div>
		</section>

		{#snippet row(r: RowWire, numbered: boolean)}
			<!-- The first row carries the page tour's mark ($./first-row). -->
			{#if r.entry.id === firstRow}
				<li
					class:here={r.here}
					style:--row-accent={accentFor(r.entry.id)}
					data-onboard="franchise-row"
				>
					{@render rowLink(r, numbered)}
				</li>
			{:else}
				<li class:here={r.here} style:--row-accent={accentFor(r.entry.id)}>
					{@render rowLink(r, numbered)}
				</li>
			{/if}
		{/snippet}

		{#snippet rowLink(r: RowWire, numbered: boolean)}
			{@const p = rowProgress(r)}
			<a
				class="story-row"
				class:compact={!numbered}
				href={resolve('/anime/[id]', { id: r.entry.id })}
				title={r.entry.title}
				aria-current={r.here ? 'true' : undefined}
			>
				{#if numbered}
					<span class="row-num" aria-hidden="true"
						>{r.position !== null ? numeral(r.position) : ''}</span
					>
				{/if}
				<span class="row-poster">
					{#if imageProxyUrl(r.entry.poster)}<img
							src={imageProxyUrl(r.entry.poster)}
							alt=""
							loading="lazy"
							decoding="async"
						/>{/if}
				</span>
				<span class="row-text">
					{#if r.here}<span class="here-key">{m.watchorder_franchise_here()}</span>{/if}
					<span class="row-title">{r.entry.title}</span>
					<MetaLine segments={metaLine(r.entry, false)} />
					{#if r.leads_into !== null}
						<span class="row-note">{m.watchorder_strip_leads_into({ title: r.leads_into })}</span>
					{/if}
				</span>
				{#if p.kind !== 'none'}
					<span class="row-progress" class:done={p.kind === 'watched'}>
						<span class="row-caption"
							>{#if p.kind === 'watched'}<svg
									viewBox="0 0 16 16"
									width="11"
									height="11"
									aria-hidden="true"
									><path
										d="M3 8.5l3 3 7-7"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
									/></svg
								>{/if}{#each captionParts(p.caption) as part, k (k)}{#if part.digits}<span class="n"
										>{part.text}</span
									>{:else}{part.text}{/if}{/each}</span
						>
						{#if p.kind === 'partway'}
							<span class="row-line" aria-hidden="true">
								<span class="row-line-fill" style:inline-size={`${p.share * 100}%`}></span>
							</span>
						{:else}
							<!-- The line's place, so every caption sits on one baseline. -->
							<span class="row-line slot" aria-hidden="true"></span>
						{/if}
					</span>
				{/if}
			</a>
		{/snippet}

		<section class="main-story" data-onboard="franchise-rows">
			<h2 class="eyebrow section-eyebrow">
				<span class="eyebrow-key">{m.watchorder_franchise_main()}</span>
			</h2>
			{#each model.sections as section, i (i)}
				{#if section.kind === 'line'}
					{#if section.unplaced}
						<p class="group-key unplaced-key">{m.watchorder_franchise_unplaced()}</p>
					{/if}
					<ol class="story-list">
						{#each section.rows as r (r.entry.id)}{@render row(r, true)}{/each}
					</ol>
				{:else if section.kind === 'ways'}
					<div class="fork">
						<p class="group-key">{waysKeyText(section.ways.length, !model.partial)}</p>
						<div class="branches">
							{#each section.ways as way, w (w)}
								<div class="branch">
									<ol class="story-list">
										{#each way as r (r.entry.id)}{@render row(r, false)}{/each}
									</ol>
								</div>
							{/each}
						</div>
					</div>
				{:else}
					<div class="loop">
						<p class="group-key">{loopGroupText(section.rows.length, !model.partial)}</p>
						<p class="group-hint">{m.watchorder_franchise_cycle_hint()}</p>
						<ol class="story-list">
							{#each section.rows as r (r.entry.id)}{@render row(r, false)}{/each}
						</ol>
					</div>
				{/if}
			{/each}
			{#if model.partial}
				<p class="partial">{m.watchorder_franchise_partial()}</p>
			{/if}
		</section>

		{#if model.versions.length > 0}
			<Strip eyebrow={m.watchorder_franchise_versions()}>
				{#each model.versions as e (e.id)}<PosterCard anime={asRef(e)} />{/each}
			</Strip>
		{/if}
		{#if model.films.length > 0}
			<Strip eyebrow={m.watchorder_franchise_films()}>
				{#each model.films as e (e.id)}<PosterCard anime={asRef(e)} />{/each}
			</Strip>
		{/if}
		{#if model.sides.length > 0}
			<Strip eyebrow={m.watchorder_franchise_sides()}>
				{#each model.sides as e (e.id)}<PosterCard anime={asRef(e)} />{/each}
			</Strip>
		{/if}
		{#if model.recaps.length > 0}
			<section class="recaps">
				<div class="recaps-head">
					<h2 class="eyebrow">
						<span class="eyebrow-key">{m.watchorder_franchise_recaps()}</span>
						{#if model.recap_count !== null}
							<span class="eyebrow-rule" aria-hidden="true"></span>
							<span class="eyebrow-value">{model.recap_count}</span>
						{/if}
					</h2>
				</div>
				<Strip eyebrow={m.watchorder_franchise_recaps()} headless>
					{#each model.recaps as e (e.id)}<PosterCard anime={asRef(e)} />{/each}
				</Strip>
			</section>
		{/if}
	</div>
</div>

<style>
	.franchise {
		padding-block-end: var(--space-8);
		animation: franchise-enter var(--dur-slow) var(--ease-out-soft) both;
	}
	@keyframes franchise-enter {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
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
	.poster-frame img {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	.masthead-text {
		min-inline-size: 0;
		/* The words start where the band ends. The masthead's rise takes
		   it across the gap the band's frame leaves beneath it
		   ($lib/hero/HeroBand.svelte: --space-7 and the topbar's height)
		   and on over the band's foot; this is that last part, given
		   back to the text, so it is read over the page and never over
		   the image, whatever the image is. A margin, not padding: the
		   box the tour lights up (data-onboard) is the words' own. */
		margin-block-start: calc(var(--hero-masthead-rise) - var(--space-7) - var(--topbar-h));
	}
	.title {
		margin: var(--space-3) 0 var(--space-5);
		font-family: var(--font-display);
		font-style: italic;
		font-size: clamp(2rem, 4vw, var(--type-display-xl));
		line-height: var(--leading-tight);
		letter-spacing: var(--tracking-display);
		overflow-wrap: anywhere;
		text-wrap: balance;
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
		gap: var(--space-2);
		padding: var(--space-3) var(--space-5);
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		font-weight: 600;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-control);
	}
	.resume-caption {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-3);
		min-inline-size: 0;
		font-size: var(--type-meta);
		color: color-mix(in oklab, var(--bone-100) 70%, transparent);
	}
	.caption-num {
		font-family: var(--font-mono);
		font-weight: 700;
		color: var(--bone-100);
	}
	.caption-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-inline-size: 24rem;
		color: var(--bone-100);
	}
	.caption-ep {
		font-variant-numeric: tabular-nums;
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
	.main-story {
		padding-inline: var(--space-8);
		margin-block: var(--space-7);
	}
	.section-eyebrow {
		margin-block-end: var(--space-4);
	}
	.story-list {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		max-inline-size: 60rem;
		border-block-start: 1px solid var(--ink-200);
	}
	.fork,
	.loop {
		max-inline-size: 60rem;
		margin-block: var(--space-5);
		padding-inline-start: var(--space-5);
		border-inline-start: 1px solid var(--ink-300);
	}
	.group-key {
		margin: 0 0 var(--space-3);
		font-size: var(--type-micro);
		font-weight: 600;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-200);
	}
	.unplaced-key {
		margin-block-start: var(--space-5);
	}
	.group-hint {
		margin: calc(-1 * var(--space-2)) 0 var(--space-3);
		font-size: var(--type-meta);
		color: var(--bone-300);
	}
	.branches {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
		gap: var(--space-5);
		align-items: start;
	}
	.story-list li {
		border-block-end: 1px solid var(--ink-200);
	}
	.story-row {
		position: relative;
		display: grid;
		grid-template-columns: 4.5rem 3.5rem minmax(0, 1fr) 9rem;
		gap: var(--space-4);
		align-items: center;
		padding-block: var(--space-3);
		padding-inline: var(--space-2) var(--space-4);
		border-inline-start: 2px solid transparent;
		color: inherit;
		transition: background-color var(--dur-fast) var(--ease-out-soft);
	}
	.story-row:hover {
		background: var(--ink-050);
	}
	/* Its ring reaches past the row into the next one, which is painted
	   after it: a focused row is lifted above its neighbours, so the
	   next row's fill (the row being watched, or one under the mouse)
	   does not cover it. */
	.story-row:focus-visible {
		z-index: 1;
	}
	.story-row.compact {
		grid-template-columns: 3rem minmax(0, 1fr) 9rem;
	}
	.here .story-row {
		background: color-mix(in oklab, var(--row-accent) 8%, var(--ink-050));
		border-inline-start-color: var(--row-accent);
	}
	.row-num {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: var(--type-numeral-xl);
		font-weight: 700;
		line-height: 1;
		text-align: end;
		color: color-mix(in oklab, var(--bone-100) 85%, transparent);
	}
	.here .row-num {
		color: var(--bone-100);
	}
	.row-poster {
		position: relative;
		aspect-ratio: var(--poster-aspect);
		overflow: hidden;
		border-radius: calc(var(--radius-card) - 2px);
		background: var(--ink-100);
	}
	.row-poster img {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	.row-text {
		display: grid;
		gap: var(--space-1);
		min-inline-size: 0;
	}
	.here-key {
		font-size: var(--type-micro);
		font-weight: 600;
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-100);
	}
	.row-title {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		font-size: var(--type-body);
		font-weight: 500;
		line-height: 1.3;
	}
	.partial {
		margin: var(--space-4) 0 0;
		max-inline-size: 60rem;
		font-size: var(--type-meta);
		color: var(--bone-300);
	}
	.row-note {
		font-size: var(--type-micro);
		color: var(--bone-300);
	}
	/* How far the row is watched: a caption, and a line under it only
	   where the line measures something. */
	.row-progress {
		grid-column: -2;
		display: grid;
		gap: var(--space-2);
		justify-items: end;
		min-inline-size: 0;
	}
	.row-caption {
		display: inline-flex;
		align-items: center;
		gap: 0.3em;
		font-variant-numeric: tabular-nums lining-nums;
		font-size: var(--type-micro);
		font-weight: 500;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		white-space: nowrap;
		color: var(--bone-100);
	}
	.row-progress.done .row-caption {
		color: var(--bone-200);
	}
	.row-caption .n {
		font-family: var(--font-mono);
		font-weight: 700;
		letter-spacing: 0.04em;
	}
	.row-line {
		inline-size: 100%;
		block-size: 3px;
		border-radius: var(--radius-pill);
		background: var(--progress-track);
		overflow: hidden;
	}
	.row-line.slot {
		visibility: hidden;
	}
	.row-line-fill {
		display: block;
		block-size: 100%;
		min-inline-size: 3px;
		background: var(--progress-fill);
	}
	.recaps {
		margin-block-start: var(--space-7);
	}
	.recaps-head {
		display: flex;
		align-items: baseline;
		gap: var(--space-5);
		padding-inline: var(--space-8);
		margin-block-end: var(--space-4);
	}
	@media (max-width: 1100px) {
		.masthead {
			grid-template-columns: 9rem 1fr;
			gap: var(--space-5);
		}
	}
</style>
