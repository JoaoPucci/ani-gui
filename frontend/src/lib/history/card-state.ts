/**
 * What a Continue card on Home is, from what the page knows of its row:
 * which element it is, which look it is drawn from, the line it says in
 * place of its episode, whether it reads as busy and what a click does.
 *
 * The page reads the facts (its stores, the steps book, the card gates)
 * and draws the result. The artwork and text themselves are the look
 * book's ($lib/history/look-book): this decides only which of its two
 * draws a card takes, and with which match.
 *
 * - A card whose row was played through to the finale hands off to the
 *   next show's page.
 * - A card not matched yet (or matched to a show still airing whose
 *   first schedule it waits for, {@link drawnShow}) is busy and inert,
 *   drawn with no match (a skeleton, or a card remembered from the last
 *   visit with its artwork and show, naming no episode): a click then could
 *   only mis-route.
 * - A card whose match failed outright links to a search for its title.
 * - A matched card is a button, clicking it plays, and its look follows
 *   the first of these that holds:
 *   - its check was given up and its episode turns on the source's
 *     count (`unsure`, $lib/history/card-gate): the art it already
 *     shows, else its show's poster, its name and "Next episode";
 *   - where it goes was asked and the question failed (`unanswered`):
 *     the same look, saying it could not check, a click asking again;
 *   - it was just linked to another show whose check is still out
 *     (`linking`): drawn as that show, busy, naming no episode;
 *   - no answer yet: drawn as it is before its match lands, busy;
 *   - answered: its episode, or, when that episode cannot be played
 *     right now (`held`, $lib/history/continue-held), a line saying
 *     so, a click checking again.
 */
import { drawnMatch } from './continue-ask';

/** The element a card is drawn as. */
export type CardElement = 'handoff' | 'button' | 'loading' | 'search';

/** What the card's episode line gives its two rows to, in place of the
 *  episode: the held line, the held line while it checks again, the
 *  could-not-check line, or none. */
export type CardLine = 'held' | 'held-checking' | 'unchecked' | null;

/** What the page knows of one card's row. */
export interface CardFacts<M> {
	/** The row was played through to its finale: the card moves on to
	 *  the next show's page. */
	handoff: boolean;
	/** The show the card is drawn as ({@link drawnShow}): undefined while
	 *  its row is being matched, null once matching failed. */
	match: M | null | undefined;
	/** Matched, with an episode to play
	 *  ($lib/history/resolve `kitsuEpisode`). */
	resumable: boolean;
	/** Where the card goes is asked ($lib/history/continue-ask). */
	asked: boolean;
	/** The episode the answer to that question names, null while none
	 *  is drawn. */
	episode: number | null;
	/** The cards' question failed ($lib/availability/steps-book). */
	stepsFailed: boolean;
	/** Its gate is `unsure` ($lib/history/card-gate). */
	unsure: boolean;
	/** Linked to another show on this page. */
	linked: boolean;
	/** Its check has landed ($lib/history/checked-rows). */
	checked: boolean;
	/** The episode it names cannot be played right now
	 *  ($lib/history/continue-held `cardHeld`, which holds only an
	 *  episode named, so only a matched card's). */
	held: boolean;
	/** It is checked again for that, now. */
	heldChecking: boolean;
}

/** What a card is drawn as. */
export interface CardState<M> {
	element: CardElement;
	/** The match its look and text are read with
	 *  ($lib/history/continue-ask `drawnMatch`): none while it waits for
	 *  where it goes. */
	drawn: M | null | undefined;
	/** The show it is drawn as with no episode named, from the look it
	 *  already draws (the look book's `unanswered`); null when it is
	 *  drawn from its details. */
	untoldShow: M | null;
	/** "Next episode", naming no number. */
	nextLine: boolean;
	line: CardLine;
	/** Its line says a press checks again. */
	again: boolean;
	/** Busy whatever its look: waiting for where it goes (given up or
	 *  failed, it waits for nothing; linking, it does), or being checked
	 *  again. {@link cardBusy} adds the look's own wait. */
	busy: boolean;
	/** A click checks its episode again rather than playing. */
	checkAgain: boolean;
}

/** The show a card is drawn as: `known`, but for a show still airing
 *  that waits, briefly, for its first schedule, none yet, so the card
 *  is drawn as one still being matched and offers no episode it would
 *  take back. */
export function drawnShow<M>(
	known: M | null | undefined,
	waitsForAiring: (match: M) => boolean
): M | null | undefined {
	return known && waitsForAiring(known) ? undefined : known;
}

/** What the card with the facts `f` is drawn as. */
export function cardState<M>(f: CardFacts<M>): CardState<M> {
	const playable = f.resumable && f.match != null;
	// Matched, and where it goes not answered yet.
	const waiting = playable && f.episode === null;
	const drawn = drawnMatch(f.match, waiting);
	const unsure = playable && f.unsure;
	const unanswered = waiting && f.asked && f.stepsFailed;
	const untold = unsure || unanswered;
	const linking = waiting && f.linked && !f.checked;
	const heldChecking = f.held && f.heldChecking;
	return {
		element: f.handoff
			? 'handoff'
			: playable
				? 'button'
				: f.match === undefined
					? 'loading'
					: 'search',
		drawn,
		untoldShow: untold || linking ? (f.match as M) : null,
		nextLine: unsure,
		line: f.held ? (heldChecking ? 'held-checking' : 'held') : unanswered ? 'unchecked' : null,
		again: (f.held && !heldChecking) || unanswered,
		busy: (drawn === undefined && !untold) || heldChecking,
		checkAgain: f.held
	};
}

/** Whether a card reads as busy: {@link CardState} `busy`, or its look
 *  or text still a placeholder. */
export function cardBusy(
	state: Pick<CardState<unknown>, 'busy'>,
	card: { look: unknown; text: unknown }
): boolean {
	return card.look === null || card.text === null || state.busy;
}
