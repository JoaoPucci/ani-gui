/**
 * A click that acts on where the steps go ($lib/availability/steps-book):
 * at once, in its own turn, when the answer for the page as it is now is
 * in; else once it lands, the control marked busy meanwhile, and only
 * while the click still holds the page ($lib/navigation/held). When the
 * answer cannot be had, the backend out of reach past the short waits
 * it is asked again after ($lib/availability/steps-ask), the click is
 * told so, and the page says so rather than act on nothing in silence.
 * The question is asked again on the next click.
 */

/** The answer could not be had: the backend could not be asked. */
export const NOT_ANSWERED: unique symbol = Symbol('not answered');

/** What a click acts on: the answer, or {@link NOT_ANSWERED}. */
export type ClickAnswer<T> = T | typeof NOT_ANSWERED;

/** What a click made now acts on: `known` at once, in this turn, when
 *  it is in; else what `later` gives once it lands, `waiting` begun
 *  until then and ended before the click acts, {@link NOT_ANSWERED}
 *  when nothing could be had, and `null` when `holds` says the click no
 *  longer holds the page. */
export function answerForClick<T>(
	known: T | undefined,
	later: () => Promise<T | undefined>,
	holds: () => boolean,
	waiting?: () => () => void
): ClickAnswer<T> | Promise<ClickAnswer<T> | null> {
	if (known !== undefined) return known;
	const end = waiting?.();
	const landed = (value: T | undefined): ClickAnswer<T> | null => {
		end?.();
		if (!holds()) return null;
		return value === undefined ? NOT_ANSWERED : value;
	};
	return later().then(landed, () => landed(undefined));
}

/** Act on what {@link answerForClick} gave: `act` on an answer,
 *  `unanswered` when none could be had, at once, in this turn, when it
 *  was known; nothing for a click that no longer holds the page. */
export function actOnAnswer<T>(
	answer: ClickAnswer<T> | Promise<ClickAnswer<T> | null>,
	act: (value: T) => void,
	unanswered: () => void
): void | Promise<void> {
	const take = (value: ClickAnswer<T> | null) => {
		if (value === null) return;
		if (value === NOT_ANSWERED) unanswered();
		else act(value);
	};
	if (answer instanceof Promise) return answer.then(take);
	take(answer);
}
