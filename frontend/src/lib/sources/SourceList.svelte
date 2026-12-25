<!--
  SourceList — Settings' "Streaming sources" section, drawn only with
  the video sources' rollout switch on. "Check now" above the list asks
  the sources that are on. One plain list follows, in the order the
  sources are asked: each row says the source's name, whether it
  answers, what it brings and the sites it contacts, and carries its
  switch; a switched-off row this build can make also carries its own
  "Check", the one way that source is asked as a source. The last
  source on keeps a switch that cannot be turned off, with one line
  saying why.
  Everything it does is $lib/sources/settings-list, its rows' words
  $lib/sources/source-rows and what it says aloud $lib/sources/said;
  this file draws the view.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { sourcesCheck, sourcesList } from '$lib/api';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { createSourcesControl, type SourcesView } from './settings-list';
	import { readEnds } from './settled';
	import { awayNote, clockOf, lineText, sitesText, stillServedBy } from './source-rows';
	import { saidText } from './said';
	import { onBusy, toCheck } from './check-steps';
	import { cancelsClick } from './switches';
	import { pendingWrites } from '$lib/settings/pending-writes';

	interface Props {
		/** The switched-off list the settings hold now. */
		storedOff: () => readonly string[] | null;
		/** Save the settings with this switched-off list; throws when
		 *  the write is refused or fails. `told` says whether the press
		 *  came after every failed save of the list was told: only such
		 *  a save was decided seeing the failure, and takes it down. */
		saveOff: (off: string[], told: boolean) => Promise<void>;
		/** A write that failed, for the page's error block. */
		failed: (error: unknown) => void;
		/** The page's visit: its reads end with it, but for those the
		 *  switches' queue decides its presses on, which outlives it. */
		signal: AbortSignal;
	}
	let { storedOff, saveOff, failed, signal }: Props = $props();

	let view = $state<SourcesView>({
		state: 'loading',
		rows: [],
		checking: [],
		checkedAt: {},
		nudged: false,
		waiting: [],
		said: null
	});
	const control = createSourcesControl({
		read: (lasting, stop) => sourcesList({ signal: readEnds(signal, lasting, stop) }),
		check: (id, stop) => sourcesCheck(id, { signal: stop }),
		saveOff: (off, told) => saveOff(off, told),
		storedOff: () => storedOff(),
		now: () => Date.now(),
		show: (next) => {
			if (!signal.aborted) view = next;
		},
		failed: (e) => failed(e),
		changed: () => pendingWrites.report()
	});
	// Drawn once the page has read the settings, which waits for the
	// writes held back or still out: the rows read here follow them.
	onMount(() => void control.load());
	// A close waits for the presses still queued ($lib/settings/pending-writes).
	// Leaving the page does not stop them, so they stay held until done.
	const releasePresses = pendingWrites.hold({ waiting: control.pending, close: control.drained });
	onDestroy(() => void control.drained().then(releasePresses));

	const clock = (secs: number) => clockOf(secs * 1000, Date.now(), getLocale());
	const lockedRow = $derived(view.rows.find((r) => r.locked) ?? null);

	const said = $derived(saidText(view.said));
	// "Check now" has something to ask while a source that is on and
	// can be made here is not already being asked.
	const canCheckOn = $derived(toCheck(view).length > 0);
</script>

