/**
 * The check of a Continue row linked to another show on Home.
 *
 * A link matches the row to another show, and what the row was checked
 * for says nothing of it. The row is taken back to unchecked
 * ($lib/history/checked-rows.svelte) and drawn as the linked show at
 * that show's count as the catalogue has it, so its card names no
 * episode yet. Then the ordinary availability probe of the linked show
 * is sent, once for the link, as Home's load sends one for each row:
 * the background lane, cache-first on the backend. Once it lands the
 * card is drawn at its count (at the catalogue's when it found none, or
 * failed) and the row counts as checked. A probe that lands after the
 * row was linked again, or after the page was left, does neither.
 *
 * Home is an adapter: it hands in the probe, the audio, the drawing and
 * the bookkeeping.
 */

import type { KitsuAnimeRef } from '$lib/api';

export interface LinkedCheckDeps {
	/** The same probe Home's load sends for a row. */
	fetch: (
		match: KitsuAnimeRef,
		mode: 'sub' | 'dub',
		signal: AbortSignal,
		onSent?: () => void
	) => Promise<{ episode_count: number | null; episode_count_approximate?: boolean } | null>;
	/** The audio the show is probed in. */
	mode: (kitsuId: string) => Promise<'sub' | 'dub'>;
	/** The page's: aborted once it is left. */
	signal: AbortSignal;
	/** `row` is to be checked anew. */
	forget: (row: string) => void;
	/** The row's card, at `count`. */
	publish: (
		row: string,
		match: KitsuAnimeRef | null,
		count: number | null,
		approximate: boolean
	) => void;
	/** `row`'s check is sent. */
	sent: (row: string) => void;
	/** `row`'s check landed. */
	checked: (row: string, match: KitsuAnimeRef | null) => void;
	/** Whether `row` is still linked to `match`. */
	current: (row: string, match: KitsuAnimeRef | null) => boolean;
	/** `row`'s check could not be made: its card says so. */
	failed: (row: string) => void;
}

/** Check `row`, just linked to `match`. */
export function makeLinkedCheck(
	deps: LinkedCheckDeps
): (row: string, match: KitsuAnimeRef | null) => Promise<void> {
	return async (row, match) => {
		deps.forget(row);
		deps.publish(row, match, match?.episode_count ?? null, true);
		if (!match) {
			deps.checked(row, null);
			return;
		}
		const mode = await deps.mode(match.id).catch(() => 'sub' as const);
		const probed = await deps
			.fetch(match, mode, deps.signal, () => {
				if (deps.current(row, match)) deps.sent(row);
			})
			.catch(() => null);
		if (deps.signal.aborted || !deps.current(row, match)) return;
		const count = probed?.episode_count ?? null;
		if (typeof count === 'number')
			deps.publish(row, match, count, probed?.episode_count_approximate === true);
		deps.checked(row, match);
	};
}
