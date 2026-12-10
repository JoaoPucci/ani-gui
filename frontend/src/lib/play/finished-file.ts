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

import type { PlayArgs, PlayFinished } from '$lib/api';

export interface FinishedFile {
	/** The play's request, as its start recorded it. */
	args: PlayArgs;
	/** The show the watch is recorded for. */
	showId: string;
	/** The last episode the file holds, as its play said; `null` when it
	 *  holds only the episode played. */
	covers: number | null;
	/** Whether the play writes to the trackers, as its start did. */
	mirror: boolean;
	/** The show's episode count, and whether it finished airing: what
	 *  completion is judged against. */
	seriesTotal: number | null;
	seriesFinished: boolean;
}

export interface FinishedFileDeps {
	finished: (args: PlayArgs) => Promise<PlayFinished>;
	syncTrackers: (
		kitsuId: string,
		episode: number,
		seriesTotal: number | null,
		seriesFinished: boolean
	) => Promise<void>;
}

/** Tell the backend `file` was watched to its end, when it holds more
 *  than its episode, and write the episode it recorded to the trackers.
 *  The episode recorded, or `null`; never rejects. */
export async function finishFile(
	file: FinishedFile,
	deps: FinishedFileDeps
): Promise<number | null> {
	if (file.covers === null) return null;
	const marked = await deps.finished(file.args).then(
		(answer) => answer.marked,
		() => null
	);
	if (marked !== null && file.mirror) {
		await deps
			.syncTrackers(file.showId, marked, file.seriesTotal, file.seriesFinished)
			.catch(() => {});
	}
	return marked;
}
