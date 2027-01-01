/** The audio a download is in, and its name, as the show page's audio
 *  switch and Settings word it. */

import { m } from '$lib/paraglide/messages';
import type { DownloadArgs } from '$lib/api';
import type { EpisodeMode } from './episode-choice';

export function audioLabel(mode: string): string {
	return mode === 'dub' ? m.app_audio_dub() : m.app_audio_sub();
}

/** The audio the video playing on the player plays in, which the
 *  dialog's This episode downloads: Sub for an episode that fell back
 *  to the subtitles for want of a dub (`subbed`), else the show's
 *  `audio`. */
export function thisEpisodeAudio(subbed: boolean, audio: 'sub' | 'dub'): 'sub' | 'dub' {
	return subbed ? 'sub' : audio;
}

/** The audio the dialog downloads in: This episode in `thisAudio`, the
 *  audio of the video playing, when the dialog is handed one, and
 *  anything else in the audio of `args`. Sub while there are no args. */
export function downloadedAudio(
	mode: EpisodeMode,
	thisAudio: 'sub' | 'dub' | null,
	args: Pick<DownloadArgs, 'mode'> | null
): string {
	return (mode === 'this' ? thisAudio : null) ?? args?.mode ?? 'sub';
}

/** Whether `audio` is the other one than that of `args`, which the
 *  dialog then names. */
export function inOtherAudio(audio: string, args: Pick<DownloadArgs, 'mode'> | null): boolean {
	return args !== null && audio !== args.mode;
}
