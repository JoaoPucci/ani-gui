/**
 * The player's side of a file that holds several episodes reaching its
 * end, and of a guessed card's settle that lands after the session's
 * play answered. The parts are tested where they live: what finishing
 * a file tells the backend and the trackers ($lib/play/finished-file),
 * what a late settle records ($lib/play/settled-record), and what the
 * session keeps of its file's end ($lib/play/settled-finish). This is
 * the order the player runs them in, with what they act through handed
 * in, so the page only says what it has playing.
 */

import {
	finishFile,
	finishedFileOf,
	forgetHeld,
	type FinishedFileDeps,
	type PlayingFile
} from './finished-file';
import { settledFile, settledRecordOf, type FileEnd } from './settled-finish';
import { settledPlay, type SettledInputs, type SettledPlay } from './settled-record';

/** What finishing a file acts through. */
export interface FileEndDeps {
	/** Tells the backend the file was watched to its end. */
	finished: FinishedFileDeps['finished'];
	/** Writes the episode it recorded to the trackers. */
	syncTrackers: FinishedFileDeps['syncTrackers'];
	/** Forgets where `episode` of `showId` was left. */
	forget: (showId: string, episode: number) => void;
	/** Keeps, for the session, what finishing its file comes to
	 *  (`noteFileEnd`), for a settle that lands after. */
	note: (sessionId: string, recorded: Promise<number | null>) => void;
}

/** The file playing as the player reads it when it ends: all of it but
 *  its episodes, which are fixed when the video's listeners are armed. */
export type FileAtEnd = Omit<PlayingFile, 'episode' | 'covers'>;

/** What the player knows at the end: its session, and the file. */
export interface AtEnd {
	sessionId: string;
	file: FileAtEnd;
}

/** What the video's end does for the file of `episode` when its play
 *  said it holds the episodes after it up to `covers`, reading `now`
 *  as it ends: nothing for a file of one episode. With the show's detail
 *  read, the backend records the last episode it holds, the trackers
 *  are told it as a start's episode is, and the session keeps what that
 *  came to. Before the detail is read there is nothing to tell the
 *  backend, and the places in the later episodes it holds are forgotten
 *  still. */
export function fileFinished(
	episode: number,
	covers: number | null,
	now: () => AtEnd,
	deps: FileEndDeps
): (() => void) | undefined {
	if (covers === null || covers <= episode) return undefined;
	return () => {
		const { sessionId, file } = now();
		const finished = finishedFileOf({ ...file, episode, covers });
		if (finished) {
			deps.note(
				sessionId,
				finishFile(finished, {
					finished: deps.finished,
					syncTrackers: deps.syncTrackers,
					forget: deps.forget
				})
			);
		} else forgetHeld(file.showId, episode, covers, deps.forget);
	};
}

/** What a late settle's record acts through. */
export interface SettledDeps {
	/** Records the play, as the settled session's (`recordPlayed`). */
	record: (play: SettledPlay) => void;
	/** Tells the backend the file was watched to its end. */
	finished: FinishedFileDeps['finished'];
	/** Writes the episode it recorded to the trackers. */
	syncTrackers: FinishedFileDeps['syncTrackers'];
}

/** What the player knows as a late settle's record is made. */
export interface SettledNow {
	/** The episode playing, as the settle's record of it reads it. */
	play: Omit<SettledInputs, 'unverified'>;
	/** What finishing the session's file came to (`fileEndOf`). */
	end: FileEnd | undefined;
	/** The file playing, as finishing it again reads it. */
	file: PlayingFile;
}

/** The record a guessed card's settle asks for once it lands after the
 *  play answered, for an episode `unverified` or not: whether it was
 *  made. None before the show's detail is read, nor while the session's
 *  file end is still asked: both are tried again. In a session whose
 *  file was watched to its end, and that recorded its last episode, the
 *  file is finished again as the settled session's, so the trackers get
 *  its last episode; otherwise the play is recorded. */
export function recordSettled(unverified: boolean, now: SettledNow, deps: SettledDeps): boolean {
	const play = settledPlay({ ...now.play, unverified });
	if (!play) return false;
	const late = settledRecordOf(now.end);
	// The end's answer is on its way: tried again once it is told.
	if (late === 'wait') return false;
	if (late === 'play') {
		deps.record(play);
		return true;
	}
	// Recorded as the show, with its Kitsu id on the card's row, as the
	// play's record would have been.
	const file = settledFile(
		finishedFileOf({
			...now.file,
			guessSettled: true,
			unverified: unverified || now.file.unverified
		}),
		now.play.as.recordAs,
		now.play.guess
	);
	// The places in the episodes it holds were forgotten as it ended:
	// one rewound into since is the viewer's.
	if (file) void finishFile(file, { finished: deps.finished, syncTrackers: deps.syncTrackers });
	return true;
}
