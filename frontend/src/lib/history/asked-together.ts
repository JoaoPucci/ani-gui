/**
 * The Continue cards' failed questions, asked again together
 * ($lib/history/row-asks): one set of pauses
 * ($lib/availability/steps-later) for every card, each pause asking
 * every card then failed in one steps request. A card asked outside a
 * pause is asked by itself. A card whose ask cannot be made at a pause
 * is asked at the next, and a pause with no card left failing starts
 * the pauses again from the first.
 */

import type { Steps, StepsAsk } from '$lib/availability/steps';
import { AskedLater } from '$lib/availability/steps-later';

export interface AskedTogether {
	/** One ask's episode: in the pause's request while one is being
	 *  made, else by itself. Undefined when the backend could not
	 *  answer. */
	send: (ask: StepsAsk) => Promise<number | undefined>;
	/** A card's ask settled, failed or answered: the pauses go on, or
	 *  start again. Nothing without a `signal`. */
	settled: (failed: boolean) => void;
}

/** `retries` are what ask each failed card again, read at each pause;
 *  `signal` is aborted as the page goes. */
export function askedTogether(
	steps: (asks: StepsAsk[]) => Promise<Steps[]>,
	retries: () => Iterable<() => void>,
	signal?: AbortSignal
): AskedTogether {
	let batch: { ask: StepsAsk; answer: (episode: number | undefined) => void }[] | null = null;
	const askAgain = () => {
		batch = [];
		let threw = false;
		for (const retry of retries()) {
			// A card whose ask cannot be made is not asked in this pause;
			// the others are, and it is asked at the next.
			try {
				retry();
			} catch (broke) {
				threw = true;
				console.error('asked-together: a card could not be asked again', broke);
			}
		}
		const asked = batch;
		batch = null;
		// A card whose ask could not be made keeps the pauses going.
		// Without one, and with nothing failing left to ask, they start
		// again.
		if (threw || asked.length === 0) settled(threw);
		if (asked.length === 0) return;
		void steps(asked.map((a) => a.ask)).then(
			(answers) => asked.forEach((a, i) => a.answer(answers[i]?.resume.episode)),
			() => asked.forEach((a) => a.answer(undefined))
		);
	};
	const later = signal ? new AskedLater(askAgain, signal) : null;
	const settled = (failed: boolean): void => later?.settled(failed);
	const send = (ask: StepsAsk): Promise<number | undefined> => {
		if (batch) {
			const joined = batch;
			return new Promise((answer) => joined.push({ ask, answer }));
		}
		return steps([ask]).then(
			(answers) => answers[0]?.resume.episode,
			() => undefined
		);
	};
	return { send, settled };
}
