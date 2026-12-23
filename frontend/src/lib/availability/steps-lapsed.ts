/**
 * An answer the steps book drew, and what becomes of it once it lapsed
 * (it said when to ask again, $lib/availability/steps-lapse): held
 * under no place's key, so no place takes it as its own and no page
 * draws from it while its question is asked again. Split from
 * $lib/availability/steps-book.svelte.ts so the rule is tested on its
 * own.
 */

import type { Steps } from './steps';

/** The key an answer drawn is held under once it lapsed: no place's. */
export const LAPSED = '\u0000lapsed';

/** An answer drawn: the place it answers, by key and by number, and
 *  the steps for each viewer. */
export interface Answer {
	key: string;
	seq: number;
	steps: Record<string, Steps>;
	/** The question each viewer's steps answer, by its key
	 *  (`JSON.stringify` of the ask). */
	asked: Record<string, string>;
}

/** The steps `answer` gives the viewer `id`, when they answer the
 *  question `ask` (its key) for that viewer; nothing for any other
 *  question, so a page never draws for a viewer the answer to a
 *  question it no longer asks, and nothing once the answer lapsed. */
export function answeredFor(answer: Answer | null, id: string, ask: string): Steps | undefined {
	if (!answer || answer.key === LAPSED) return undefined;
	return answer.asked[id] === ask ? answer.steps[id] : undefined;
}

/** `drawn`, lapsed: held under no place's key. */
export function lapse(drawn: Answer): Answer {
	return { ...drawn, key: LAPSED };
}

/** The answer, when it is the one for the place `wanted`. */
export function drawnFor(answer: Answer | null, wanted: string): Answer | undefined {
	return answer?.key === wanted ? answer : undefined;
}

/** Whether `next` answers what `drawn` answers, alike: the same place,
 *  the same questions, the same steps. Drawn in its place, it would
 *  change nothing a page shows, yet rerun everything that reads it. */
export function sameAnswer(drawn: Answer | null, next: Answer): boolean {
	return (
		drawn !== null &&
		drawn.key === next.key &&
		JSON.stringify(drawn.asked) === JSON.stringify(next.asked) &&
		JSON.stringify(drawn.steps) === JSON.stringify(next.steps)
	);
}
