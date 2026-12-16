/**
 * What an answer to the steps book's question does once it lands
 * ($lib/availability/steps-book): split from the book for the per-file
 * complexity bar, and pure, so every order of places, answers and
 * failures is held by its own tests.
 */

/** A place the book held: its key, and its number in the order the
 *  page held places. */
export interface Place {
	key: string;
	seq: number;
}

/** Where the book stands when an answer lands. */
export interface Landing {
	/** The place the answer was asked for. */
	asked: Place;
	/** Whether the answer is whole: one per ask, none failed. */
	whole: boolean;
	/** The place the page holds now. */
	wanted: Place;
	/** The answer drawn now, if any. */
	drawn: Place | null;
}

/** What the book does with an answer that lands:
 *  - `stop`: the place held now was answered at once meanwhile, so
 *    this answer is for an older place and nothing more is asked;
 *  - `failed`: the answer for the place held now failed, which stays
 *    so until the page moves or an action asks again;
 *  - `again`: the place held now is asked for, whatever became of
 *    this ask — it was for a place since left, and either failed or
 *    lands under an answer drawn for a newer place;
 *  - `draw`: the answer is drawn, numbered `seq` — the place held now
 *    when it was asked for that, else the place it was asked for. */
export type Landed =
	| { then: 'stop' }
	| { then: 'failed' }
	| { then: 'again' }
	| { then: 'draw'; seq: number };

export function landed({ asked, whole, wanted, drawn }: Landing): Landed {
	if (drawn?.key === wanted.key) return { then: 'stop' };
	const current = asked.key === wanted.key;
	if (!whole) return current ? { then: 'failed' } : { then: 'again' };
	if (current) return { then: 'draw', seq: wanted.seq };
	if ((drawn?.seq ?? 0) > asked.seq) return { then: 'again' };
	return { then: 'draw', seq: asked.seq };
}

/** What a book knows when something asks it to ask: whether it has
 *  ended, whether a question is out, and the place drawn and the place
 *  held, by key. */
export interface Asking {
	ended: boolean;
	out: boolean;
	drawn: string | undefined;
	wanted: string;
}

/** Whether a question goes out now: never once the book ended, never
 *  beside one already out (that one asks for the place held when it
 *  lands), and only when the place held is not the one drawn. */
export function asksNow({ ended, out, drawn, wanted }: Asking): boolean {
	return !ended && !out && drawn !== wanted;
}

/** Whether the question for the place the page holds now (`wanted`)
 *  could not be answered: it failed for good for that place
 *  (`failedFor`, the place whose question did, or null), and the answer
 *  drawn (`drawn`, its place's key) is for another place, or none. */
export function unanswered(
	failedFor: string | null,
	drawn: string | undefined,
	wanted: string
): boolean {
	return failedFor === wanted && drawn !== wanted;
}
