/**
 * The play page's auto-play switch: it shows the new value at once and
 * saves it in turn with every settings write ($lib/settings/field-writes).
 *
 * Only the latest press answers for the switch. When its save fails,
 * the switch goes back to the value the settings hold, read again, and
 * the viewer is told. The page's own value may be older than what the
 * settings hold: it read them as it opened. When they cannot be read,
 * the switch goes back to the last value known (the one the last landed
 * save sent, or the one shown before the first press). A save
 * superseded by a later press, or a read made after a failure while a
 * later press was made, leaves the answer to that press.
 */

import type { Config } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface AutoPlayToggleDeps {
	/** Show `value` on the switch, and hold it as the page's setting. */
	show(value: boolean): void;
	/** Save `value`; answers the settings as sent. */
	save(value: boolean): Promise<Config>;
	/** The save failed and the switch went back: tell the viewer. */
	failed(): void;
	/** The value the settings hold, read again. */
	stored(): Promise<boolean>;
}

export function createAutoPlayToggle(deps: AutoPlayToggleDeps) {
	let latest = 0;
	// The value stored, as far as this page has seen.
	let stored: boolean | undefined;
	/** The switch pressed while it shows `current`. Settles once its
	 *  save has landed or failed. The page holds no promise of a press:
	 *  a callback of its that throws is logged once, and it never
	 *  rejects. */
	return (current: boolean): Promise<void> =>
		settleOnThrow('auto-play switch: the press could not be settled', () => pressed(current));

	async function pressed(current: boolean): Promise<void> {
		const mine = ++latest;
		if (stored === undefined) stored = current;
		const next = !current;
		deps.show(next);
		try {
			stored = (await deps.save(next)).auto_play_next;
		} catch {
			if (mine !== latest) return;
			try {
				stored = await deps.stored();
			} catch {
				// Unreadable: the last value known.
			}
			if (mine !== latest) return;
			deps.show(stored);
			deps.failed();
		}
	}
}
