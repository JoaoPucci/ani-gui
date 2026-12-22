/**
 * The player's Auto-play switch, saved. A shape only: nothing saves yet.
 */

import type { Config } from '$lib/api';

export interface AutoPlaySaveDeps {
	/** The settings the page holds, or null when it could not read them. */
	base(): Config | null;
	/** The settings, read again. */
	read(): Promise<Config>;
	/** Save the whole settings. */
	write(config: Config): Promise<unknown>;
}

export function createAutoPlaySave(deps: AutoPlaySaveDeps): (value: boolean) => Promise<void> {
	void deps;
	return async () => {};
}
