/**
 * One setting saved from a page other than Settings: the play page's
 * auto-play switch, the account page's primary tracker. Stub.
 */

import type { Config } from '$lib/api';
import { writeSettings } from './write-chain';

/** Save `value` as the setting `key`, at its turn, over the settings
 *  as stored then. Answers what was sent. */
export function saveField<K extends keyof Config>(
	key: K,
	value: Config[K],
	save: typeof writeSettings = writeSettings
): Promise<Config> {
	void key;
	void value;
	return save((stored) => stored);
}
