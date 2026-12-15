/**
 * The play page's auto-play switch: it shows the new value at once and
 * saves it in turn with every settings write ($lib/settings/field-writes).
 * Stub.
 */

import type { Config } from '$lib/api';

export interface AutoPlayToggleDeps {
	/** Show `value` on the switch, and hold it as the page's setting. */
	show(value: boolean): void;
	/** Save `value`; answers the settings as sent. */
	save(value: boolean): Promise<Config>;
	/** The save failed and the switch went back: tell the viewer. */
	failed(): void;
}

export function createAutoPlayToggle(deps: AutoPlayToggleDeps) {
	/** The switch pressed while it shows `current`. Settles once its
	 *  save has landed or failed. */
	return async (current: boolean): Promise<void> => {
		const next = !current;
		deps.show(next);
		await deps.save(next).catch(() => {});
	};
}
