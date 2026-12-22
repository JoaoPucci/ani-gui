/**
 * The player's source label, in a debug build: which site the video on
 * screen plays from, the server its listing named, the host of the
 * player page when it is another site's, and the audio. It exists for
 * the maintainer's own tests, so it is English and goes through no
 * translation. The hardcoded-strings rule has no allowance for debug
 * text: it passes these literals because they are lowercase fragments,
 * and a literal it would flag needs an `i18n-ignore` marker.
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
	const origin = answer.origin;
	const where = origin
		? [[origin.site, origin.server].filter(Boolean).join(' '), origin.host && `via ${origin.host}`]
		: ['not recorded'];
	const audio = answer.audio === 'sub' && subbed ? 'sub (no dub)' : answer.audio;
	return `source: ${[...where, audio].filter(Boolean).join(' · ')}`;
}

const optionalText = (v: unknown) => v === undefined || typeof v === 'string';

/** Whether `answer` reads as the route's answer. */
export function isPlaySource(answer: unknown): answer is PlaySource {
	if (typeof answer !== 'object' || answer === null) return false;
	const { origin, audio } = answer as Record<string, unknown>;
	if (audio !== 'sub' && audio !== 'dub' && audio !== null) return false;
	if (origin === null) return true;
	if (typeof origin !== 'object') return false;
	const { site, server, host } = origin as Record<string, unknown>;
	return typeof site === 'string' && optionalText(server) && optionalText(host);
}

/** What the label says of the sessions it is shown: see the module
 *  docs. It holds the answer for the session it follows and no other,
 *  so a late answer for one the page has left is dropped. */
export class SourceLabel {
	#read: (session: string) => Promise<PlaySource>;
	#following = '';
	#answer = $state<{ session: string; source: PlaySource } | null>(null);

	constructor(read: (session: string) => Promise<PlaySource>) {
		this.#read = read;
	}

	/** Follow `session`, the one on screen; `''` for none. */
	follow(session: string): void {
		if (session === this.#following) return;
		this.#following = session;
		this.#answer = null;
		if (!session) return;
		this.#read(session).then(
			(source) => {
				if (this.#following !== session || !isPlaySource(source)) return;
				this.#answer = { session, source };
			},
			// A release has no route, and a session the backend no longer
			// holds answers 404: the label says nothing.
			() => {}
		);
	}

	/** The label for `session`, or nothing: nothing while another play is
	 *  on its way (`busy`), and nothing until `session`'s own answer is in. */
	textFor(session: string, now: { busy: boolean; subbed: boolean }): string | null {
		const answer = this.#answer;
		if (now.busy || !answer || answer.session !== session) return null;
		return sourceLabel(answer.source, now.subbed);
	}
}
