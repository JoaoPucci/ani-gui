/**
 * The bounds on rows' checks, for `CheckedRows` ($lib/history/checked-rows):
 * one bound for each row, started once ({@link RowBounds.run}), unless it
 * is dropped, when another may start. A bound a pill's press started,
 * the row's check not sent yet, is marked so the check's send can
 * replace it ({@link RowBounds.pressedOnly}). Nothing here decides what
 * a bound passing means: the caller's `passed` does.
 */

/** Runs `fn` once the bound on a row's check has passed; what it
 *  returns, if anything, cancels that. */
export type AfterBound = (fn: () => void) => (() => void) | void;

export class RowBounds {
	readonly #after: AfterBound;
	// The rows whose bound is running or has run, each with a token of
	// that bound.
	readonly #started = new Map<string, object>();
	// The cancellers of the bounds still running.
	readonly #cancels = new Map<string, () => void>();
	// The rows whose running bound a press started.
	readonly #pressed = new Set<string>();
	#ended = false;

	constructor(after: AfterBound) {
		this.#after = after;
	}

	/** Whether the page has gone ({@link end}). */
	get ended(): boolean {
		return this.#ended;
	}

	/** The page has gone: every bound still running is cancelled, and
	 *  none starts again. */
	end(): void {
		this.#ended = true;
		for (const cancel of this.#cancels.values()) cancel();
		this.#cancels.clear();
	}

	/** Starts `row`'s bound, `passed` running once it passes, unless the
	 *  page has gone or a bound already ran for `row`. `fromPress` marks
	 *  a bound a pill's press started. A bound dropped since does not run
	 *  `passed`; one stopped whose `after` gave no canceller still does,
	 *  so `passed` checks for itself. */
	run(row: string, passed: () => void, fromPress = false): void {
		if (this.#ended || this.#started.has(row)) return;
		const token = {};
		this.#started.set(row, token);
		// Marked first: an `after` may run its bound at once.
		if (fromPress) this.#pressed.add(row);
		const cancel = this.#after(() => {
			// A bound since dropped, the row taken back from it.
			if (this.#started.get(row) !== token) return;
			this.#cancels.delete(row);
			this.#pressed.delete(row);
			passed();
		});
		if (cancel) this.#cancels.set(row, cancel);
	}

	/** Whether `row`'s bound is running and was started by a press. */
	pressedOnly(row: string): boolean {
		return this.#pressed.has(row);
	}

	/** `row`'s bound stops running; it counts as run, so none starts
	 *  again until it is dropped. */
	stop(row: string): void {
		this.#pressed.delete(row);
		this.#cancels.get(row)?.();
		this.#cancels.delete(row);
	}

	/** `row`'s bound stops, and another may start. */
	drop(row: string): void {
		this.stop(row);
		this.#started.delete(row);
	}
}
