/**
 * What the download dialog says once a show's sources are all in and
 * none has it in the audio the page plays ($lib/download/count-wait
 * `checkStanding`): it starts no download but "This episode", which the
 * player goes on offering.
 */

import { asksOtherAudio } from '$lib/detail/unavailable-copy';
import { m } from '$lib/paraglide/messages';
import type { OtherAudio } from '$lib/play/error-copy';
import { deadEndMessage } from '$lib/play/reload-offer';

/** The dialog's words for it, null while no such answer is in: the
 *  player's for a show it cannot play in `mode`, which name the other
 *  audio where that is known to be there. Where it is not, those say the
 *  title cannot be downloaded, beside a "This episode" the dialog still
 *  offers: it says there that all of it cannot. */
export function noneHere(dialog: {
	/** The sources are all in, and none has the show in `mode`. */
	none: boolean;
	mode: 'sub' | 'dub';
	/** What is known of the other audio. */
	otherAudio: OtherAudio;
	/** Whether the dialog offers "This episode". */
	showThisEpisode: boolean;
}): string | null {
	const { none, mode, otherAudio, showThisEpisode } = dialog;
	if (!none) return null;
	if (showThisEpisode && otherAudio !== true) return m.download_disabled_all_tooltip();
	return deadEndMessage('delisted', mode, otherAudio);
}

/** Whether the player asks what is kept of the other audio, to name it
 *  in those words: where the show page would ask
 *  ($lib/detail/unavailable-copy `asksOtherAudio`), while the dialog that
 *  says them is open. */
export function asksForOther(player: {
	none: boolean;
	/** The dialog is open. */
	open: boolean;
	/** The video on screen plays in the other audio, which says it is
	 *  there. */
	onScreen: boolean;
	music: boolean;
	refused: boolean;
}): boolean {
	const { none, open, onScreen, music, refused } = player;
	return open && !onScreen && asksOtherAudio({ unavailable: none, music, refused });
}
