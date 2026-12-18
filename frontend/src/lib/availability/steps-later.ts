/**
 * A steps question a page's book holds ($lib/availability/steps-book)
 * that failed for good, past the short waits it is asked again after
 * ($lib/availability/steps-ask), is asked again by itself after a
 * longer pause. A page that drew no answer for it says it could not
 * check, and a press asks again, but a viewer who presses nothing would
 * otherwise wait on it for good: the player's previous and next buttons
 * name no episode without an answer. The pauses grow, the last
 * repeating, while the question keeps failing, and start again from the
 * first once one is answered.
 * Nothing is asked once the page has gone. A Continue card's own
 * question, the one its still is read from, is asked again the same way,
 * the cards' together in one request on each pause, the pauses starting
 * again too when a pause finds no card left failing
 * ($lib/history/asked-together).
 */

import { wait } from './steps-ask';

/** The pauses before each further ask, in milliseconds. */
export const ASKED_LATER_AFTER: readonly number[] = [5_000, 15_000, 60_000];

export class AskedLater {
	#ask: () => void;
	#signal: AbortSignal;
	#waits: readonly number[];
	#sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
	#tried = 0;
	#pending = false;

	/** `ask` asks the question again; `signal` is aborted as the page
	 *  goes. */
	constructor(
		ask: () => void,
		signal: AbortSignal,
		waits: readonly number[] = ASKED_LATER_AFTER,
		sleep: (ms: number, signal?: AbortSignal) => Promise<void> = wait
	) {
		this.#ask = ask;
		this.#signal = signal;
		this.#waits = waits;
		this.#sleep = sleep;
	}

	/** The question settled: failed for good, or answered. One pause
	 *  runs at a time. */
	settled(failed: boolean): void {
		if (!failed) {
			this.#tried = 0;
			return;
		}
		if (this.#pending || this.#signal.aborted) return;
		this.#pending = true;
		const ms = this.#waits[Math.min(this.#tried, this.#waits.length - 1)];
		this.#tried += 1;
		this.#sleep(ms, this.#signal).then(
			() => {
				this.#pending = false;
				this.#ask();
			},
			() => {
				this.#pending = false;
			}
		);
	}
}
