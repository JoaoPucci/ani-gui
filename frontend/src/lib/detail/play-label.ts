/**
 * Pure logic for the detail-page primary-action CTA label. The
 * Svelte derived value in routes/anime/[id]/+page.svelte maps the
 * returned state to one of the `m.detail_play_button_*()` i18n
 * messages, or, for none, to the plain busy Play.
 */

import { parseHistoryEpisode } from '$lib/play/episode-number';
import { playingUnit, unitRange } from '$lib/play/playing-unit';

/**
 * Single-video detection. True for shows whose detail page should
 * never read "Play episode 1":
 *
 *   - Kitsu subtype `"movie"` always — a movie is one video by
 *     definition, regardless of episode_count or airing status.
 *   - Other subtypes (`OVA`, `special`, `ONA`, etc.) only when
 *     `episodeCount === 1` AND `status === "finished"`.
 *
 * Only `finished` guarantees `episodeCount` is final. The other
 * non-current values (`upcoming` / `tba` / `unreleased`) describe
 * pre-airing states where Kitsu's count is an announcement, not a
 * confirmed total — a future multi-episode OVA could be listed
 * with just one announced episode today and mis-label as a single-
 * video work. `current` has the same problem with an aired-so-far
 * count. Movies bypass all of this via the first branch (`movie`
 * is one video by definition, even before release).
 *
 * Failure mode of this strict rule: a not-yet-finished single-
 * episode OVA reads as "Play episode 1" until Kitsu marks it
 * finished. That's the right tradeoff — TV-style copy works on
 * any show; "Watch" mislabels a TV show.
 *
 * Inputs are typed as `string | null | undefined` because Kitsu
 * fields commonly arrive as `Option<String>` from the backend and
 * flow into the frontend's `detail` view-model unchanged.
 *
 * The backend's `single_video` (backend/src/watch_order/up_next.rs)
 * decides the same; both are held to one table,
 * tests/fixtures/single-video/vectors.json.
 */
export function isSingleVideo(
	subtype: string | null | undefined,
	episodeCount: number | null | undefined,
	status: string | null | undefined
): boolean {
	if (subtype === 'movie') return true;
	if (episodeCount === 1 && status === 'finished') return true;
	return false;
}

/** {@link isSingleVideo} of a show as Kitsu describes it; `false` for
 *  no show. */
export function singleOf(
	show:
		| {
				subtype?: string | null;
				episode_count?: number | null;
				status?: string | null;
		  }
		| null
		| undefined
): boolean {
	return isSingleVideo(show?.subtype, show?.episode_count, show?.status);
}

/**
 * State returned by {@link computePlayLabel}. The kinds map to:
 *
 *   - `watch` — single-video show, never started → "Watch"
 *   - `watch_again` — single-video show, history exists → "Watch again"
 *   - `episode_one` — multi-ep show, never started → "Play episode 1"
 *   - `resume` — multi-ep show, continuing past last watched → "Continue · Episode N"
 *   - `replay` — multi-ep show, last episode reached → "Replay · Episode N"
 *   - `continue` — single-video show left part-way → "Continue"
 *   - `play` — a show, film or series, whose history row is not read
 *     yet, or a multi-ep show with history where Play goes is not yet
 *     answered for what the page holds now → "Play"
 *   - `unchecked` — multi-ep show with history, the backend could not
 *     be asked where Play goes → "Play", the page saying it could not
 *     check
 */
export type PlayLabelState =
	| { kind: 'watch' }
	| { kind: 'watch_again' }
	| { kind: 'episode_one' }
	| { kind: 'resume'; episode: number; range?: string | null }
	| { kind: 'replay'; episode: number; range?: string | null }
	| { kind: 'continue' }
	| { kind: 'play' }
	| { kind: 'unchecked' };

/**
 * Resolve the CTA state from what the detail page has in scope when
 * the user is about to click play.
 *
 *   - `isSingleVideo` is the boolean from {@link isSingleVideo}.
 *   - `resumeEntry` is the history row for this show, or
 *     null when the user has never played it.
 *   - `defaultEpisode` is the episode the play button would
 *     dispatch to, as the backend answers it for the page
 *     (`POST /api/availability/steps`) — `null` while that is out,
 *     when a multi-episode show with history has no label yet.
 *
 *   - `leftPartWay` says the last watched episode was left part-way,
 *     its position kept: going back to it continues it, so it is
 *     never a replay.
 *
 * Single-video shows ignore `defaultEpisode` entirely: with or
 * without a resume entry, there's only one video, so the CTA
 * reads "Watch", "Watch again" or, left part-way, "Continue" —
 * never with an episode number — once the history row is read.
 */
