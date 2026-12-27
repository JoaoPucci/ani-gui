// The words of the notice a watch the history did not take puts up.
// Signatures only: the words come with their tests.

import type { ShowName } from '$lib/account/show-name';
import type { SaveWords } from '$lib/account/short-words';

/** A watch as its notice names it: the show's history `key` (its Kitsu
 *  id, so the show's watches replace one another), the show, and the
 *  episode recorded. */
export interface WatchNamed {
	key: string;
	show: ShowName;
	episode: number;
}

/** What the notice says while the watch is tried again. */
export function watchRetryingText(show: ShowName, episode: number): string {
	void show;
	void episode;
	return '';
}

/** What the notice says once the watch could not be saved. */
export function watchUnsavedText(show: ShowName, episode: number): string {
	void show;
	void episode;
	return '';
}

/** The notice's words for the watch of `episode` of `show`. */
export function watchWords(show: ShowName, episode: number): SaveWords {
	return { retrying: watchRetryingText(show, episode), failed: watchUnsavedText(show, episode) };
}
