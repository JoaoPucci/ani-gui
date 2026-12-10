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

/** Note that the record the settle of `sessionId` asked for is made. */
export function noteRecorded(sessionId: string): void {
	void sessionId;
}

/** Test seam: forget every noted settle. */
export function __resetGuessSettlesForTests(): void {
	settles.clear();
}
