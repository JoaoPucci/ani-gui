<!--
  SourcesDiagnostics — Diagnostics' "Streaming sources" section, drawn
  only with the video sources' rollout switch on: the one place in the
  app that names the sources, their checks and their sites. Each source
  in its order, with its switch, standing, trusts, counts and its dub
  self-check, then one list of the shows a play could not ask the
  sources asked by number about. The lines are
  $lib/sources/diagnostics-view's; this file lays them out.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { sourcesDiagnostics, type SourceDiagnostics, type TrustRow } from '$lib/api';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { clockOf } from './source-rows';
	import {
		cardLines,
		checkLabel,
		daysLeftText,
		dubLines,
		gateText,
		lengthLines,
		readDiagnostics,
		selfCheckLines,
		trustState,
		whyText,
		type DiagnosticsState
	} from './diagnostics-view';

	interface Props {
		/** The page's visit: the read ends with it. */
		signal: AbortSignal;
	}
	let { signal }: Props = $props();

	let state = $state<DiagnosticsState>({ kind: 'loading' });
	onMount(() => {
		void readDiagnostics(() => sourcesDiagnostics({ signal })).then((next) => {
			if (!signal.aborted) state = next;
		});
	});

	const clock = (secs: number) => clockOf(secs * 1000, Date.now(), getLocale());
	const orderState = (trust: TrustRow) =>
		trust.standing === 'trusted'
			? m.diagnostics_sources_state_trusted()
			: m.diagnostics_sources_state_checked();
	// A source this build cannot make is never asked: it has no health.
	const standing = (row: SourceDiagnostics) =>
		!row.usable_here
			? m.diagnostics_sources_not_here()
			: row.reachable
				? m.diagnostics_sources_reachable()
				: m.diagnostics_sources_unreachable({ time: clock(row.since ?? 0) });
</script>

{#snippet trusts(rows: TrustRow[], stateOf: (trust: TrustRow) => string, heading: string)}
	<!-- Seven columns outgrow a narrow window in some languages: the
	     table scrolls inside its own region, which the keyboard reaches
	     so that it can be scrolled without a pointer. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="scroll" role="region" aria-labelledby={heading} tabindex="0">
		<table class="table">
			<thead>
				<tr>
					<th scope="col">{m.diagnostics_sources_col_check()}</th>
					<th scope="col">{m.diagnostics_sources_col_state()}</th>
					<th scope="col">{m.diagnostics_sources_col_study()}</th>
					<th scope="col">{m.diagnostics_sources_col_sample()}</th>
					<th scope="col">{m.diagnostics_sources_col_measured()}</th>
					<th scope="col">{m.diagnostics_sources_col_gate()}</th>
					<th scope="col">{m.diagnostics_sources_col_left()}</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as trust (trust.check)}
					<tr data-testid="trust-row" data-expired={trust.expired ? '' : undefined}>
						<td>{checkLabel(trust.check)}</td>
						<td>{stateOf(trust)}</td>
						<td>{trust.study}</td>
						<td>{trust.sample}</td>
						<td class="num">{trust.measured_on}</td>
						<td class="num">{gateText(trust)}</td>
						<td class="num">{daysLeftText(trust)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/snippet}

