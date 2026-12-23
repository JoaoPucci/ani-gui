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
 */

/** Sessions kept, the oldest let go past this many. */
const KEPT = 64;
const ends = new Map<string, Promise<number | null>>();

/** What finishing a session's file came to: still asked, or answered
 *  with the episode it recorded (`null` for none, or a failure). */
export type FileEnd = { state: 'asking' } | { state: 'answered'; marked: number | null };

/** Note that `sessionId`'s file was watched to its end, finishing it
 *  recording what `recorded` answers: the file's last episode, or
 *  `null` for none. `answered` is told once it answers (scaffolding:
 *  nothing tells it yet). */
export function noteFileEnd(
	sessionId: string,
	recorded: Promise<number | null>,
	answered?: () => void
): void {
	void answered;
	ends.delete(sessionId);
	ends.set(sessionId, recorded);
	while (ends.size > KEPT) {
		const oldest = ends.keys().next().value;
		if (oldest === undefined) break;
		ends.delete(oldest);
	}
}

/** What finishing `sessionId`'s file recorded, as `noteFileEnd` was
 *  told it; undefined for a session whose file was not watched to its
 *  end. */
export function fileEndOf(sessionId: string): Promise<number | null> | undefined {
	return ends.get(sessionId);
}

/** What a late settle's record takes. */
export interface SettledFinishDeps {
	/** Record the episode the play started on, as the show. */
	record: () => unknown;
	/** Finish the session's file again, as the settled session's. */
	finishAgain: () => unknown;
}

/** Make a late settle's record: once `ended`, finishing the session's
 *  file, recorded an episode, the file is finished again; otherwise
 *  (nothing recorded past the play's own episode, or the end failed)
 *  the play is recorded. Never rejects: a callback that throws is
 *  logged. */
export async function recordSettled(
	ended: Promise<number | null> | undefined,
	deps: SettledFinishDeps
): Promise<void> {
	const reached = ended ? await ended.catch(() => null) : null;
	try {
		if (reached === null) deps.record();
		else deps.finishAgain();
	} catch (thrown) {
		console.error('settled finish: the record could not be made', thrown);
	}
}

/** What a late settle's record is, by what finishing the session's
 *  file came to (`end`): it waits while the end is still asked, the
 *  file is finished again once it recorded an episode, and otherwise the
 *  play is recorded. Scaffolding: always the play. */
export function settledRecordOf(end: FileEnd | undefined): 'wait' | 'finish' | 'play' {
	void end;
	return 'play';
}

/** Test seam: forget every file end noted. */
export function __resetFileEndsForTests(): void {
	ends.clear();
}
