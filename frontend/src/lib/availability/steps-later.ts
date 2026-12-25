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
 * A question that throws as it is asked again, or whose asking rejects,
 * failed: the throw is logged, and the pauses go on.
 * Nothing is asked once the page has gone. A Continue card's own
 * question, the one its still is read from, is asked again the same way,
 * the cards' together in one request on each pause, the pauses starting
 * again too when a pause finds no card left failing
 * ($lib/history/asked-together).
 */

import { wait } from './steps-ask';

/** The pauses before each further ask, in milliseconds. */
export const ASKED_LATER_AFTER: readonly number[] = [5_000, 15_000, 60_000];

/** What asks a question again: nothing, or a promise of its asking. */
export type AskAgain = () => void | PromiseLike<unknown>;

export class AskedLater {
	#ask: AskAgain;
	#signal: AbortSignal;
	#waits: readonly number[];
	#sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
	#tried = 0;
	#pending = false;

	/** `ask` asks the question again; `signal` is aborted as the page
	 *  goes. */
	constructor(
		ask: AskAgain,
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
				this.#askAgain();
			},
			() => {
				this.#pending = false;
			}
		);
	}

	/** Ask the question again. A throw asking it, or a rejection of its
	 *  asking, is a failure: logged, and asked again after the next
	 *  pause. */
	#askAgain(): void {
		let asking: PromiseLike<unknown> | undefined;
		try {
			asking = this.#ask() as PromiseLike<unknown> | undefined;
		} catch (broke) {
			return this.#broke(broke);
		}
		asking?.then(undefined, (broke: unknown) => this.#broke(broke));
	}

	#broke(broke: unknown): void {
		console.error('steps-later: a question could not be asked again', broke);
		this.settled(true);
	}
}
