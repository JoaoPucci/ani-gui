/**
 * The Continue rows whose check has landed.
 *
 * A card's check is its show's availability read (the loader's probe,
 * a click's own lookup, or the match a link published): it says how
 * many episodes the source holds, or that it could not say. Until it
 * lands, the count a card would ask where it goes with is the show's
 * as Kitsu has it, and the answer to that question can name another
 * episode than the one asked with the source's — a show Kitsu counts
 * 12 episodes of and the source 10, watched to 10, goes on to 11 by
 * the first and replays 10 by the second. So a card asks nothing, and
 * names nothing, before its check: it reads as it does before any
 * answer, as the show page's Play does ($lib/detail/play-asks), and
 * names the episode once, from the question asked with the checked
 * count — the show's, when the check found none. Its pill waits the
 * same way.
 */

import { SvelteSet } from 'svelte/reactivity';
import type { KitsuAnimeRef } from '$lib/api';

export class CheckedRows {
	readonly #rows = new SvelteSet<string>();
	// The waits on each row, never rendered from: reactivity would be
	// waste, hence the plain Map.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #waiting = new Map<string, (() => void)[]>();

	/** Whether `row`'s check has landed. */
	has(row: string): boolean {
		return this.#rows.has(row);
	}

	/** `row`'s check landed: every wait on it ends. */
	mark(row: string): void {
		this.#rows.add(row);
		const waits = this.#waiting.get(row);
		if (!waits) return;
		this.#waiting.delete(row);
		for (const done of waits) done();
	}

	/** Settles once `row`'s check has landed: at once when it has. */
	when(row: string): Promise<void> {
		if (this.#rows.has(row)) return Promise.resolve();
		return new Promise((done) => {
			const waits = this.#waiting.get(row) ?? [];
			waits.push(done);
			this.#waiting.set(row, waits);
		});
	}
}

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
