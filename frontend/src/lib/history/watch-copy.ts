// The words of the notice a watch the history did not take puts up:
// while it is tried again, and once it could not be saved. Each names
// the show and the episode, so a notice that changes a minute after the
// episode played — the viewer on another episode or another page by
// then — still says which watch it is about. A film, or a show of one
// episode, is named by its title alone, as the tracker save's notice
// names it (`$lib/account/drop-copy`).

import type { ShowName } from '$lib/account/show-name';
import { shortWords, type SaveWords } from '$lib/account/short-words';
import { m } from '$lib/paraglide/messages';

/** A watch as its notice names it: the show's history `key` (its Kitsu
 *  id, so the show's watches replace one another), the show, and the
 *  episode recorded. */
export interface WatchNamed {
	key: string;
	show: ShowName;
	episode: number;
}

/** What the notice says while the watch of `episode` of `show` is tried
 *  again. */
export function watchRetryingText(show: ShowName, episode: number): string {
	return show.single
		? m.play_watch_retrying_single({ title: show.title })
		: m.play_watch_retrying({ title: show.title, episode });
}

/** What the notice says once that watch could not be saved. */
export function watchUnsavedText(show: ShowName, episode: number): string {
	return show.single
		? m.play_watch_failed_single({ title: show.title })
		: m.play_watch_failed({ title: show.title, episode });
}

/** The notice's words for the watch of `episode` of `show`, the title
 *  cut short on screen (`shortWords`). */
export function watchWords(show: ShowName, episode: number): SaveWords {
	return shortWords(show, (named) => ({
		retrying: watchRetryingText(named, episode),
		failed: watchUnsavedText(named, episode)
	}));
}
