/**
 * The episode verdict's sentence: split from ./error-copy so each file
 * stays inside the complexity ratchet's per-file bar. Re-exported
 * there.
 */

import { m } from '$lib/paraglide/messages';
import type { OtherAudio } from './error-copy';

/** The episode verdict's copy: the other audio suggested only on
 *  evidence (`otherAudio === true`), and no episode named for a show
 *  of one video (`single`). The player's overlay for an episode past
 *  what plays says the same ($lib/play/reload-offer). */
export function episodeUnavailableCopy(otherAudio: OtherAudio, single: boolean): string {
	if (single) {
		return otherAudio === true
			? m.play_play_failure_episode_unavailable_try_other_audio_single()
			: m.play_play_failure_episode_unavailable_single();
	}
	return otherAudio === true
		? m.play_play_failure_episode_unavailable_try_other_audio()
		: m.play_play_failure_episode_unavailable();
}
