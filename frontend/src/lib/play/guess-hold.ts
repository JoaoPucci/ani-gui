/**
 * The hold of a guessed Continue card's slip while the card's quiet
 * settle reads, with the video sources switched on.
 *
 * A guessed card's play answers at once and says where the settle
 * stands (`guess_settle`): settled (the guess stands for the card's
 * row, and the slip asks nothing), nothing settles it (the slip asks),
 * or still reading, with a ticket that lands when the guess settles
 * and ends unlanded when it does not. While it reads the slip keeps
 * its room empty, until the ticket ends and what is known then answers,
 * or {@link HOLD_MS} pass, whichever is first; a settle that comes
 * after that still settles the guess, and the question is withdrawn. A
 * play with the switch off carries no settle, and its slip is the
 * released one.
 *
 * The answer reaches the player through the session it opened: the
 * renderer notes each session's settle as its play answers
 * (`noteGuessSettle`), and the player follows it by the session in its
 * URL (`followSession`), both in $lib/play/guess-session.
 *
 * A ticket that ends, landed or not, is checked against what is known
 * then, with no request to any source (`knownNow`,
 * `$lib/play/guess-known`): the
 * card's row recording the streamed show, or, for a row that records
 * none, the source remembering the row's listing. The row is read as
 * it stands then, so a card the viewer linked to another show
 * meanwhile settles nothing. Only when that says nothing does the slip
 * ask. A ticket the backend no longer remembers ends unlanded: a warm's
 * session may be followed long after the check it carries the ticket
 * of.
 */

import type { GuessSettle } from '$lib/api';

/** How long the slip is held while the settle reads: an estimate, the
 *  time a play gives the settling source for its first answer after the
 *  app starts (the backend's `offer::plan::FIRST_ANSWER`). No timing of
 *  its check of a show has been recorded. */
export const HOLD_MS = 5000;

/** Where the settle stands for the slip: its room held empty, asking,
 *  or withdrawn because the guess settled. */
export type Quiet = 'holding' | 'asks' | 'settled';

/** What following a settle takes. */
export interface QuietDeps {
	/** Resolves true once one of `tickets` landed, false once they ended
	 *  unlanded, the wait gave up, or `signal` aborted. */
	landed: (tickets: number[], signal: AbortSignal) => Promise<boolean>;
	/** Run `fn` once `ms` pass; returns what cancels it. Omitted, the
	 *  wall clock's timer. */
	after?: (ms: number, fn: () => void) => () => void;
	/** Whether what is known now settles the guess, asked once its read
	 *  ended, landed or not: it reads the card's row as it stands then,
	 *  and a ticket the backend no longer remembers ends unlanded.
	 *  Failing, nothing is known, so a landed read whose ask fails asks
	 *  the viewer; omitted, the read's landing decides. */
	known?: () => Promise<boolean>;
	/** The settle moved to `quiet`. */
	change: (quiet: Quiet) => void;
	/** The guess settled after its play answered: what the play recorded
	 *  as a guess is to be recorded as the show. */
	settled: () => void;
}

/** Follow `settle`: the state the slip starts in, undefined for a play
 *  that carries none; later moves go to `deps`, until `signal` aborts. */
export function followSettle(
	settle: GuessSettle | undefined,
	deps: QuietDeps,
	signal: AbortSignal
): Quiet | undefined {
	if (!settle) return undefined;
	if (settle.state === 'settled') return 'settled';
	if (settle.state === 'ask' || settle.ticket === undefined) return 'asks';
	let quiet: Quiet = 'holding';
	// Nothing holds a move: the page's change that throws is logged.
	const move = (to: Quiet) => {
		if (signal.aborted || quiet === to || quiet === 'settled') return;
		quiet = to;
		try {
			deps.change(to);
		} catch (thrown) {
			console.error('guess hold: the slip could not be moved', thrown);
		}
	};
	const stop = (deps.after ?? wallClock)(HOLD_MS, () => move('asks'));
	signal.addEventListener('abort', stop, { once: true });
	// The guess is recorded as the show whatever moving the slip does.
	const settled = () => {
		if (signal.aborted || quiet === 'settled') return;
		move('settled');
		deps.settled();
	};
	// Nothing holds this promise: a wait that rejects, or a callback that
	// throws, is logged, and the hold, if still running, asks as it ends.
	const tickets = [settle.ticket];
	void waitFor(() => deps.landed(tickets, signal))
		.then(async (landed) => {
			if (signal.aborted) return stop();
			// Landed or not, what is known now decides: it reads the card's
			// row as it stands, which the viewer may have linked meanwhile.
			const known = deps.known ? await deps.known().catch(() => false) : landed;
			stop();
			if (known) settled();
			else move('asks');
		})
		.catch((thrown) => console.error('guess hold: the settle could not be followed', thrown));
	return 'holding';
}

/** What `wait` returns, or a promise that rejects with what it threw
 *  before returning one. */
function waitFor<T>(wait: () => Promise<T>): Promise<T> {
	try {
		return wait();
	} catch (thrown) {
		return Promise.reject(thrown);
	}
}

/** `fn` once `ms` pass on the wall clock, and what cancels it. */
function wallClock(ms: number, fn: () => void): () => void {
	const timer = setTimeout(fn, ms);
	return () => clearTimeout(timer);
}
