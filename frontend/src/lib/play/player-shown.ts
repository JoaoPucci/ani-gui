/**
 * The sessions a player page is on screen for.
 *
 * A play is recorded only once its player opened on it
 * ($lib/play/record-on-open). Landing on the player's URL says only
 * where the navigation put the page, not that the play page rendered
 * there. Today a play page that throws while it renders records
 * nothing because of the router: SvelteKit (2.59.1, with Svelte
 * 5.55.5) leaves that navigation unsettled, so its `goto` never
 * resolves. Nothing else would stop it: the URL is the player's by
 * then, and with `kit.experimental.handleRenderingErrors` off, as this
 * app has it, SvelteKit sets no error. So the play page says which
 * session it shows once it has rendered (`showPlayer`, from an effect,
 * which runs only for a page that rendered, and before the
 * navigation's `goto` resolves), and the page that opened the player
 * asks (`playerOpened`) before it records.
 */

import { onPlayer } from './play-url';

/** How many play pages show each session: a page mounting for a session
 *  as the one before it goes may overlap it. */
const shown = new Map<string, number>();

/** A play page now shows `sessionId`; the returned function says it no
 *  longer does. An empty id shows nothing. */
export function showPlayer(sessionId: string): () => void {
	if (!sessionId) return () => {};
	shown.set(sessionId, (shown.get(sessionId) ?? 0) + 1);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		const left = (shown.get(sessionId) ?? 1) - 1;
		if (left > 0) shown.set(sessionId, left);
		else shown.delete(sessionId);
	};
}

/** Whether a play page shows `sessionId`. */
export function playerShows(sessionId: string): boolean {
	return shown.has(sessionId);
}

/** Whether the player at `path` opened on the session `sessionId`: the
 *  page landed there with no error page ($lib/play/play-url `onPlayer`),
 *  and the play page rendered for that session. */
export function playerOpened(
	page: { url: URL; error: unknown },
	path: string,
	sessionId: string
): boolean {
	return onPlayer(page, path, sessionId) && playerShows(sessionId);
}
