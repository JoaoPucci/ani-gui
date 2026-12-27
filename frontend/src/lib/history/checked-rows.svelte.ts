/**
 * The Continue rows whose check has landed.
 *
 * A card's check is what says how many episodes its show plays: the
 * loader's availability probe of the row (a count, or none), the count
 * the backend kept for it ($lib/history/kept-counts), or the count the
 * card's click read itself. A link on Home that matched the row to another show takes
 * the row back to unchecked ({@link CheckedRows.forget}) and sends that
 * show's probe ($lib/history/linked-check). Until the check lands, the count a card would ask
 * where it goes with is the show's as Kitsu has it, and the answer can
 * name another episode than the one asked with the source's — a show
 * Kitsu counts 12 episodes of and the source 10, watched to 10, goes on
 * to 11 by the first and replays 10 by the second. So a card whose
 * answer can turn on the count ($lib/history/card-gate) asks nothing
 * before its check, and names no episode from an answer: it
 * reads as it does before any answer, as the show page's Play does
 * ($lib/detail/play-asks) — a card remembered from the last visit
 * keeps its artwork and the show it names ($lib/history/look-book) —
 * and names the episode once, from the question asked with the checked
 * count (the show's, when the check found none). Its pill waits the same
 * way. A Continue row waits for its check a bound from when it begins
 * to wait, its probe queued, whether or not the probe has been sent
 * yet ($lib/availability/check-bound, which says what it covers); the
 * show page's lookup and the download dialogs' wait count theirs from
 * the send. A card's pill pressed while no bound runs for its row
 * starts one at the press, which the row's own replaces once it starts
 * ($lib/history/pill-read): past any of them the row is given up
 * (with the switch on, checked from what was kept for it, if anything
 * was: $lib/history/kept-lands), and
 * a card whose episode turns on the count is drawn without a number
 * ("Next episode"), its artwork kept, and stays so for the page
 * ($lib/history/card-gate); Home gives
 * rows up sooner once the site is found down
 * ($lib/history/site-wait.svelte), and a row whose check got no answer
 * from the site is given up as it lands. The show page bounds its own lookup with the same class, its
 * one row the lookup, and the download dialogs of the show page and
 * the player their wait on it ($lib/download/check-wait). The card's
 * click reads the count itself and does not wait.
 */

import { SvelteSet } from 'svelte/reactivity';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import { RowBounds, type AfterBound } from './row-bounds';

export { askedMatches, cardWaits } from './checked-asks';

export type { AfterBound } from './row-bounds';

export class CheckedRows {
	readonly #rows = new SvelteSet<string>();
	readonly #givenUp = new SvelteSet<string>();
	readonly #bounds: RowBounds;

	/** `after` runs a row's bound: by default, `CHECK_BOUND_MS` from
	 *  {@link start} or {@link pressed}, whichever comes first
	 *  ($lib/availability/check-bound). `landKept` checks a row from what
	 *  was kept for it, and says whether it did: past its bound, a row so
	 *  checked is not given up. */
	constructor(
		after: AfterBound = (fn) => {
			const timer = setTimeout(fn, CHECK_BOUND_MS);
			return () => clearTimeout(timer);
		},
		landKept?: (row: string) => boolean
	) {
		this.#bounds = new RowBounds(after);
		this.#landKept = landKept;
	}

	readonly #landKept: ((row: string) => boolean) | undefined;

	/** The page has gone: every bound still running is cancelled, and
	 *  nothing more is given up or bounded. */
	end(): void {
		this.#bounds.end();
	}

	/** `row` begins to wait for its check (Home's load: its probe is
	 *  queued; elsewhere: its check is sent): past the bound with its
	 *  check still out, it is given up. Once for each row, except that a
	 *  row started while only a press's bound runs ({@link pressed}) is
	 *  bounded from here instead. */
	start(row: string): void {
		// The press's bound gives way to the check's own, unless the row
		// is given up already.
		if (this.#bounds.pressedOnly(row) && !this.#givenUp.has(row)) this.#bounds.drop(row);
		this.#bound(row, false);
	}

	/** A pill was pressed on `row`, whose wait goes on until its check
	 *  lands: a row not bounded yet is bounded from the press, until it
	 *  is started ({@link start}). Nothing for a row already bounded or
	 *  checked. */
	pressed(row: string): void {
		this.#bound(row, true);
	}

	#bound(row: string, fromPress: boolean): void {
		if (this.#rows.has(row)) return;
		this.#bounds.run(row, () => this.#passed(row), fromPress);
	}

	// `row`'s bound passed: given up, unless its check landed meanwhile,
	// or it is checked from what was kept now.
	#passed(row: string): void {
		if (this.#bounds.ended || this.#rows.has(row)) return;
		if (this.#landKept?.(row)) return;
		this.#givenUp.add(row);
		this.#settle(row);
	}

	/** `row` is to be checked anew, linked to another show say: it is
	 *  unchecked, not given up, its bound cancelled, and it is bounded
	 *  again once it begins to wait for its new check ({@link start}). A
	 *  wait on it goes on waiting. */
	forget(row: string): void {
		this.#rows.delete(row);
		this.#givenUp.delete(row);
		this.#bounds.drop(row);
	}

	/** `row`'s check is given up before its bound, as could not be made:
	 *  its card says so, and every wait on it ends. Nothing for a row
	 *  whose check landed, or once the page has gone. Its check landing,
	 *  or the row being forgotten, takes it back, as for a bound's. */
	giveUp(row: string): void {
		if (this.#bounds.ended || this.#rows.has(row)) return;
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
		this.#bounds.stop(row);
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
