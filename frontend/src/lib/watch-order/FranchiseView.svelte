<!--
  The franchise page, in the show page's frame
  (`./FranchiseFrame.svelte`, which the page's placeholder stands in
  too): the show page's own hero band, drawn for the title the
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
	import FranchiseFrame from './FranchiseFrame.svelte';
	import FranchiseMasthead from './FranchiseMasthead.svelte';
	import { resolve } from '$app/paths';
	import { imageProxyUrl, type FranchiseWire, type RowWire, type WatchOrder } from '$lib/api';
	import PosterCard from '$lib/components/PosterCard.svelte';
	import Strip from '$lib/components/Strip.svelte';
	import { accentFor } from '$lib/design/accent';
	import { m } from '$lib/paraglide/messages';
	import MetaLine from './MetaLine.svelte';
	import { loopGroupText, metaLine, numeral, waysKeyText } from './meta';
	import { asRef } from './poster-ref';
	import { captionParts, rowProgress } from './row-progress';

	let { model, order }: { model: FranchiseWire; order: WatchOrder } = $props();

	const accent = $derived(accentFor(model.art.id));
	const firstRow = $derived(firstRowId(model.sections));
	// The masthead's button: the title being watched, else the first.
	const action = $derived.by(() => {
		const entry = model.resume?.entry ?? model.start;
		return entry
			? { href: resolve('/anime/[id]', { id: entry.id }), resume: model.resume !== null }
			: null;
	});
</script>

{#snippet row(r: RowWire, numbered: boolean)}
	<!-- The first row carries the page tour's mark ($./first-row). -->
	{#if r.entry.id === firstRow}
		<li class:here={r.here} style:--row-accent={accentFor(r.entry.id)} data-onboard="franchise-row">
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

{#snippet resumeCaption()}
	{#if model.resume}
		<span class="resume-caption">
			{#if model.resume.position !== null}<span class="caption-num"
					>{numeral(model.resume.position)}</span
				>{/if}
			<span class="caption-title" title={model.resume.entry.title}>{model.resume.entry.title}</span>
			<span class="caption-ep"
				>{m.watchorder_meta_progress_open({ episode: model.resume.episode })}</span
			>
		</span>
	{/if}
{/snippet}

<div class="franchise" style:--accent={accent}>
	<FranchiseFrame art={model.hero}>
		{#snippet poster()}
			{#if imageProxyUrl(model.art.poster)}<img
					class="poster-img"
					src={imageProxyUrl(model.art.poster)}
					alt=""
				/>{/if}
		{/snippet}
		{#snippet heading()}
			<FranchiseMasthead
				name={model.name}
				{order}
				total={model.total}
				start={action}
				caption={model.resume ? resumeCaption : undefined}
			/>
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
	</FranchiseFrame>
</div>

<style>
	/* Where the band, the masthead, the poster and the text stand is
	   the frame's (`./FranchiseFrame.svelte`), not stated here. */
	.franchise {
		animation: franchise-enter var(--dur-slow) var(--ease-out-soft) both;
	}
	@keyframes franchise-enter {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
	}
	.poster-img {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	/* Beside the button, on the button's one line
	   (`./FranchiseMasthead.svelte`): where the row is short, the
	   title gives up width and the rest keeps its own. */
	.resume-caption {
		display: inline-flex;
		flex: 0 1 auto;
		align-items: baseline;
		gap: var(--space-3);
		min-inline-size: 0;
		font-size: var(--type-meta);
		color: color-mix(in oklab, var(--bone-100) 70%, transparent);
	}
	.caption-num {
		flex: none;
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
		flex: none;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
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
</style>
