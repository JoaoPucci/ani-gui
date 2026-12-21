/**
 * What the download dialog says once a show's sources are all in and
 * none has it in the audio the page plays ($lib/download/count-wait
 * `checkStanding`): it downloads no episode of that audio but the one
 * playing.
 */

import { m } from '$lib/paraglide/messages';
import type { OtherAudio } from '$lib/play/error-copy';

/** The dialog's words for it, null while no such answer is in. */
export function noneHere(dialog: {
	/** The sources are all in, and none has the show in `mode`. */
	none: boolean;
	mode: 'sub' | 'dub';
	/** What is known of the other audio. */
	otherAudio: OtherAudio;
	/** Whether the dialog offers "This episode", which still works. */
	showThisEpisode: boolean;
}): string | null {
	return dialog.none ? m.download_disabled_all_tooltip() : null;
}

/** Whether the player asks what is kept of the other audio, to name it
 *  in those words. */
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
	void player;
	return false;
}
