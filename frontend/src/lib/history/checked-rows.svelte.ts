/**
 * The Continue rows whose check has landed.
 *
 * A card's check is what says how many episodes its show plays: the
 * loader's availability probe of the row (whatever it answered — a
 * count, none, or a failure), or the count the card's click read
 * itself. A link that matched the row to another show counts as its
 * check too, with that show's count as Kitsu has it, which the card's
 * click reads again. Until the check lands, the count a card would ask
 * where it goes with is the show's as Kitsu has it, and the answer can
 * name another episode than the one asked with the source's — a show
 * Kitsu counts 12 episodes of and the source 10, watched to 10, goes on
 * to 11 by the first and replays 10 by the second. So a card asks
 * nothing before its check, and names no episode from an answer: it
 * reads as it does before any answer, as the show page's Play does
 * ($lib/detail/play-asks) — a card remembered from the last visit
 * keeps its artwork and the show it names ($lib/history/look-book) —
 * and names the episode once, from the question asked with the checked
 * count (the show's, when the check found none). Its pill waits the same
 * way. A check that never answers keeps the card waiting, as the show
 * page's Play waits for its own; the card's click reads the count
 * itself and does not wait.
 */

import { SvelteSet } from 'svelte/reactivity';
import type { KitsuAnimeRef } from '$lib/api';

/** Runs `fn` once the bound on a row's check has passed. */
export type AfterBound = (fn: () => void) => void;

export class CheckedRows {
	readonly #rows = new SvelteSet<string>();
	/** Not consulted yet. */
	readonly #after: AfterBound | undefined;

	constructor(after?: AfterBound) {
		this.#after = after;
	}

	/** `row` begins to wait for its check. Not consulted yet. */
	start(row: string): void {
		void row;
		void this.#after;
	}

	/** Whether `row`'s check has been out past its bound. Not consulted yet. */
	givenUp(row: string): boolean {
		void row;
		return false;
	}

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
