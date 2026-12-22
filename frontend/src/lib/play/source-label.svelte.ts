/**
 * The player's source label, in a debug build: which site the video on
 * screen plays from, the server its listing named, the host of the
 * player page when it is another site's, and the audio. It exists for
 * the maintainer's own tests, so it is English and goes through no
 * translation: a debug string, which the hardcoded-strings rule allows.
 *
 * What it names is the backend's (`GET /api/play/source`,
 * backend/src/api/play_source.rs), asked for the session on screen.
 * Only a build with the backend's `flag-overrides` feature has the
 * route, the one that decides whether the Debug page's flag overrides
 * exist: a release answers 404, and the label is not drawn at all.
 */

import type { PlaySource } from '$lib/api';

/** The label's text for `answer`. `subbed`: the episode plays with
 *  subtitles in place of the show's dub, for want of one. */
export function sourceLabel(answer: PlaySource, subbed: boolean): string {
	void answer;
	void subbed;
	return '';
}

/** Whether `answer` reads as the route's answer. */
export function isPlaySource(answer: unknown): answer is PlaySource {
	void answer;
	return false;
}

/** What the label says of the sessions it is shown: see the module
 *  docs. */
export class SourceLabel {
	#read: (session: string) => Promise<PlaySource>;

	constructor(read: (session: string) => Promise<PlaySource>) {
		this.#read = read;
	}

	/** Follow `session`, the one on screen. */
	follow(session: string): void {
		void session;
		void this.#read;
	}

	/** The label for `session`, or nothing. */
	textFor(session: string, now: { busy: boolean; subbed: boolean }): string | null {
		void session;
		void now;
		return null;
	}
}
