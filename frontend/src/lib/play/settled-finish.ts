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
 * What finishing a session's file came to is kept by the session. While
 * its answer is on its way the settle's record waits, as it waits for
 * the show's detail: a session left meanwhile records nothing then and
 * stays due its record, and a player opened on the session again knows
 * how the end answered.
 */

import type { FinishedFile } from './finished-file';
import { playedRecord } from './owned-play';

/** What finishing a session's file came to: still asked, or answered
 *  with the episode it recorded (`null` for none, or a failure). */
export type FileEnd = { state: 'asking' } | { state: 'answered'; marked: number | null };

/** Sessions kept, the oldest let go past this many. */
const KEPT = 64;
const ends = new Map<string, { end: FileEnd }>();

/** The players listening for a file end to answer. */
const listeners = new Set<() => void>();

/** Note that `sessionId`'s file was watched to its end, finishing it
 *  recording what `recorded` answers: the file's last episode, or
 *  `null` for none. Every listener is told once it answers
 *  ({@link whenFileEndAnswered}). */
export function noteFileEnd(sessionId: string, recorded: Promise<number | null>): void {
	const kept: { end: FileEnd } = { end: { state: 'asking' } };
	ends.delete(sessionId);
	ends.set(sessionId, kept);
	while (ends.size > KEPT) {
		const oldest = ends.keys().next().value;
		if (oldest === undefined) break;
		ends.delete(oldest);
	}
	void recorded
		.catch(() => null)
		.then((marked) => {
			// Only this end's entry: a later end of the session has its own.
			kept.end = { state: 'answered', marked };
			for (const listener of [...listeners]) {
				try {
					listener();
				} catch (thrown) {
					console.error('settled finish: the end could not be told', thrown);
				}
			}
		});
}

/** Listen for every session's file end to answer, so a record waiting
 *  on one is tried again, in whichever player holds it: the one that
 *  saw the file end, or one opened on the session again since. What is
 *  answered stops listening. */
export function whenFileEndAnswered(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** What finishing `sessionId`'s file came to; undefined for a session
 *  whose file was not watched to its end. */
export function fileEndOf(sessionId: string): FileEnd | undefined {
	return ends.get(sessionId)?.end;
}

/** What a late settle's record is, by what finishing the session's
 *  file came to (`end`): it waits while the end is still asked, the
 *  file is finished again once it recorded an episode, and otherwise
 *  (nothing recorded past the play's own episode) the play is
 *  recorded. */
export function settledRecordOf(end: FileEnd | undefined): 'wait' | 'finish' | 'play' {
	if (end === undefined) return 'play';
	if (end.state === 'asking') return 'wait';
	return end.marked === null ? 'play' : 'finish';
}

/** The file finished again by a late settle (`file`, built for the
 *  settled session), recorded as the show, as the settle's record of
 *  the play would be: with the Kitsu id of `recordAs`, the show the
 *  session's watches are recorded as, for a guess that now stands for
 *  the card's row. `null` stays `null`. */
export function settledFile(
	file: FinishedFile | null,
	recordAs: string,
	guess: boolean
): FinishedFile | null {
	if (!file) return null;
	// The guess settled: the play stands for the card's row.
	const { args } = playedRecord(file.args, recordAs, guess, { own_listing: true });
	return { ...file, args };
}

/** Test seam: forget every file end noted. */
export function __resetFileEndsForTests(): void {
	ends.clear();
	listeners.clear();
}
