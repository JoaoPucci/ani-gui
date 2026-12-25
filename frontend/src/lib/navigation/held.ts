/**
 * What an action waits for, kept only while the action still holds the
 * page ($lib/navigation/claims): a click that waits for an answer and
 * then acts must not act once the viewer has moved on or the page has
 * gone, or once the viewer started something else since
 * (`pageActions`). Known at once, it is the click's in its own turn, as
 * before. A click on the show page or Home reads its answer through
 * $lib/availability/steps-click, which says when it could not be had;
 * the player's steps read theirs through {@link actWhenHeld}, which
 * settles them the same way.
 */

import { actOnAnswer, answerForClick, clickTarget } from '$lib/availability/steps-click';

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
 *  then (the control shows it is busy) and ended before it acts.
 *
 *  Started from a click nothing catches, it settles as the show page's
 *  clicks do ($lib/availability/steps-click): nothing escapes. An ask
 *  that throws (logged) or rejects is acted on as no answer; a click
 *  that cannot be counted (logged) acts at once on no answer; an `act`
 *  that throws (logged) acts again on no answer, so the press says it
 *  could not check; a hold that cannot be read as the answer lands
 *  (logged) acts on nothing. An answer is never `null`: steps-click reads
 *  `null` as a click that no longer holds. */
export function actWhenHeld<T extends NonNullable<unknown>>(
	known: T | undefined,
	later: () => Promise<T | undefined>,
	click: () => () => boolean,
	act: (value: T | undefined) => void,
	waiting?: () => () => void
): void {
	let holds: () => boolean = () => true;
	const answer = clickTarget(() => {
		if (known !== undefined) return known;
		holds = click();
		return answerForClick(known, later, holds, waiting);
	});
	// Whether the click holds is read again as it acts: two waiting on
	// one answer (a step and auto-play) each read it in their own turn,
	// so the one that acts first passes the other over. A click that
	// began to act, and threw, held: it says it could not check.
	let acting = false;
	const held = (value: T | undefined) => {
		if (!acting && !stillHolds(holds)) return;
		acting = true;
		act(value);
	};
	void actOnAnswer(answer, held, () => held(undefined));
}

/** Whether `holds`; not, logged, when that cannot be read: acting on a
 *  page the click may have left is the worse. */
function stillHolds(holds: () => boolean): boolean {
	try {
		return holds();
	} catch (thrown) {
		console.error('held: whether the click still holds the page could not be read', thrown);
		return false;
	}
}
