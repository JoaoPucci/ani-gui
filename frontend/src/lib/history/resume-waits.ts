/**
 * What a Continue click ($lib/history/start-resume) asks for and reads
 * later on, and how long it waits. Split from the click for the
 * per-file complexity bar.
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { within } from '$lib/within';
import type { StartResumeDeps } from './start-resume';

/** How long a click on a Continue card waits for each answer that has no
 *  limit fit for a click: the settings and the card's history row, which
 *  the backend reads from its own files and nothing limits, and a guessed
 *  card's check ($lib/history/open-card-link), which reads the history
 *  and can search Kitsu. */
export const CLICK_WAIT_MS = 5000;

/** Starts a click's clock. The answer asks for the settings the click
 *  plays with (a Continue click's once its card's line is known), and
 *  gives `null` when they have not come {@link CLICK_WAIT_MS} after the
 *  click: the click then gives up, since the audio to play in is not
 *  known. Presses on the show page and the player wait the same way
 *  ($lib/play/settings-press). */
export function settingsInTime<T>(deps: {
	getSettings: () => Promise<T>;
}): () => Promise<T | null> {
	const clicked = performance.now();
	return () => within(CLICK_WAIT_MS - (performance.now() - clicked), deps.getSettings(), null);
}

/** The show's airing, asked now and read once the click's cap and row
 *  have settled ({@link StartResumeDeps.airingFor}). One that cannot be
 *  read is unknown, which gates nothing. */
export function airingAsked(
	deps: Pick<StartResumeDeps, 'airingFor'>,
	match: KitsuAnimeRef
): Promise<(() => AiringStatus | null) | null> {
	return Promise.resolve(deps.airingFor?.(match) ?? null).catch(() => null);
}
