/**
 * The Continue rows whose check has landed: the shapes Home's cards
 * will wait with. For now every row counts as checked, and nothing
 * waits on one.
 */

import type { KitsuAnimeRef } from '$lib/api';

export class CheckedRows {
	/** Whether `row`'s check has landed: every row, for now. */
	has(row: string): boolean {
		void row;
		return true;
	}

	/** `row`'s check landed. */
	mark(row: string): void {
		void row;
	}

	/** Settles once `row`'s check has landed: at once, for now. */
	when(row: string): Promise<void> {
		void row;
		return Promise.resolve();
	}
}

/** The matches of the rows whose card asks where it goes now: every
 *  matched row, for now. */
export function askedMatches(
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	checked: (row: string) => boolean,
	held: (match: KitsuAnimeRef) => boolean
): Record<string, KitsuAnimeRef> {
	void checked;
	void held;
	const asked: Record<string, KitsuAnimeRef> = {};
	for (const [row, match] of Object.entries(matches)) if (match) asked[row] = match;
	return asked;
}

/** Whether a card waits before it asks where it goes: while its show
 *  waits for its airing (`held`). */
export function cardWaits(deps: {
	held?: (match: KitsuAnimeRef) => boolean;
	checked?: (row: string) => boolean;
}): (row: string, match: KitsuAnimeRef) => boolean {
	return (_row, match) => deps.held?.(match) === true;
}
