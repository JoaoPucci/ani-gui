/**
 * The Continue rows whose check has landed.
 *
 * A card's check is what says how many episodes its show plays: the
 * loader's availability probe of the row (whatever it answered — a
 * count, none, or a failure), or the count the card's click read
 * itself. A link on Home that matched the row to another show takes
 * the row back to unchecked ({@link CheckedRows.forget}) and sends that
 * show's probe ($lib/history/linked-check). Until the check lands, the count a card would ask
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
 * way. A row waits for its check a bound from when it is sent, or from
 * its pill pressed before then ($lib/history/pill-read)
 * ($lib/availability/check-bound, which says what it covers): past it
 * the row is given up, and its card says it could not check, its
 * artwork kept, until the check lands. The show page bounds its own
 * lookup with the same class, its one row the lookup. The card's click
 * reads the count itself and does not wait.
 */

import { SvelteSet } from 'svelte/reactivity';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';

export { askedMatches, cardWaits } from './checked-asks';

/** Runs `fn` once the bound on a row's check has passed; what it
 *  returns, if anything, cancels that. */
export type AfterBound = (fn: () => void) => (() => void) | void;

export class CheckedRows {
	readonly #rows = new SvelteSet<string>();
	readonly #givenUp = new SvelteSet<string>();
	// The rows whose bound is running or has run, each with a token of
	// that bound, never rendered from.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #started = new Map<string, object>();
	readonly #after: AfterBound;
	// The cancellers of the bounds still running, never rendered from.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #bounds = new Map<string, () => void>();
	#ended = false;

	/** `after` runs a row's bound: by default, `CHECK_BOUND_MS` from
	 *  when the row's check is sent ($lib/availability/check-bound). */
	constructor(
		after: AfterBound = (fn) => {
			const timer = setTimeout(fn, CHECK_BOUND_MS);
			return () => clearTimeout(timer);
		}
	) {
		this.#after = after;
	}

	/** The page has gone: every bound still running is cancelled, and
	 *  nothing more is given up or bounded. */
	end(): void {
		this.#ended = true;
		for (const cancel of this.#bounds.values()) cancel();
		this.#bounds.clear();
	}

	/** `row` begins to wait for its check: past the bound with its check
	 *  still out, it is given up. Once for each row. */
	start(row: string): void {
		if (this.#ended || this.#rows.has(row) || this.#started.has(row)) return;
		const token = {};
		this.#started.set(row, token);
		const cancel = this.#after(() => {
			// A bound for a check the row was since taken back from.
			if (this.#started.get(row) !== token) return;
			this.#bounds.delete(row);
			if (this.#ended || this.#rows.has(row)) return;
			this.#givenUp.add(row);
			this.#settle(row);
		});
		if (cancel) this.#bounds.set(row, cancel);
	}

	/** `row` is to be checked anew, linked to another show say: it is
	 *  unchecked, not given up, its bound cancelled, and it is bounded
	 *  again once its new check is sent. A wait on it goes on waiting. */
	forget(row: string): void {
		this.#rows.delete(row);
		this.#givenUp.delete(row);
		this.#started.delete(row);
		this.#bounds.get(row)?.();
		this.#bounds.delete(row);
	}

	/** `row`'s check is given up before its bound, as could not be made:
	 *  its card says so, and every wait on it ends. Nothing for a row
	 *  whose check landed, or once the page has gone. Its check landing,
	 *  or the row being forgotten, takes it back, as for a bound's. */
	giveUp(row: string): void {
		if (this.#ended || this.#rows.has(row)) return;
		this.#givenUp.add(row);
		this.#settle(row);
	}

	/** Whether `row`'s check has been out past its bound, and is still. */
	givenUp(row: string): boolean {
		return this.#givenUp.has(row);
	}

	// The waits on each row, never rendered from: reactivity would be
	// waste, hence the plain Map.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #waiting = new Map<string, (() => void)[]>();

	/** Whether `row`'s check has landed. */
	has(row: string): boolean {
		return this.#rows.has(row);
	}

	/** `row`'s check landed, given up or not: every wait on it ends. */
	mark(row: string): void {
		this.#rows.add(row);
		this.#givenUp.delete(row);
		this.#bounds.get(row)?.();
		this.#bounds.delete(row);
		this.#settle(row);
	}

	#settle(row: string): void {
		const waits = this.#waiting.get(row);
		if (!waits) return;
		this.#waiting.delete(row);
		for (const done of waits) done();
	}

	/** Settles once `row`'s check has landed or been given up: at once
	 *  when it has. */
	when(row: string): Promise<void> {
		if (this.#rows.has(row) || this.#givenUp.has(row)) return Promise.resolve();
		return new Promise((done) => {
			const waits = this.#waiting.get(row) ?? [];
			waits.push(done);
			this.#waiting.set(row, waits);
		});
	}
}
