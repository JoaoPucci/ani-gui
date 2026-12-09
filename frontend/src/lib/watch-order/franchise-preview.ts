/**
 * What the franchise page's placeholder can say before the page's own
 * answer lands, so it sets the words the page will and the page lands
 * where it waited.
 *
 * The page's masthead runs the franchise's name, a button, and a line
 * about the watch order, and the rows start under the last of them.
 * How many lines the name and that line take is the window's, the
 * language's and the machine's font's to decide, so a placeholder can
 * hold their room only by setting the same words. A show page that has
 * drawn its franchise link has them already: its answer names the
 * franchise (`WatchOrderStack.name`) and the order setting it was read
 * in (`$lib/watch-order/session-memo`).
 *
 * A franchise read in part is left out: its page has a button only
 * where a title is being watched, which the show page's answer does
 * not say, so the button row's room is not known.
 *
 * Null where nothing names the franchise (the page opened before the
 * page of the show it is opened for answered in this run, or since the
 * order setting was saved): the placeholder then draws only what no
 * word moves (`FranchiseSkeleton.svelte`).
 */
import type { WatchOrder } from '$lib/api';
import type { ShowAnswer } from './session-memo';

/** The words the placeholder sets: the page's own. */
export interface FranchisePreview {
	/** The franchise's name, the page's title. */
	name: string;
	/** The order the page's note is about. */
	order: WatchOrder;
}

/** The preview a show page's remembered answer gives, or null. */
export function franchisePreview(shown: ShowAnswer | null): FranchisePreview | null {
	const view = shown?.view ?? null;
	if (view === null) return null;
	const link = view.strip ?? view.link;
	if (!link || !link.complete || link.stack.name === '') return null;
	return { name: link.stack.name, order: view.order };
}
