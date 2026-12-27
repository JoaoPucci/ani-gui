// A notice's words about one show's save, shown with the title cut short
// so the sentence stays short, and spoken with the whole title. Shared by
// every notice that names the show a save is for: a tracker save whose
// connection dropped (`drop-copy.ts`), and a watch the history did not
// take (`$lib/history/watch-copy`).

import { shortTitle, type ShowName } from './show-name';

/** A notice's two sentences: while the save is tried again, and once it
 *  could not be made; and what a screen reader hears in their place. */
export interface SaveWords {
	retrying: string;
	failed: string;
	spoken?: { retrying: string; failed: string };
}

/** The words `sentences` builds for `show`: on screen with the title cut
 *  short (`shortTitle`) — where a sentence ends on the title and then on
 *  its own "…", the cut title's "…" stands for both — and with the whole
 *  title for a screen reader. */
export function shortWords(
	show: ShowName,
	sentences: (show: ShowName) => { retrying: string; failed: string }
): SaveWords {
	const cut = { ...show, title: shortTitle(show.title) };
	const once = (text: string) =>
		cut.title === show.title ? text : text.replace(`${cut.title}…`, cut.title);
	const shown = sentences(cut);
	return {
		retrying: once(shown.retrying),
		failed: once(shown.failed),
		spoken: sentences(show)
	};
}
