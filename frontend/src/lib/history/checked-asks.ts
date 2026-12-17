// Which Continue cards ask where they go, from whether their check has
// landed ($lib/history/checked-rows.svelte): split from it for the
// per-file complexity bar, and re-exported there.

import type { KitsuAnimeRef } from '$lib/api';

/** The matches of the rows whose card asks where it goes now: matched,
 *  its check landed (`checked`), and its show not waiting for its
 *  airing (`held`, $lib/history/continue-airing.svelte). */
export function askedMatches(
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	checked: (row: string) => boolean,
	held: (match: KitsuAnimeRef) => boolean
): Record<string, KitsuAnimeRef> {
	const asked: Record<string, KitsuAnimeRef> = {};
	for (const [row, match] of Object.entries(matches)) {
		if (match && checked(row) && !held(match)) asked[row] = match;
	}
	return asked;
}

/** Whether a card waits before it asks where it goes: while its show
 *  waits for its airing (`held`), or until its check has landed
 *  (`checked`). Either omitted gates nothing. */
export function cardWaits(deps: {
	held?: (match: KitsuAnimeRef) => boolean;
	checked?: (row: string) => boolean;
}): (row: string, match: KitsuAnimeRef) => boolean {
	return (row, match) => deps.held?.(match) === true || deps.checked?.(row) === false;
}
