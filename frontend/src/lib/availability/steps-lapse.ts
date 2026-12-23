/**
 * When the answer a page's steps book draws ($lib/availability/
 * steps-book) lapses. An answer that read something that lapses says
 * when to ask again (`recheck_in`, $lib/availability/steps-kept), and
 * the book asks its question again then: when the answer kept lapses,
 * which for an answer a book took from those kept is that long after it
 * was first given, not after the book drew it. Split from the book for
 * the per-file complexity bar.
 */

import type { Steps } from './steps';
import { lapsesAt } from './steps-kept';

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
		const now = Date.now();
		const at = lapseAt(drawn.steps, now);
		if (at === null || this.#signal.aborted) return;
		this.#timer = setTimeout(() => this.#lapsed(drawn), Math.max(0, at - now));
	}
}

/** When the soonest of `steps`, drawn at `now` (milliseconds), lapses:
 *  as it was kept ({@link lapsesAt}), else `recheck_in` after `now`;
 *  `null` when none says when to ask again. */
export function lapseAt(steps: Record<string, Steps>, now: number): number | null {
	const ats = Object.values(steps)
		.map(
			(one) =>
				lapsesAt(one) ?? (typeof one.recheck_in === 'number' ? now + one.recheck_in * 1000 : null)
		)
		.filter((n): n is number => n !== null);
	return ats.length === 0 ? null : Math.min(...ats);
}
