/**
 * The change-show picker's warning of a pick that lists fewer episodes
 * than the viewer is at (LinkShowDialog.svelte): whether it shows, and
 * its words. The backend names the warning with each candidate
 * (`commands/link_rules.rs`); a video that holds several episodes, the
 * one playing on the player or the one the card's episode starts on
 * Home and the show page, is measured here against its last.
 */
import { m } from '$lib/paraglide/messages';

/** Whether the picker warns that the pick lists fewer episodes than
 *  the viewer is at: as the backend measured it against the episode the
 *  picker names (`warned`), or, in a video that holds several
 *  episodes, against the last of them (`last`): on the player wherever
 *  playback is in it. `count` is the pick's, null when not known. */
export function warnsOfCount(o: {
	warned: boolean;
	last: number | null;
	count: number | null;
}): boolean {
	if (o.last === null) return o.warned;
	return o.count !== null && o.count < o.last;
}

/** The warning that the pick lists fewer episodes (`count`) than the
 *  one the card is at: on the player the one playing, elsewhere the
 *  one the picker names, or the video's episodes when it holds more
 *  than one (`range`), and no episode when it names none. */
export function episodeWarning(o: {
	playing: boolean;
	episode: string;
	count: string;
	range?: string | null;
}): string {
	if (!o.playing) {
		if (o.range) return m.detail_link_warning_episodes({ range: o.range, count: o.count });
		// No episode to name: words that need none.
		return o.episode === ''
			? m.detail_link_warning_episode_no_episode({ count: o.count })
			: m.detail_link_warning_episode({ episode: o.episode, count: o.count });
	}
	return o.range
		? m.play_link_warning_episodes({ range: o.range, count: o.count })
		: m.play_link_warning_episode({ episode: o.episode, count: o.count });
}
