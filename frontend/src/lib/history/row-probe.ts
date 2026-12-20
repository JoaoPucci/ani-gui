// One Continue row's availability probe, as Home's load sends it
// ($lib/history/continue-watching-loader), the audio it asks in, and
// the settling of a probe that throws: split from the loader for the
// per-file complexity bar, and tested through it.

import type { KitsuAnimeRef } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';
import type { ContinueWatchingLoaderDeps } from './continue-watching-loader';

/** The count `row`'s probe of `match` found, and whether it came from
 *  the search hit rather than the detail fetch; no count when it found
 *  none or failed. `onSent`, when given, is told with `row` as the probe
 *  is sent. */
export async function probeRow(
	fetch: ContinueWatchingLoaderDeps['fetchAvailability'],
	match: KitsuAnimeRef,
	mode: 'sub' | 'dub',
	signal: AbortSignal,
	row: string,
	onSent?: (row: string) => void
): Promise<{ count: number | null; approximate: boolean }> {
	try {
		const r = onSent
			? await fetch(match, mode, signal, () => onSent(row))
			: await fetch(match, mode, signal);
		return { count: r?.episode_count ?? null, approximate: r?.episode_count_approximate === true };
	} catch {
		return { count: null, approximate: false };
	}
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
