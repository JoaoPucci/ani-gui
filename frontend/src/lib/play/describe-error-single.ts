/**
 * A key's sentence for a show of one video, where its own names the
 * episode: split from ./describe-error so each file stays inside the
 * complexity ratchet's per-file bar.
 */

import { m } from '$lib/paraglide/messages';

const SINGLE_BY_KEY: Readonly<Record<string, () => string>> = {
	'error.play.no_dub': m.play_play_failure_no_dub_single,
	'error.play.not_playable_now': m.play_play_failure_not_playable_now_single,
	'error.play.stream_server_failed': m.play_play_failure_stream_server_failed_single,
	'error.stream.invalid_token': m.play_play_failure_invalid_token_single
};

/** The sentence of `env`'s key for a show of one video (`single`), read
 *  before the key's own so a film is never told of an episode; null for
 *  a show of episodes, or a key whose own sentence names none. */
export function singleSentence(env: Record<string, unknown>, single: boolean): string | null {
	const key = env.key;
	if (!single || typeof key !== 'string' || !Object.hasOwn(SINGLE_BY_KEY, key)) return null;
	return SINGLE_BY_KEY[key]();
}
