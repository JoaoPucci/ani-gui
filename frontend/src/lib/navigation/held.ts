/**
 * What an action waits for, kept only while the action still holds the
 * page ($lib/navigation/claims): a click that waits for an answer and
 * then acts must not act once the viewer has moved on or the page has
 * gone. Known at once, it is the click's in its own turn, as before.
 */

/** `known` at once; else once it lands, while `holds()` still says the
 *  action holds the page, and `null` when it no longer does. */
export function whileHeld<T>(known: T | Promise<T>, holds: () => boolean): T | Promise<T | null> {
	if (!(known instanceof Promise)) return known;
	return known.then((value) => (holds() ? value : null));
}
