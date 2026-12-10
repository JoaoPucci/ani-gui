/**
 * The hold of a guessed Continue card's slip while the card's quiet
 * settle reads, with the video sources switched on.
 *
 * A guessed card's play answers at once and says where the settle
 * stands (`guess_settle`): settled (the guess stands for the card's
 * row, and the slip asks nothing), nothing settles it (the slip asks),
 * or still reading, with a ticket that lands when the guess settles
 * and ends unlanded when it does not. While it reads the slip keeps
 * its room empty, until the ticket lands, the ticket ends unlanded and
 * what is known says nothing (below), or {@link HOLD_MS} pass,
 * whichever is first; a settle that comes after that still settles the
 * guess, and the question is withdrawn. A play with the switch off
 * carries no settle, and its slip is the released one.
 *
 * The answer reaches the player through the session it opened: the
 * renderer notes each session's settle as its play answers
 * ({@link noteGuessSettle}), and the player follows it by the session
 * in its URL ({@link followSession}).
 *
 * A ticket that ends unlanded is checked against what is known then,
 * with no request ({@link knownNow}): the card's row recording the
 * streamed show, or the source remembering the row's listing. Only
 * when that says nothing does the slip ask. A ticket the backend no
 * longer remembers ends so too: a warm's session may be followed long
 * after the check it carries the ticket of.
 */

import type { CreateSessionResponse, GuessSettle, GuessSettleAsk } from '$lib/api';

/** How long the slip is held while the settle reads: an estimate, the
 *  time a play gives the settling source for its first answer after the
 *  app starts (the backend's `offer::plan::FIRST_ANSWER`). No timing of
 *  its check of a show has been recorded. */
export const HOLD_MS = 5000;

/** Where the settle stands for the slip: its room held empty, asking,
 *  or withdrawn because the guess settled. */
export type Quiet = 'holding' | 'asks' | 'settled';

/** Sessions noted, the oldest let go past this many. */
const KEPT = 64;
/** A session's settle, and whether the episode it opened on is one it
 *  could not verify. */
interface Noted {
	settle: GuessSettle;
	unverified: boolean;
}
const settles = new Map<string, Noted>();

/** Note the settle `session`'s play answered with, if any. */
export function noteGuessSettle(
	session: Pick<CreateSessionResponse, 'session_id' | 'guess_settle' | 'episode_unverified'>
): void {
	if (!session.guess_settle) return;
	settles.delete(session.session_id);
	settles.set(session.session_id, {
		settle: session.guess_settle,
		unverified: session.episode_unverified === true
	});
	while (settles.size > KEPT) {
		const oldest = settles.keys().next().value;
		if (oldest === undefined) break;
		settles.delete(oldest);
	}
}

/** The settle the play that opened `sessionId` answered with; undefined
 *  for a session with none. */
export function guessSettleOf(sessionId: string): GuessSettle | undefined {
	return settles.get(sessionId)?.settle;
}

/** What following a settle takes. */
export interface QuietDeps {
	/** Resolves true once one of `tickets` landed, false once they ended
	 *  unlanded, the wait gave up, or `signal` aborted. */
	landed: (tickets: number[], signal: AbortSignal) => Promise<boolean>;
	/** Run `fn` once `ms` pass; returns what cancels it. Omitted, the
	 *  wall clock's timer. */
	after?: (ms: number, fn: () => void) => () => void;
	/** Whether what is known now settles the guess, asked once its read
	 *  ended unlanded: a ticket the backend no longer remembers ends so.
	 *  Omitted, or failing, nothing is known. */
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
	const move = (to: Quiet) => {
		if (signal.aborted || quiet === to || quiet === 'settled') return;
		quiet = to;
		deps.change(to);
	};
	const stop = (deps.after ?? wallClock)(HOLD_MS, () => move('asks'));
	signal.addEventListener('abort', stop, { once: true });
	const settled = () => {
		if (signal.aborted || quiet === 'settled') return;
		move('settled');
		deps.settled();
	};
	void deps.landed([settle.ticket], signal).then(async (landed) => {
		if (signal.aborted) return stop();
		if (landed) {
			stop();
			return settled();
		}
		const known = deps.known ? await deps.known().catch(() => false) : false;
		stop();
		if (known) settled();
		else move('asks');
	});
	return 'holding';
}

/** What following a session's settle takes: `settled` is told whether
 *  the episode the session opened on is one it could not verify. */
export interface SessionDeps extends Omit<QuietDeps, 'settled'> {
	settled: (unverified: boolean) => void;
}

/** Follow the settle the session `sessionId` was opened with
 *  ({@link followSettle}). Once it lands the session is noted settled,
 *  so a player opened on it again records nothing again. */
export function followSession(
	sessionId: string,
	deps: SessionDeps,
	signal: AbortSignal
): Quiet | undefined {
	const noted = settles.get(sessionId);
	if (!noted) return undefined;
	return followSettle(
		noted.settle,
		{
			...deps,
			settled: () => {
				noteGuessSettle({
					session_id: sessionId,
					guess_settle: { state: 'settled' },
					episode_unverified: noted.unverified
				});
				deps.settled(noted.unverified);
			}
		},
		signal
	);
}

/** Whether what is known now settles the guess the session `as`
 *  plays, asked through `query` (`guessSettleNow`): false for a
 *  session that names no card row or show, or when the ask fails. */
export async function knownNow(
	as: { guessRow?: string; guessId?: string; shownId?: string },
	query: (ask: GuessSettleAsk) => Promise<GuessSettle>
): Promise<boolean> {
	const kitsuId = as.shownId ?? as.guessId;
	if (as.guessRow === undefined || kitsuId === undefined) return false;
	try {
		return (await query({ guess_row: as.guessRow, kitsu_id: kitsuId })).state === 'settled';
	} catch {
		return false;
	}
}

/** `fn` once `ms` pass on the wall clock, and what cancels it. */
function wallClock(ms: number, fn: () => void): () => void {
	const timer = setTimeout(fn, ms);
	return () => clearTimeout(timer);
}

/** Test seam: forget every noted settle. */
export function __resetGuessSettlesForTests(): void {
	settles.clear();
}
