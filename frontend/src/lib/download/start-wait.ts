/**
 * What a press of Start download waits for.
 *
 * A download is asked for in the show's audio and in the download
 * quality, and the quality is Settings' alone. A press made before the
 * settings are in waits for them whatever audio the show has of its own,
 * for as long as any press does ($lib/play/settings-press).
 *
 * All, and a Range left as the dialog filled it, name their last episode
 * by the source's listing in that audio. The settings can turn the audio,
 * which sends the lookup of the listing out again: such a press waits for
 * its answer too, for at most {@link LISTING_WAIT_MS}, and then goes by
 * what the page knows, as after a lookup that failed.
 */

import { settledWithin } from '$lib/detail/resume-join';
import type { SettingsPress, SettingsWait } from '$lib/play/settings-press';

/** How long a press waits for the listing: as long as Play does. */
export const LISTING_WAIT_MS = 15_000;

export interface StartWaitPage {
	settings: Pick<SettingsPress, 'wait'>;
	/** Whether the lookup of the listing in the page's audio is out. */
	listingOut: () => boolean;
	/** Claim the visit for a press starting now ($lib/navigation/claims). */
	claim: () => () => boolean;
}

/** The wait of a press made now, `counted` when it names its last
 *  episode by the listing; null when there is nothing to wait for. */
export function startWait(page: StartWaitPage, counted: boolean): Promise<SettingsWait> | null {
	const settings = page.settings.wait();
	if (!settings && !(counted && page.listingOut())) return null;
	return waited(page, counted, settings ?? Promise.resolve('in'));
}

async function waited(
	page: StartWaitPage,
	counted: boolean,
	settings: Promise<SettingsWait>
): Promise<SettingsWait> {
	const here = page.claim();
	const came = await settings;
	if (came !== 'in' || !counted || !page.listingOut()) return came;
	// Read off the page: `settledWithin` asks again each slice.
	const listing = { refreshing: page.listingOut, settled: () => new Promise<void>(() => {}) };
	await settledWithin(listing, LISTING_WAIT_MS, here);
	return here() ? 'in' : 'left';
}
