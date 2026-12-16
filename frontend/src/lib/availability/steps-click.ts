/**
 * A click that acts on where the steps go ($lib/availability/steps-book).
 */

/** The answer could not be had: the backend could not be asked. */
export const NOT_ANSWERED: unique symbol = Symbol('not answered');

/** What a click acts on: the answer, or {@link NOT_ANSWERED}. */
export type ClickAnswer<T> = T | typeof NOT_ANSWERED;

/** What a click made now acts on. */
export function answerForClick<T>(
	known: T | undefined,
	later: () => Promise<T | undefined>,
	holds: () => boolean,
	waiting?: () => () => void
): ClickAnswer<T> | Promise<ClickAnswer<T> | null> {
	void [known, later, holds, waiting];
	return Promise.resolve(null);
}

/** Act on what {@link answerForClick} gave. */
export function actOnAnswer<T>(
	answer: ClickAnswer<T> | Promise<ClickAnswer<T> | null>,
	act: (value: T) => void,
	unanswered: () => void
): void | Promise<void> {
	void [answer, act, unanswered];
}
