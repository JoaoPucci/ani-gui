/**
 * The show's Sub or Dub as the player knows it.
 */

import type { AudioMode } from './audio-choice';
import { playMode } from './owned-play';

/** What the player has to go on: the show's own choice, the audio a
 *  switch to the show carried ($lib/play/switch-audio), the audio the
 *  session on screen was started in (`startedAudioOf` in
 *  $lib/play/play-url), and the settings once read (`null` while none
 *  were, or when they could not be). */
export interface ShowAudioKnown {
	chosen: AudioMode | undefined;
	switched: AudioMode | undefined;
	started: AudioMode | undefined;
	config: { mode: string } | null;
}

/** The show's Sub or Dub, undefined while nothing says it. */
export function knownShowAudio(k: ShowAudioKnown): AudioMode | undefined {
	return k.chosen ?? k.switched ?? k.started ?? (k.config ? playMode(k.config) : undefined);
}
