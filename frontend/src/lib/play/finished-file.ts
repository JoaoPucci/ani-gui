/**
 * A file watched to its end that holds several episodes: the play said
 * how far it goes (`covers`, from the session's `covers_to`), which the
 * video sources' mode alone says. The backend decides what finishing it
 * comes to (`POST /api/play/finished`): it records the watch at the
 * last episode the file holds and answers that episode, which is then
 * written to the trackers as the show's progress, as a play's start
 * writes the episode it starts.
 *
 * A file of one episode asks nothing: its start already recorded it.
 */

import type { KitsuAnimeRef, PlayArgs, PlayFinished, VersionKind } from '$lib/api';
import { playArgsFor } from './owned-play';
import type { sessionShow } from './session-show';
import { showNameOf, type ShowName } from '$lib/account/show-name';
import type { WatchNamed } from '$lib/history/watch-copy';

export interface FinishedFile {
	/** The play's request, as its start recorded it. */
	args: PlayArgs;
	/** The show the watch is recorded for. */
	showId: string;
	/** The episode played: the file's first. */
	episode: number;
	/** The last episode the file holds, as its play said; `null` when it
	 *  holds only the episode played. */
	covers: number | null;
	/** Whether the play writes to the trackers, as its start did: never
	 *  for an episode its session could not verify. */
	mirror: boolean;
	/** The show's episode count, and whether it finished airing: what
	 *  completion is judged against. */
	seriesTotal: number | null;
	seriesFinished: boolean;
	/** The show as the notice of a tracker write whose connection
	 *  dropped names it. */
	show: ShowName;
}

export interface FinishedFileDeps {
	/** Finishes the file, its watch at the file's last episode `named`
	 *  for the notice of one the history did not take
	 *  ($lib/history/watch-save). */
	finished: (args: PlayArgs & { covers?: number }, named: WatchNamed) => Promise<PlayFinished>;
	syncTrackers: (
		kitsuId: string,
		episode: number,
		seriesTotal: number | null,
		seriesFinished: boolean,
		show: ShowName
	) => Promise<void>;
	/** Forgets where `episode` of `showId` was left. Omitted, nothing is
	 *  forgotten. */
	forget?: (showId: string, episode: number) => void;
}

/** Forget where each episode of `showId` after `episode`, up to
 *  `covers`, was left: a file holding them was watched through, so they
 *  are left part-way no more, and a place kept in one would open the
 *  file again. */
export function forgetHeld(
	showId: string,
	episode: number,
	covers: number,
	forget: (showId: string, episode: number) => void
): void {
	for (let ep = episode + 1; ep <= covers; ep++) forget(showId, ep);
}

/** Tell the backend `file` was watched to its end, when it holds more
 *  than its episode, and write the episode it recorded to the trackers.
 *  The episode recorded, or `null`; never rejects. */
export async function finishFile(
	file: FinishedFile,
	deps: FinishedFileDeps
): Promise<number | null> {
	const covers = file.covers;
	if (covers === null) return null;
	// The player holds no promise of this: a callback that throws before
	// handing back its promise is logged, and finishing goes on as it
	// would have had the step failed.
	const forget = deps.forget;
	if (forget) logged(() => forgetHeld(file.showId, file.episode, covers, forget));
	// How far the file goes, as its session said: the backend records
	// the watch by the file the play served, not by another source's.
	const named = { key: file.showId, show: file.show, episode: covers };
	const marked = await asked(() => deps.finished({ ...file.args, covers }, named)).then(
		(answer) => answer.marked,
		() => null
	);
	if (marked !== null && file.mirror) {
		await asked(() =>
			deps.syncTrackers(file.showId, marked, file.seriesTotal, file.seriesFinished, file.show)
		).catch(() => {});
	}
	return marked;
}

/** Runs `step`, logging what it throws. */
function logged(step: () => void): void {
	try {
		step();
	} catch (thrown) {
		console.error('finished file: a step could not be taken', thrown);
	}
}

/** `ask`'s promise, or a rejected one, logged, when it throws before
 *  handing one back. */
function asked<T>(ask: () => Promise<T>): Promise<T> {
	try {
		return ask();
	} catch (thrown) {
		console.error('finished file: a request could not be sent', thrown);
		return Promise.reject(thrown);
	}
}

/** The file the player has playing, as it knows it. */
export interface PlayingFile {
	/** The show's detail, once read. */
	show: KitsuAnimeRef | null;
	/** The show's page id. */
	showId: string;
	/** The episode played, and the last its file holds (`null` for one). */
	episode: number;
	covers: number | null;
	/** The audio, version and captions the play was asked in. */
	mode: 'sub' | 'dub';
	version?: VersionKind;
	caption?: string;
	/** What the session's plays name as their show. */
	as: ReturnType<typeof sessionShow>;
	/** Whether the session came from a guessed card. */
	fromGuess: boolean;
	/** Whether that card's guess settled for the session's play: the play
	 *  landed on the card's own listing, or the quiet settle landed since
	 *  ($lib/play/guess-hold). Its plays write the trackers then, and so
	 *  does finishing its file. */
	guessSettled: boolean;
	/** Whether the session's episode is one it could not verify (its
	 *  `episode_unverified`): a row past Kitsu's count that may be an
	 *  extra the provider appended. Finishing its file writes no tracker,
	 *  as its play wrote none. */
	unverified: boolean;
}

/** What finishing `file` tells the backend and the trackers, built as
 *  a switch builds its play's request; `null` for a file of one
 *  episode, or before the show's detail is read. The trackers are told
 *  when the session's plays write them, and its episode is one it could
 *  verify. */
export function finishedFileOf(file: PlayingFile): FinishedFile | null {
	const title = file.show?.canonical_title;
	if (file.covers === null || file.covers <= file.episode || !file.show || !title) return null;
	return {
		args: playArgsFor({
			title,
			episode: file.episode,
			mode: file.mode,
			show: file.show,
			version: file.version,
			caption: file.caption,
			kitsuId: file.as.kitsuId,
			guessRow: file.as.guessRow,
			cardRow: file.as.cardRow,
			guessId: file.as.guessId,
			shownId: file.as.shownId
		}),
		showId: file.showId,
		episode: file.episode,
		covers: file.covers,
		mirror: file.as.mirrors && !file.unverified && (!file.fromGuess || file.guessSettled),
		seriesTotal: file.show.episode_count ?? null,
		seriesFinished: file.show.status === 'finished',
		show: showNameOf(file.show, title)
	};
}
