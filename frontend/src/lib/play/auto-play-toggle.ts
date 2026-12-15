/**
 * The play page's auto-play switch: it shows the new value at once and
 * saves it in turn with every settings write ($lib/settings/field-writes).
 *
 * Only the latest press answers for the switch. When its save fails,
 * the switch goes back to the value stored (the one the last landed
 * save sent, or the one shown before the first press) and the viewer
 * is told. A save superseded by a later press leaves the answer to
 * that press's save, which lands or fails after it.
 */

import type { Config } from '$lib/api';

export interface AutoPlayToggleDeps {
	/** Show `value` on the switch, and hold it as the page's setting. */
	show(value: boolean): void;
	/** Save `value`; answers the settings as sent. */
	save(value: boolean): Promise<Config>;
	/** The save failed and the switch went back: tell the viewer. */
	failed(): void;
	/** The value the settings hold, read again. Stub: unused. */
	stored(): Promise<boolean>;
}

export function createAutoPlayToggle(deps: AutoPlayToggleDeps) {
	let latest = 0;
	// The value stored, as far as this page has seen.
	let stored: boolean | undefined;
	/** The switch pressed while it shows `current`. Settles once its
	 *  save has landed or failed. */
	return async (current: boolean): Promise<void> => {
		const mine = ++latest;
		if (stored === undefined) stored = current;
		const next = !current;
		deps.show(next);
		try {
			stored = (await deps.save(next)).auto_play_next;
		} catch {
			if (mine !== latest) return;
			deps.show(stored);
			deps.failed();
		}
	};
}
