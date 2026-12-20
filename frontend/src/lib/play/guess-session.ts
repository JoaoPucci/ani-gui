/**
 * The settle each guessed session was opened with, as its play
 * answered, and the player's following of it by the session in its URL
 * ($lib/play/guess-hold) — split from guess-hold.ts for the per-file
 * complexity bar.
 */

import type { CreateSessionResponse, GuessSettle } from '$lib/api';
import { followSettle, type Quiet, type QuietDeps } from './guess-hold';

/** Sessions noted, the oldest let go past this many. */
const KEPT = 64;
/** A session's settle, whether the episode it opened on is one it
 *  could not verify, and, once it settled after its play answered,
 *  whether the record that asks for is still to be made. */
interface Noted {
	settle: GuessSettle;
	unverified: boolean;
	recordDue?: boolean;
}
const settles = new Map<string, Noted>();

/** Note the settle `session`'s play answered with, if any. */
export function noteGuessSettle(
	session: Pick<CreateSessionResponse, 'session_id' | 'guess_settle' | 'episode_unverified'>
): void {
	if (!session.guess_settle) return;
	keep(session.session_id, {
		settle: session.guess_settle,
		unverified: session.episode_unverified === true
	});
}

/** Keep `noted` for `sessionId`, the latest, letting the oldest go. */
function keep(sessionId: string, noted: Noted): void {
	settles.delete(sessionId);
	settles.set(sessionId, noted);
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

/** What following a session's settle takes: `settled` is told whether
 *  the episode the session opened on is one it could not verify. */
export interface SessionDeps extends Omit<QuietDeps, 'settled'> {
	settled: (unverified: boolean) => void;
}

/** Follow the settle the session `sessionId` was opened with
 *  ({@link followSettle}). Once it lands the session is noted settled,
 *  with its record due until the player says it was made
 *  ({@link noteRecorded}): a player opened on it again before then asks
 *  for the record again, once what is known still settles the guess
 *  (`recordAgain`), and after it, records nothing again. */
export function followSession(
	sessionId: string,
	deps: SessionDeps,
	signal: AbortSignal
): Quiet | undefined {
	const noted = settles.get(sessionId);
	if (!noted) return undefined;
	if (noted.recordDue) recordAgain(noted.unverified, deps, signal);
	return followSettle(
		noted.settle,
		{
			...deps,
			settled: () => {
				keep(sessionId, {
					settle: { state: 'settled' },
					unverified: noted.unverified,
					recordDue: true
				});
				deps.settled(noted.unverified);
			}
		},
		signal
	);
}

/** Ask for a due record again, once what is known still settles the
 *  guess: it reads the card's row as it stands now, which may have been
 *  linked to another show since the settle landed. Failing, nothing is
 *  known; omitted, the settle that landed stands. Not once `signal`
 *  aborted. */
function recordAgain(unverified: boolean, deps: SessionDeps, signal: AbortSignal): void {
	// Nothing holds this ask: a callback that throws, at once or as it
	// is told, is logged, and the player still follows the session.
	const failed = (thrown: unknown) =>
		console.error('guess session: a due record could not be asked for', thrown);
	try {
		if (!deps.known) return deps.settled(unverified);
		void deps
			.known()
			.then(
				(still) => {
					if (still && !signal.aborted) deps.settled(unverified);
				},
				() => {}
			)
			.catch(failed);
	} catch (thrown) {
		failed(thrown);
	}
}

/** Note that the record the settle of `sessionId` asked for is made. */
export function noteRecorded(sessionId: string): void {
	const noted = settles.get(sessionId);
	if (noted) noted.recordDue = false;
}

/** Test seam: forget every noted settle. */
export function __resetGuessSettlesForTests(): void {
	settles.clear();
}
