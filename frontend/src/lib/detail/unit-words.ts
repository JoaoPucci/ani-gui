/**
 * The show page's words for the video its Play opens or failed to
 * open: the episode, or, where that episode starts a video that holds
 * the episodes after it too ($lib/availability/episode-joins), all of
 * them ("Episodes 1–2"), as its tiles, Home's card and the player name
 * it ($lib/play/playing-unit). `last` is the last episode of that
 * video as the page reads it, null when it holds its episode alone.
 */

import { m } from '$lib/paraglide/messages';
import { playingUnit, unitRange } from '$lib/play/playing-unit';
import type { PlayLabelState } from './play-label';

/** The Play button's words for `state`. */
export function playLabelText(state: PlayLabelState): string {
	switch (state.kind) {
		case 'watch':
			return m.detail_play_button_watch();
		case 'watch_again':
			return m.detail_play_button_watch_again();
		case 'episode_one':
			return m.detail_play_button_episode_one();
		case 'resume':
			return state.range
				? m.detail_play_button_resume_range({ range: state.range })
				: m.detail_play_button_resume({ episode: String(state.episode) });
		case 'replay':
			return state.range
				? m.detail_play_button_replay_range({ range: state.range })
				: m.detail_play_button_replay({ episode: String(state.episode) });
		case 'continue':
			return m.detail_play_button_continue();
		case 'play':
		case 'unchecked':
			return m.detail_play_button_play();
	}
}

/** The headline of a Play that failed at `episode`: a single-video
 *  work names none. */
export function playFailureHeadline(single: boolean, episode: number, last: number | null): string {
	if (single) return m.detail_error_play_headline_single();
	const range = unitRange(playingUnit(episode, last));
	return range
		? m.detail_error_play_headline_range({ range })
		: m.detail_error_play_headline({ episode: String(episode) });
}
