/**
 * The check of a Continue row linked to another show on Home.
 *
 * A link matches the row to another show, and what the row was checked
 * for no longer says anything of it. The row's card is published at the
 * linked show's count as the catalogue has it, which its click reads
 * again, and counts as checked at once.
 *
 * Home is an adapter: it hands in the publishing, the marking and the
 * probe, which is not asked yet.
 */

import type { KitsuAnimeRef } from '$lib/api';

export interface LinkedCheckDeps {
	/** The same probe Home's load sends for a row. Not asked yet. */
	fetch: (
		match: KitsuAnimeRef,
		mode: 'sub' | 'dub',
		signal: AbortSignal,
		onSent?: () => void
	) => Promise<{ episode_count: number | null; episode_count_approximate?: boolean } | null>;
	/** `row` is to be checked anew. Not called yet. */
	forget: (row: string) => void;
	/** The audio the show is probed in. */
	mode: (kitsuId: string) => Promise<'sub' | 'dub'>;
	/** The page's: aborted once it is left. */
	signal: AbortSignal;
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
}

/** Check `row`, just linked to `match`. */
export function makeLinkedCheck(
	deps: LinkedCheckDeps
): (row: string, match: KitsuAnimeRef | null) => Promise<void> {
	return async (row, match) => {
		deps.publish(row, match, match?.episode_count ?? null, true);
		deps.checked(row, match);
	};
}
