/**
 * Copy for a failed launch from the "Open in …" (external player) item. Kept beside
 * `error-copy.ts`, whose play-failure mapper it falls back to, rather
 * than inside it, so neither file carries both surfaces' branching.
 */

import { m } from '$lib/paraglide/messages';
import { describePlayFailure, type OtherAudio } from './error-copy';

/** User-facing copy for a failed external-player launch. The
 *  common case is a `player_spawn_failed` payload: the program wasn't
 *  found where it is installed or doesn't exist, or (an empty `binary`) a blank Custom
 *  command left no program to run. Other resolve-step
 *  failures (scraper / timeout / network) reuse `describePlayFailure`
 *  so the user doesn't get a debug-y "External player failed:
 *  scraper" string.
 *
 *  Returns the body text only — the surrounding modal's headline
 *  comes from `play_error_external_headline` and is interpolated
 *  with the episode number by the caller. `otherAudio` is what the
 *  availability cache says about the other audio, for the episode
 *  verdict (see `describePlayFailure`). */
export function describeExternalLaunchFailure(
	e: unknown,
	otherAudio: OtherAudio,
	single = false
): string {
	const obj = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : null;
	if (obj && obj.kind === 'player_spawn_failed' && typeof obj.binary === 'string') {
		// No program to name: a blank Custom command, which waiting
		// cannot fix.
		if (obj.binary.trim().length === 0) return m.play_external_spawn_failed_unset();
		return m.play_external_spawn_failed_named({ binary: obj.binary });
	}
	// Other failures (scraper / timeout / network on the resolve
	// step) reuse the embedded path's copy so the user sees a
	// polished message instead of a debug-y "External player
	// failed: <kind>".
	return describePlayFailure(e, { otherAudio, single });
}