{#snippet counts(title: string, lines: [string, number][])}
	<table class="table counts">
		<caption>{title}</caption>
		<tbody>
			{#each lines as [label, value] (label)}
				<tr>
					<th scope="row">{label}</th>
					<td class="num">{value}</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/snippet}

<section data-testid="sources-diagnostics">
	<h2>{m.diagnostics_sources_section()}</h2>
	<p>{m.diagnostics_sources_intro()}</p>
	{#if state.kind === 'loading'}
		<p>{m.diagnostics_sources_loading()}</p>
	{:else if state.kind === 'failed'}
		<p>{m.diagnostics_sources_failed()}</p>
	{:else}
		{@const told = state.told}
		{#if !told.self_check_readable}
			<p class="unreadable">{m.diagnostics_sources_record_unreadable()}</p>
		{/if}
		<div data-testid="sources-order">
			<h3 id="sources-diagnostics-order">{m.diagnostics_sources_order()}</h3>
			<p>{told.sources.map((s) => s.name).join(', ')}</p>
			{#if told.order.length > 0}
				{@render trusts(told.order, orderState, 'sources-diagnostics-order')}
			{/if}
		</div>
		{#each told.sources as row (row.id)}
			{@const lines = selfCheckLines(row, told.self_check_readable, told.recheck_of)}
			<div class="source" data-source={row.id}>
				<h3 id="sources-diagnostics-{row.id}">{row.name}</h3>
				<p class="facts">
					<span
						><span class="label">{m.diagnostics_sources_switch()}</span>
						{row.on ? m.diagnostics_sources_on() : m.diagnostics_sources_off()}</span
					>
					<span><span class="label">{m.diagnostics_sources_standing()}</span> {standing(row)}</span>
					<!-- Nobody asks a source this build cannot make: the strikes and
					     trial its health kept from a build that could are not drawn. -->
					{#if row.usable_here}
						<span><span class="label">{m.diagnostics_sources_strikes()}</span> {row.strikes}</span>
						<span
							><span class="label">{m.diagnostics_sources_next_trial()}</span>
							{row.next_trial_at === undefined
								? m.diagnostics_sources_none()
								: clock(row.next_trial_at)}</span
						>
					{/if}
				</p>
				{@render trusts(
					row.trusts,
					(trust) => trustState(row, trust, told.self_check_readable),
					`sources-diagnostics-${row.id}`
				)}
				<div class="count-grid">
					{@render counts(m.diagnostics_sources_dub(), dubLines(row))}
					{@render counts(m.diagnostics_sources_length(), lengthLines(row))}
					{@render counts(m.diagnostics_sources_cards(), cardLines(row))}
				</div>
				{#if lines.length > 0}
					<ul>
						{#each lines as line, i (i)}
							<li>{line}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/each}
		<!-- One list for every source asked by number: a play asks them
		     all or none, so the same shows stand for each. -->
		{@const byNumber = told.sources.filter((s) => s.by_number)}
		{#if byNumber.length > 0}
			<div data-testid="sources-unasked">
				<h3>{m.diagnostics_sources_by_number()}</h3>
				<p class="label">
					{m.diagnostics_sources_by_number_sources({
						names: byNumber.map((s) => s.name).join(', ')
					})}
				</p>
				{#if told.unasked.length === 0}
					<p>{m.diagnostics_sources_by_number_none()}</p>
				{:else}
					<ul>
						{#each told.unasked as unasked (unasked.kitsu_id)}
							<li>{whyText(unasked)}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	{/if}
</section>

<style>
	/* Diagnostics is utilitarian: plain tables, read across. */
	h3 {
		margin-block: var(--space-4) var(--space-2);
	}
	.table {
		border-collapse: collapse;
		margin-block-end: var(--space-3);
	}
	.table th,
	.table td {
		padding-block: 0.2rem;
		padding-inline: 0 var(--space-4);
		text-align: start;
		vertical-align: top;
		font-weight: normal;
	}
	.table thead th,
	.label,
	caption {
		color: var(--bone-300);
	}
	caption {
		text-align: start;
		font-weight: 600;
		padding-block-end: 0.2rem;
	}
	.num {
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.scroll {
		max-inline-size: 100%;
		overflow-x: auto;
		margin-block-end: var(--space-3);
	}
	.scroll .table {
		margin-block-end: 0;
	}
	.scroll:focus-visible {
		outline: none;
		box-shadow: var(--ring);
	}
	.counts td {
		text-align: end;
	}
	tr[data-expired] td:last-child {
		font-weight: 600;
		color: var(--bone-100);
	}
	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-5);
	}
	.count-grid {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-6);
	}
	.unreadable {
		font-weight: 600;
	}
</style>