export function computePlayLabel(args: {
	isSingleVideo: boolean;
	resumeEntry: { ep_no: string } | null | undefined;
	defaultEpisode: number | null;
	leftPartWay?: boolean;
	/** Whether the backend could not be asked where Play goes. */
	unanswered?: boolean;
	/** Whether the show's history row is still being read: no row yet
	 *  is not yet no history. A read that failed is passed as read, so
	 *  with no row it reads as none found. */
	historyUnread?: boolean;
	/** The last episode of the video `episode` starts, when it holds the
	 *  episodes after it too ($lib/availability/episode-joins); null
	 *  when it holds `episode` alone. */
	unitLast?: (episode: number) => number | null;
}): PlayLabelState | null {
	const { isSingleVideo, resumeEntry, defaultEpisode, leftPartWay = false } = args;
	// No row yet is not yet no history: the label waits for the read,
	// a film's as a series', so it never names one label and then
	// another.
	if (!resumeEntry && args.historyUnread) return null;
	if (isSingleVideo) {
		if (!resumeEntry) return { kind: 'watch' };
		return leftPartWay ? { kind: 'continue' } : { kind: 'watch_again' };
	}
	if (!resumeEntry) return { kind: 'episode_one' };
	// Where Play goes is the backend's answer; until it is in, the label
	// that names it is not known, and once it could not be asked, the
	// page says it could not check.
	if (defaultEpisode === null) return args.unanswered ? { kind: 'unchecked' } : null;
	const last = parseHistoryEpisode(resumeEntry.ep_no);
	const kind = !leftPartWay && last !== null && defaultEpisode === last ? 'replay' : 'resume';
	// The video Play opens, named as one where it holds several.
	const range = unitRange(playingUnit(defaultEpisode, args.unitLast?.(defaultEpisode) ?? null));
	return range ? { kind, episode: defaultEpisode, range } : { kind, episode: defaultEpisode };
}

/**
 * The label Play most likely names once where it goes is in, for a
 * show the history has watched: the whole episode after the last one
 * watched; that one where it was left part-way; that one again where
 * the history has reached the show's known count. Only to lay out Play
 * by while where it goes is asked, its words not drawn, so the row
 * wraps where the button will: the button itself names nothing before
 * the answer ({@link PLAIN_PLAY}). Null where nothing is to be named (a
 * film, a show never started, a history row naming no episode).
 */
export function expectedPlayLabel(args: {
	isSingleVideo: boolean;
	resumeEntry: { ep_no: string } | null | undefined;
	leftPartWay?: boolean;
	/** How many episodes the show is known to have, when known. */
	episodeCount?: number | null;
}): PlayLabelState | null {
	if (args.isSingleVideo || !args.resumeEntry) return null;
	const last = parseHistoryEpisode(args.resumeEntry.ep_no);
	if (last === null) return null;
	if (args.leftPartWay) return { kind: 'resume', episode: last };
	const count = args.episodeCount ?? null;
	if (count !== null && last >= count) return { kind: 'replay', episode: last };
	return { kind: 'resume', episode: Math.floor(last) + 1 };
}

/**
 * What the button reads when {@link computePlayLabel} has no label: a
 * plain "Play", naming no episode, busy. It never shows a label worked
 * out from an answer to another question while the page's own is out:
 * a show with history may go anywhere, and the episode is the
 * backend's to say for what the page holds now.
 */
export const PLAIN_PLAY: PlayLabelState = { kind: 'play' };

/**
 * The episode a label names: its number, or the first for the labels
 * that name none (a film, a show never started), which is the one
 * their play asks for; none while where Play goes is not known.
 */
export function labelEpisode(state: PlayLabelState): number | null {
	if (state.kind === 'play' || state.kind === 'unchecked') return null;
	return state.kind === 'resume' || state.kind === 'replay' ? state.episode : 1;
}
