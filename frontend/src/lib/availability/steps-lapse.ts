/**
 * When the answer a page's steps book draws ($lib/availability/
 * steps-book) lapses. An answer that read something that lapses says
 * when to ask again (`recheck_in`, $lib/availability/steps-kept), and
 * the book asks its question again then. Split from the book for the
 * per-file complexity bar.
 */

import type { Steps } from './steps';

/** An answer drawn: the steps for each viewer, by key. */
export interface Drawn {
	steps: Record<string, Steps>;
}

export class Lapse<A extends Drawn> {
	#lapsed: (drawn: A) => void;
	#signal: AbortSignal;
	#timer: ReturnType<typeof setTimeout> | undefined;

	/** `lapsed` is called with the answer drawn once it lapses; `signal`
	 *  is aborted as the page goes, and nothing lapses after. */
	constructor(lapsed: (drawn: A) => void, signal: AbortSignal) {
		this.#lapsed = lapsed;
		this.#signal = signal;
		signal.addEventListener('abort', () => clearTimeout(this.#timer), { once: true });
	}

	/** `drawn` is the answer drawn now. It lapses when one of its steps
	 *  says when to ask again, and the answer drawn before it no longer
	 *  does: a lapse is only ever for the answer drawn last. */
	drawn(drawn: A): void {
		clearTimeout(this.#timer);
		const secs = lapseIn(drawn.steps);
		if (secs === null || this.#signal.aborted) return;
		this.#timer = setTimeout(() => this.#lapsed(drawn), secs * 1000);
	}
}

/** The soonest any of `steps` lapses, in seconds after it was given:
 *  the least `recheck_in` among them, or `null` when none says. */
export function lapseIn(steps: Record<string, Steps>): number | null {
	const secs = Object.values(steps)
		.map((one) => one.recheck_in)
		.filter((n): n is number => typeof n === 'number');
	return secs.length === 0 ? null : Math.min(...secs);
}