<section class="section" data-testid="source-list">
	<h2 class="section-eyebrow">
		<span>{m.settings_sources_section_title()}</span>
	</h2>
	<div class="lead">
		<p class="intro">{m.settings_sources_intro()}</p>
		{#if view.state === 'ready'}
			<!-- Asks the sources that are on, never one switched off: that
			     takes the switched-off row's own check. -->
			<button
				type="button"
				class="check"
				data-testid="sources-check-on"
				aria-disabled={!canCheckOn}
				aria-busy={onBusy(view.rows, view.checking)}
				aria-label={m.settings_sources_check_on_aria()}
				onclick={() => void control.checkOn()}
			>
				{m.settings_sources_check_now()}
			</button>
		{/if}
	</div>

	{#if view.state === 'loading'}
		<p class="quiet">{m.settings_loading()}</p>
	{:else if view.state === 'failed'}
		<p class="quiet">{m.settings_sources_unread()}</p>
	{:else}
		<ol class="list">
			{#each view.rows as row, i (row.id)}
				{@const checking = view.checking.includes(row.id)}
				{@const checkedAt = view.checkedAt[row.id]}
				{@const away = awayNote(view.rows, row.id)}
				{@const servedBy = stillServedBy(view.rows, row)}
				{@const line = lineText(row)}
				<!-- A source this build cannot make is never asked: no health
				     to show, and no check to offer. -->
				{@const quiet = !row.usable_here || (!row.on && checkedAt === undefined && !checking)}
				<li
					class="row"
					class:row-off={!row.on}
					data-source={row.id}
					data-standing={row.on ? (row.reachable ? 'reachable' : 'unreachable') : 'off'}
				>
					<span class="order" aria-hidden="true">{i + 1}</span>
					<div class="main">
						<p class="head">
							<span class="name">{row.name}</span>
							<!-- A switched-off row says so once, on its switch. -->
							{#if !quiet}
								<span class="standing" data-checking={checking ? '' : undefined}>
									<span class="dot" aria-hidden="true"></span>
									{#if checking}
										{m.settings_sources_checking()}
									{:else if row.reachable}
										{m.settings_sources_reachable()}
									{:else}
										{m.settings_sources_unreachable({
											time: clock(row.since ?? Math.floor(Date.now() / 1000))
										})}
									{/if}
								</span>
							{/if}
							{#if !checking && checkedAt !== undefined}
								<span class="checked"
									>{m.settings_sources_checked_at({
										time: clockOf(checkedAt, Date.now(), getLocale())
									})}</span
								>
							{/if}
						</p>
						{#if line}<p class="brings">{line}</p>{/if}
						<p class="sites">{sitesText(row)}</p>
						{#if !row.usable_here}
							<p class="note">{m.settings_sources_not_here()}</p>
						{/if}
						<!-- The line stays through a check: the rows below hold still. -->
						{#if away}
							<p class="note">
								{away === 'alone'
									? m.settings_sources_alone_note()
									: m.settings_sources_unreachable_note()}
							</p>
						{/if}
						{#if servedBy}
							<p class="note">{m.settings_sources_still_served({ other: servedBy })}</p>
						{/if}
					</div>
					<div class="actions">
						<!-- A switched-off source is asked only from its own row: a
						     deliberate press on its own Check. The rows that are on
						     are asked by "Check now" above. -->
						{#if row.usable_here && !row.on}
							<button
								type="button"
								class="check check-row"
								aria-disabled={checking}
								aria-busy={checking}
								aria-label={m.settings_sources_check_now_aria({ name: row.name })}
								onclick={() => void control.checkNow(row.id)}
							>
								{m.settings_sources_check_row()}
							</button>
						{:else}
							<!-- Holds the switch in its column. -->
							<span aria-hidden="true"></span>
						{/if}
						<label class="switch" class:switch-locked={row.locked}>
							<input
								type="checkbox"
								checked={row.on}
								aria-disabled={row.locked}
								aria-busy={view.waiting.includes(row.id)}
								aria-describedby={row.locked ? 'source-lock-line' : undefined}
								aria-label={m.settings_sources_switch_aria({ name: row.name })}
								onclick={(e) => {
									// The control draws the switch: a press may move it
									// at once, wait for a save, or be refused (the last
									// source on stays on, and the line below says why).
									void control.toggle(row.id);
									if (cancelsClick(view.rows, row.id, e.currentTarget.checked)) e.preventDefault();
								}}
							/>
							<span class="switch-track" aria-hidden="true">
								<span class="switch-thumb">
									{#if row.locked}
										<svg viewBox="0 0 16 16" width="10" height="10">
											<path
												d="M5 7V5a3 3 0 0 1 6 0v2M4 7h8v6H4z"
												fill="none"
												stroke="currentColor"
												stroke-width="1.6"
												stroke-linejoin="round"
											/>
										</svg>
									{/if}
								</span>
							</span>
							<span class="switch-state"
								>{row.on ? m.settings_switch_state_on() : m.settings_switch_state_off()}</span
							>
						</label>
						{#if lockedRow?.id === row.id}
							<p class="lock" id="source-lock-line" class:lock-nudged={view.nudged}>
								<!-- The padlock has its room from the start and shows on a
								     press: an answer that is not colour alone. -->
								<svg
									class="lock-mark"
									viewBox="0 0 16 16"
									width="12"
									height="12"
									aria-hidden="true"
								>
									<path
										d="M5 7V5a3 3 0 0 1 6 0v2M4 7h8v6H4z"
										fill="none"
										stroke="currentColor"
										stroke-width="1.6"
										stroke-linejoin="round"
									/>
								</svg>
								{m.settings_sources_locked()}
							</p>
						{/if}
					</div>
				</li>
			{/each}
		</ol>
	{/if}
	<p class="said" role="status">{said}</p>
</section>

<style>
	/* The section head and switch repeat the Settings page's own rules:
	   a component's styles are its own. */
	.section {
		display: grid;
		gap: var(--space-3);
		padding-block: var(--space-5) var(--space-6);
	}
	.section-eyebrow {
		margin: 0 0 var(--space-2);
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
		font-weight: 500;
	}
	/* The intro, with "Check now" for the sources that are on at its
	   end. */
	.lead {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-2) var(--space-4);
		margin-block-end: var(--space-2);
	}

	.lead .intro {
		margin: 0;
	}

	.intro,
	.quiet {
		margin: 0 0 var(--space-2);
		font-size: var(--type-meta);
		color: var(--bone-300);
		max-inline-size: 64ch;
	}

	.list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.row {
		display: grid;
		grid-template-columns: 1.5rem minmax(0, 1fr) auto;
		column-gap: var(--space-3);
		align-items: start;
		padding-block: var(--space-4);
		border-block-start: 1px solid var(--ink-200);
	}
	/* The place in the asking order: the list is a sequence, and the
	   numeral is the only thing that says so once a row is switched off. */
	.order {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		font-size: var(--type-meta);
		line-height: 1.5rem;
		color: var(--bone-400);
	}
	.main {
		display: grid;
		gap: 2px;
		min-inline-size: 0;
	}
	.main p {
		margin: 0;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-1) var(--space-3);
		min-block-size: 1.5rem;
	}
	.name {
		font-weight: 500;
		font-size: var(--type-body);
		color: var(--bone-100);
	}
	.standing {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-2);
		font-size: var(--type-meta);
		color: var(--bone-200);
	}
	.dot {
		align-self: center;
		inline-size: 0.5rem;
		block-size: 0.5rem;
		border-radius: 999px;
		background: var(--accent-jade);
	}
	/* Not reachable is a fact about a site, not a fault of the app: an
	   open ochre ring, never a red one. */
	.row[data-standing='unreachable'] .dot {
		background: none;
		box-shadow: inset 0 0 0 2px var(--accent-ochre);
	}
	.row[data-standing='off'] .dot,
	.standing[data-checking] .dot {
		background: none;
		box-shadow: inset 0 0 0 1px var(--bone-400);
	}
	.row[data-standing='off'] .standing,
	.standing[data-checking] {
		color: var(--bone-400);
	}
	.checked {
		font-size: var(--type-micro);
		color: var(--bone-400);
		font-variant-numeric: tabular-nums;
	}
	.brings {
		font-size: var(--type-meta);
		color: var(--bone-300);
		max-inline-size: 64ch;
	}
	.sites {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-meta);
		color: var(--bone-400);
		overflow-wrap: anywhere;
	}
	.main p.note {
		margin-block-start: var(--space-1);
		font-size: var(--type-meta);
		color: var(--bone-200);
		max-inline-size: 64ch;
	}
	/* A switched-off row steps back, and keeps every word readable. */
	.row-off .name {
		color: var(--bone-300);
	}
	.row-off .brings {
		color: var(--bone-400);
	}

	.actions {
		display: grid;
		grid-template-columns: auto auto;
		align-items: center;
		justify-items: end;
		gap: var(--space-2) var(--space-4);
	}
	.check {
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--ink-300);
		border-radius: 2px;
		background: none;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
		white-space: nowrap;
		cursor: pointer;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			border-color var(--dur-fast) var(--ease-out-soft);
	}
	/* A switched-off row's own check is the smaller of the two: the list's
	   "Check now" is the one to reach for. */
	.check-row {
		padding: 2px var(--space-2);
	}

	.check:hover:not([aria-disabled='true']) {
		color: var(--bone-100);
		border-color: var(--bone-300);
	}
	.check:focus-visible {
		outline: none;
		box-shadow: var(--ring);
	}
	/* Busy, not disabled: the button keeps the keyboard's place. */
	.check[aria-disabled='true'] {
		color: var(--bone-400);
		cursor: progress;
	}
	.lock {
		grid-column: 1 / -1;
		margin: 0;
		max-inline-size: 30ch;
		text-align: end;
		font-size: var(--type-meta);
		line-height: 1.35;
		color: var(--bone-300);
		transition: color var(--dur-med) var(--ease-out-soft);
	}
	/* Pressing the locked switch answers with the reason, in place. */
	.lock-nudged {
		color: var(--bone-100);
	}
	.lock-mark {
		margin-inline-end: var(--space-1);
		vertical-align: -1px;
		visibility: hidden;
	}
	.lock-nudged .lock-mark {
		visibility: visible;
	}
	.said {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		margin: -1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	@media (max-inline-size: 640px) {
		.row {
			grid-template-columns: 1.5rem minmax(0, 1fr);
		}
		.actions {
			grid-column: 2;
			justify-items: start;
			margin-block-start: var(--space-3);
		}
		.lock {
			text-align: start;
			max-inline-size: none;
		}
	}

	.switch {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		cursor: pointer;
		user-select: none;
	}
	.switch input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}
	.switch-track {
		position: relative;
		display: inline-block;
		inline-size: 2.5rem;
		block-size: 1.375rem;
		background: var(--ink-200);
		border-radius: 999px;
		transition:
			background var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-fast) var(--ease-out-soft);
	}
	.switch-thumb {
		position: absolute;
		inset-block-start: 2px;
		inset-inline-start: 2px;
		inline-size: calc(1.375rem - 4px);
		block-size: calc(1.375rem - 4px);
		display: grid;
		place-items: center;
		background: var(--bone-100);
		color: var(--ink-050);
		border-radius: 999px;
		transition: inset-inline-start var(--dur-fast) var(--ease-out-soft);
	}
	.switch input:checked + .switch-track {
		background: var(--accent);
	}
	.switch input:checked + .switch-track .switch-thumb {
		inset-inline-start: calc(2.5rem - (1.375rem - 4px) - 2px);
	}
	.switch input:focus-visible + .switch-track {
		box-shadow: var(--ring);
	}
	/* Locked: on, and not the page's to turn off. The track gives up
	   its accent fill and the thumb carries a padlock. */
	.switch-locked {
		cursor: default;
	}
	.switch-locked input:checked + .switch-track {
		background: var(--ink-300);
	}
	.switch-locked .switch-thumb {
		background: var(--bone-300);
	}
	.switch-state {
		min-inline-size: 2.25rem;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	@media (forced-colors: active) {
		.switch input:focus-visible + .switch-track,
		.check:focus-visible {
			outline: var(--ring-forced, 2px solid CanvasText);
			outline-offset: var(--ring-forced-offset, 2px);
			box-shadow: none;
		}
		.switch-track {
			border: 1px solid CanvasText;
		}
		.switch-thumb {
			forced-color-adjust: none;
			background: CanvasText;
			color: Canvas;
			inset-block-start: 1px;
			inset-inline-start: 1px;
		}
		.switch input:checked + .switch-track {
			forced-color-adjust: none;
			background: Highlight;
			border-color: Highlight;
		}
		.switch input:checked + .switch-track .switch-thumb {
			background: HighlightText;
			inset-inline-start: calc(2.5rem - (1.375rem - 4px) - 3px);
		}
		.switch-locked input:checked + .switch-track {
			background: GrayText;
			border-color: GrayText;
		}
		.dot {
			forced-color-adjust: none;
		}
	}
</style>
