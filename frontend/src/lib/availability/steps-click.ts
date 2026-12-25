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
 *  longer holds the page. Started from a click nothing catches: a busy
 *  marker or end that throws is logged and the click still answered, a
 *  hold check that throws is logged and gives nothing (acting on a page
 *  the click may have left is the worse), and an ask that throws is
 *  logged and read as one that failed. */
export function answerForClick<T>(
	known: T | undefined,
	later: () => Promise<T | undefined>,
	holds: () => boolean,
	waiting?: () => () => void
): ClickAnswer<T> | Promise<ClickAnswer<T> | null> {
	if (known !== undefined) return known;
	const end = logged(() => waiting?.(), 'the click could not be marked busy');
	const landed = (value: T | undefined): ClickAnswer<T> | null => {
		logged(() => end?.(), 'the click could not leave its busy look');
		if (!logged(holds, 'whether the click still holds the page could not be read')) return null;
		return value === undefined ? NOT_ANSWERED : value;
	};
	return asked(later).then(landed, () => landed(undefined));
}

/** What a click acts on, as `read` works it out from the page; a throw
 *  there is the click going unanswered, logged, since the click handler
 *  that awaits it, or the `void` that starts it, catches nothing. */
export function clickTarget<T>(
	read: () => ClickAnswer<T> | Promise<ClickAnswer<T> | null>
): ClickAnswer<T> | Promise<ClickAnswer<T> | null> {
	try {
		return read();
	} catch (thrown) {
		console.error('steps-click: what the click acts on could not be worked out', thrown);
		return NOT_ANSWERED;
	}
}

/** Act on what {@link answerForClick} gave: `act` on an answer,
 *  `unanswered` when none could be had, at once, in this turn, when it
 *  was known; nothing for a click that no longer holds the page. An
 *  `act` that throws falls back to `unanswered`, and every throw is
 *  logged on one line; an answer that rejects is logged and acts on
 *  nothing. Nothing escapes: callers start it with `void`. */
export function actOnAnswer<T>(
	answer: ClickAnswer<T> | Promise<ClickAnswer<T> | null>,
	act: (value: T) => void,
	unanswered: () => void
): void | Promise<void> {
	const take = (value: ClickAnswer<T> | null) => {
		if (value === null) return;
		if (value === NOT_ANSWERED) logged(unanswered, 'the click could not say it went unanswered');
		else acted(value, act, unanswered);
	};
	if (answer instanceof Promise)
		return answer.then(take, (thrown) =>
			console.error('steps-click: the click could not be answered', thrown)
		);
	take(answer);
}

function acted<T>(value: T, act: (value: T) => void, unanswered: () => void): void {
	try {
		act(value);
	} catch (thrown) {
		const also: unknown[] = [];
		try {
			unanswered();
		} catch (again) {
			also.push(again);
		}
		console.error('steps-click: the click could not act on its answer', thrown, ...also);
	}
}

/** What `step` returns, or undefined, logged, when it throws. */
function logged<R>(step: () => R, what: string): R | undefined {
	try {
		return step();
	} catch (thrown) {
		console.error(`steps-click: ${what}`, thrown);
		return undefined;
	}
}

/** `later`'s promise, or a rejected one, logged, when it throws before
 *  handing one back. */
function asked<T>(later: () => Promise<T>): Promise<T> {
	try {
		return later();
	} catch (thrown) {
		console.error('steps-click: the ask could not be sent', thrown);
		return Promise.reject(thrown);
	}
}
