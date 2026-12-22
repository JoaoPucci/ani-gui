/**
 * The player's Auto-play switch and an episode's end, before the
 * settings are in. A shape only: nothing waits yet.
 */

import type { SettingsWait } from './settings-press';

export interface AutoPlayWaitDeps {
	/** The settings press's plain wait: none once the settings have
	 *  settled, either way. */
	wait(): Promise<SettingsWait> | null;
	/** The switch looks busy, or no longer. */
	busy(waiting: boolean): void;
}

export interface AutoPlayWait {
	/** The switch pressed. */
	press(turn: () => unknown, gaveUp: () => void): void;
	/** An episode ended. */
	end(decide: () => unknown): void;
}

export function createAutoPlayWait(deps: AutoPlayWaitDeps): AutoPlayWait {
	void deps;
	return { press() {}, end() {} };
}
