/**
 * What an action waits for, kept only while the action still holds the
 * page ($lib/navigation/claims): a click that waits for an answer and
 * then acts must not act once the viewer has moved on or the page has
 * gone, or once the viewer started something else since
 * (`pageActions`). Known at once, it is the click's in its own turn, as
 * before. A click on the show page or Home reads its answer through
 * $lib/availability/steps-click, which says when it could not be had.
 */

/** What a page reads to tell whether a click still holds it. */
export interface PageHold {
	/** The page's visit: another show, or the same one come back to. */
	visit: () => unknown;
	/** Whether the page has gone. */
	gone: () => boolean;
	/** A navigation claim taken now ($lib/navigation/claims). */
	claim: () => () => boolean;
	/** Where on the page the click was made, when that matters (the
	 *  player's episode): a click made at another place holds nothing. */
	place?: () => unknown;
}

export interface PageActions {
	/** An action started now, not from a click that waits: a click still
	 *  waiting is passed over by it. */
	started(): void;
	/** A click made now that waits for an answer: whether it still holds
	 *  the page — the same visit and place, the page still here, no
	 *  navigation away started since, and no other click or action since,
	 *  so the viewer's later choice is the one acted on. */
	click(): () => boolean;
	/** An action the page takes on its own that waits for an answer
	 *  (auto-play at an episode's end): whether it may still act. It
	 *  holds as a click does, but passes over nothing: a click still
	 *  waiting stays the viewer's choice, and once the viewer clicks or
	 *  starts anything, the page's own action is passed over. */
	automatic(): () => boolean;
}

export function pageActions(page: PageHold): PageActions {
	// Clicks and actions, counted in order: a click holds only while it
	// is the latest.
	let latest = 0;
	return {
		started() {
			latest += 1;
		},
		click() {
			return holding(++latest);
		},
		automatic() {
			return holding(latest);
		}
	};

	/** Whether an action made when the count stood at `mine` holds. */
	function holding(mine: number): () => boolean {
		const visit = page.visit();
		const place = page.place?.();
		const here = page.claim();
		return () =>
			latest === mine &&
			page.visit() === visit &&
			page.place?.() === place &&
			!page.gone() &&
			here();
	}
}

/** Act on `known` at once, in this turn. Without it, a click made now
 *  (`click`, from {@link pageActions}) acts on what `later` answers,
 *  only while that click still holds the page, `waiting` begun until
 *  then (the control shows it is busy) and ended before it acts. */
export function actWhenHeld<T>(
	known: T | undefined,
	later: () => Promise<T | undefined>,
	click: () => () => boolean,
	act: (value: T | undefined) => void,
	waiting?: () => () => void
): void {
	if (known !== undefined) return act(known);
	const holds = click();
	const end = waiting?.();
	void later().then((value) => {
		end?.();
		if (holds()) act(value);
	});
}
