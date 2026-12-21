/** The name of a download's audio, as the show page's audio switch and
 *  Settings word it. */

import { m } from '$lib/paraglide/messages';

export function audioLabel(mode: string): string {
	return mode === 'dub' ? m.app_audio_dub() : m.app_audio_sub();
}
