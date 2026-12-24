// The words of the notice a progress save whose connection dropped puts
// up: while it is tried again, and once it could not be saved. Each
// names the tracker, the show and the episode, so a notice that changes
// a minute after the episode played — the viewer on another episode or
// another page by then — still says which save it is about. A film,
// or a show of one episode, is named by its title alone, as the app's
// other single-video copy does.

import type { Provider } from './types';
import { providerName } from './busy-notice';
import { shortTitle, type ShowName } from './show-name';
import type { DropWords } from './busy-save';
import { m } from '$lib/paraglide/messages';

export type { ShowName } from './show-name';

/** What the notice says while the save of `episode` of `show` to
 *  `provider` is tried again. */
export function retryingText(provider: Provider, show: ShowName, episode: number): string {
	const at = { provider: providerName(provider), title: show.title };
	return show.single
		? m.account_unreached_retrying_single(at)
		: m.account_unreached_retrying({ ...at, episode });
}

/** What the notice says once that save could not be made. */
export function unsavedText(provider: Provider, show: ShowName, episode: number): string {
	const at = { provider: providerName(provider), title: show.title };
	return show.single
		? m.account_unreached_failed_single(at)
		: m.account_unreached_failed({ ...at, episode });
}

/** The notice's words for the save of `episode` of `show` to
 *  `provider`: on screen with the title cut short (`shortTitle`), so
 *  the sentence stays short — where a sentence ends on the title and
 *  then on its own "…", the cut title's "…" stands for both — and with
 *  the whole title for a screen reader. */
export function dropWords(provider: Provider, show: ShowName, episode: number): DropWords {
	const cut = { ...show, title: shortTitle(show.title) };
	const once = (text: string) =>
		cut.title === show.title ? text : text.replace(`${cut.title}…`, cut.title);
	return {
		retrying: once(retryingText(provider, cut, episode)),
		failed: once(unsavedText(provider, cut, episode)),
		spoken: {
			retrying: retryingText(provider, show, episode),
			failed: unsavedText(provider, show, episode)
		}
	};
}
