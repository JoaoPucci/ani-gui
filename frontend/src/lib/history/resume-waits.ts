/**
 * How long a Continue click ($lib/history/start-resume) waits for what
 * it asks for. Split from the click for the per-file complexity bar.
 */

import { within } from '$lib/within';
import type { StartResumeDeps } from './start-resume';

/** How long a click on a Continue card waits for each answer that has no
 *  limit fit for a click: the settings and the card's history row, which
 *  the backend reads from its own files and nothing limits, and a guessed
 *  card's check ($lib/history/open-card-link), which reads the history
 *  and can search Kitsu. */
export const CLICK_WAIT_MS = 5000;

/** Starts a click's clock. The answer asks for the settings the click
 *  plays with, once its card's line is known, and gives `null` when they
 *  have not come {@link CLICK_WAIT_MS} after the click: the click then
 *  gives up, since the audio to play in is not known. */
export function settingsInTime(
	deps: Pick<StartResumeDeps, 'getSettings'>
): () => Promise<{ mode: 'sub' | 'dub' } | null> {
	const clicked = performance.now();
	return () => within(CLICK_WAIT_MS - (performance.now() - clicked), deps.getSettings(), null);
}
