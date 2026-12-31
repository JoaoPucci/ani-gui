// One Continue row's availability probe, as Home's load sends it
// ($lib/history/continue-watching-loader), the audio it asks in, and
// the settling of a probe that throws: split from the loader for the
// per-file complexity bar, and tested through it.

import type { KitsuAnimeRef } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';
import { establishesNothing } from '$lib/availability/verdict';
import type { ContinueWatchingLoaderDeps } from './continue-watching-loader';
import { heldThrow, type RowJob } from './row-checks';

/** Whether a probe got an answer from the site: one (`yes`, a count
 *  or none), one that settled nothing (`unsettled`,
 *  $lib/availability/verdict `establishesNothing`), or none at all
 *  (`failed`): the request failing, or a check that could reach no
 *  source it asked (`unreached`, with the video sources switched on). */
export type ProbeAnswered = 'yes' | 'unsettled' | 'failed';

/** The count `row`'s probe of `match` found, and whether it came from
 *  the search hit rather than the detail fetch; no count when it found
 *  none or failed. Whether the site answered it is `answered`.
 *  `onSent`, when given, is told with `row` as the probe is sent. */
export async function probeRow(
	fetch: ContinueWatchingLoaderDeps['fetchAvailability'],
	match: KitsuAnimeRef,
	mode: 'sub' | 'dub',
	signal: AbortSignal,
	row: string,
	onSent?: (row: string) => void
): Promise<{ count: number | null; approximate: boolean; answered: ProbeAnswered }> {
	try {
		const r = onSent
			? await fetch(match, mode, signal, () => onSent(row))
			: await fetch(match, mode, signal);
		return {
			count: r?.episode_count ?? null,
			approximate: r?.episode_count_approximate === true,
			answered: answeredBy(r)
		};
	} catch {
		return { count: null, approximate: false, answered: 'failed' };
	}
}

/** What a probe's answer `r` says of the site. */
function answeredBy(
	r: Awaited<ReturnType<ContinueWatchingLoaderDeps['fetchAvailability']>>
): ProbeAnswered {
	if (r?.unreached === true) return 'failed';
	return r && establishesNothing(r) ? 'unsettled' : 'yes';
}

/** The audio `match`'s row is probed in: the show's own, given the
 *  configured mode as the default, or the configured mode. */
export function rowMode(
	deps: Pick<ContinueWatchingLoaderDeps, 'modeFor'>,
	match: KitsuAnimeRef,
	configured: 'sub' | 'dub'
): 'sub' | 'dub' {
	return deps.modeFor ? deps.modeFor(match.id, configured) : configured;
}

/** Run `check`, the probe of the row `row`. Home holds no promise of
 *  the load: a callback that throws costs the row its probe and nothing
 *  else, logged, and its card waits for the row's check no longer: the
 *  row is given up, while the page is still there to draw it. */
export function settledProbe(
	row: string,
	check: () => Promise<void>,
	deps: Pick<ContinueWatchingLoaderDeps, 'shouldProbe' | 'onRowFailed'>,
	signal: AbortSignal
): Promise<void> {
	return settleOnThrow('continue watching: a row could not be probed', check, () => {
		if (!signal.aborted && stillProbed(deps, row)) deps.onRowFailed?.(row);
	});
}

/** Whether a row whose probe threw is still the load's to give up: a
 *  row matched again since has its own check out, which answers for
 *  it. When that cannot be read, it is the load's, and its card is not
 *  left waiting. */
function stillProbed(deps: Pick<ContinueWatchingLoaderDeps, 'shouldProbe'>, row: string): boolean {
	try {
		return deps.shouldProbe?.(row) ?? true;
	} catch {
		return true;
	}
}

/** Queue `job` behind the jobs from rows before it in the strip (`at`,
 *  the row's place in the history), so the strip's first cards, the
 *  ones on screen, are checked first whatever order their matches
 *  landed in. */
export function inStripOrder<J extends { at: number }>(queue: J[], job: J): void {
	const after = queue.findIndex((q) => q.at > job.at);
	if (after === -1) queue.push(job);
	else queue.splice(after, 0, job);
}

/** Tell the page that `job`'s row begins to wait for its check. A
 *  handler that throws leaves the row with no bound to give it up: it
 *  is given up (`onRowFailed`), keeping its card, the throw logged, and
 *  its check landing takes it back. With its kept read out, that waits
 *  for the read, so what was kept checks the row first
 *  ($lib/history/row-checks `heldThrow`). */
export function rowWaiting(
	deps: Pick<ContinueWatchingLoaderDeps, 'onRowWaiting' | 'onRowFailed'>,
	job: RowJob
): void {
	const row = job.entry.id;
	try {
		deps.onRowWaiting?.(row);
	} catch (thrown) {
		// With its kept read out, given up once the read has answered.
		if (heldThrow(job, thrown)) return;
		console.error('continue-watching: a row could not begin to wait', thrown);
		deps.onRowFailed?.(row);
	}
}

/** Tell the page that every row's match has landed, with the matches
 *  by row id. A handler that throws is logged, and the load goes on. */
export function matchesSettled(
	deps: Pick<ContinueWatchingLoaderDeps, 'onMatchesSettled'>,
	matches: Readonly<Record<string, KitsuAnimeRef | null>>
): void {
	try {
		deps.onMatchesSettled?.(matches);
	} catch (thrown) {
		console.error("continue-watching: the rows' matches could not be handed on", thrown);
	}
}
