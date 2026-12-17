// One Continue row's availability probe, as Home's load sends it
// ($lib/history/continue-watching-loader): split from the loader for
// the per-file complexity bar, and tested through it.

import type { KitsuAnimeRef } from '$lib/api';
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
