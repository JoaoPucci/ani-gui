/**
 * An answer the steps book drew, and what becomes of it once it lapsed
 * (it said when to ask again, $lib/availability/steps-lapse): held
 * under no place's key, so no place takes it as its own, while it
 * still says which place it answered, until that place's question fails
 * again. Split from $lib/availability/steps-book.svelte.ts so the rule
 * is tested on its own.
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
	/** Once it lapsed, the place it answered. */
	lapsedFrom?: string;
}

/** The steps `answer` gives the viewer `id`, when they answer the
 *  question `ask` (its key) for that viewer; nothing for any other
 *  question, so a page never draws for a viewer the answer to a
 *  question it no longer asks. A lapsed answer still answers its
 *  question while that is asked again, and no longer once it came back
 *  unanswered ({@link afterQuestion}); never, with `lapsed` false. */
export function answeredFor(
	answer: Answer | null,
	id: string,
	ask: string,
	lapsed = true
): Steps | undefined {
	if (!answer || (answer.key === LAPSED && (!lapsed || answer.lapsedFrom === undefined)))
		return undefined;
	return answer.asked[id] === ask ? answer.steps[id] : undefined;
}

/** `drawn`, lapsed: held under no place's key, still saying which place
 *  it answered. */
export function lapse(drawn: Answer): Answer {
	return { ...drawn, key: LAPSED, lapsedFrom: drawn.key };
}

/** The answer, when it is the one for the place `wanted`. */
export function drawnFor(answer: Answer | null, wanted: string): Answer | undefined {
	return answer?.key === wanted ? answer : undefined;
}

/** The answer, when it is one that lapsed for the place `wanted`. */
export function lapsedFor(answer: Answer | null, wanted: string): Answer | undefined {
	return answer?.key === LAPSED && answer.lapsedFrom === wanted ? answer : undefined;
}

/** The steps a lapsed answer for the place `wanted` gives the viewer
 *  `id`: none once that viewer's question came back unanswered in any
 *  place ({@link afterQuestion}). */
export function lapsedStepsFor(
	answer: Answer | null,
	wanted: string,
	id: string
): Steps | undefined {
	const lapsed = lapsedFor(answer, wanted);
	return lapsed && Object.hasOwn(lapsed.asked, id) ? lapsed.steps[id] : undefined;
}

/** The answer drawn once a question for the place `asked` came back,
 *  whole or not, `questions` being what it asked each viewer (by key,
 *  as {@link Answer.asked}). A lapsed answer whose place came back
 *  unanswered no longer answers it; a lapsed answer no longer answers a
 *  viewer whose same question came back unanswered in any place
 *  ({@link answeredFor}); any other is left as it is. */
export function afterQuestion(
	answer: Answer | null,
	asked: string,
	whole: boolean,
	questions: Record<string, string> = {}
): Answer | null {
	if (whole || !answer || answer.key !== LAPSED) return answer;
	const kept = Object.entries(answer.asked).filter(([id, ask]) => questions[id] !== ask);
	const lapsedFrom = answer.lapsedFrom === asked ? undefined : answer.lapsedFrom;
	if (lapsedFrom === answer.lapsedFrom && kept.length === Object.keys(answer.asked).length)
		return answer;
	return { ...answer, lapsedFrom, asked: Object.fromEntries(kept) };
}
