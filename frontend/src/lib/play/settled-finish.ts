/**
 * A guessed card's session whose file was watched to its end before its
 * guess settled ($lib/play/guess-hold). Finishing the file recorded its
 * last episode and wrote nothing to the trackers
 * ($lib/play/finished-file). The record a settle asks for afterwards
 * ($lib/play/settled-record) is then the file's end again: finishing it
 * is asked once more, now as the settled session's, and its last
 * episode reaches the trackers. The record of the episode the play
 * started on would set them to the file's first episode, behind the
 * watch.
 *
 * What finishing a session's file came to is kept by the session: a
 * settle that lands while the answer is still on its way waits for it,
 * and a player opened on the session again still knows it.
 *
 * Scaffolding: nothing is kept yet, and a late settle records the play.
 */

/** Note that `sessionId`'s file was watched to its end, finishing it
 *  recording what `recorded` answers: the file's last episode, or
 *  `null` for none. */
export function noteFileEnd(sessionId: string, recorded: Promise<number | null>): void {
	void sessionId;
	void recorded;
}

/** What finishing `sessionId`'s file recorded, as `noteFileEnd` was
 *  told it; undefined for a session whose file was not watched to its
 *  end. */
export function fileEndOf(sessionId: string): Promise<number | null> | undefined {
	void sessionId;
	return undefined;
}

/** What a late settle's record takes. */
export interface SettledFinishDeps {
	/** Record the episode the play started on, as the show. */
	record: () => unknown;
	/** Finish the session's file again, as the settled session's. */
	finishAgain: () => unknown;
}

/** Make a late settle's record: once `ended`, finishing the session's
 *  file, recorded an episode, the file is finished again; otherwise the
 *  play is recorded. Never rejects. */
export async function recordSettled(
	ended: Promise<number | null> | undefined,
	deps: SettledFinishDeps
): Promise<void> {
	void ended;
	deps.record();
}

/** Test seam: forget every file end noted. */
export function __resetFileEndsForTests(): void {}
