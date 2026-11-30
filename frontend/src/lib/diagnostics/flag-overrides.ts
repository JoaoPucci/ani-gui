/**
 * What the Debug page shows of the flag overrides: every declared flag
 * with a three-way choice, Off, Default and On, what Default gives
 * right now and where that comes from, and whether a saved choice is
 * waiting for the next launch (`GET /api/flags/overrides`,
 * backend/src/flags/overrides.rs). The backend applies overrides once,
 * when the app starts, so a choice saved here changes nothing until
 * then.
 *
 * Only a build with the backend's `flag-overrides` feature has the
 * route. A release answers 404, and the panel is not shown: the
 * backend is the one place that says whether overrides exist.
 */

import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';

/** The three choices, in the order the panel offers them. */
export type FlagChoice = 'off' | 'default' | 'on';
export const FLAG_CHOICES: readonly FlagChoice[] = ['off', 'default', 'on'];

/** Where the page's read of the overrides stands. `absent` is a build
 *  without them, or a backend that could not answer: no panel. */
export type FlagOverridesState =
	| { kind: 'loading' }
	| { kind: 'absent' }
	| { kind: 'read'; view: FlagOverridesView };

/** Read the overrides. */
export async function readFlagOverrides(
	_read: () => Promise<FlagOverridesView>
): Promise<FlagOverridesState> {
	void _read;
	return { kind: 'absent' };
}

/** The choice a row's saved override makes. */
export function choiceOf(_row: FlagOverrideRow): FlagChoice {
	void _row;
	return 'default';
}

/** The override a choice saves: `null` for Default. */
export function valueOf(_choice: FlagChoice): boolean | null {
	void _choice;
	return null;
}

/** A choice, in words. */
export function choiceLabel(_choice: FlagChoice): string {
	void _choice;
	return '';
}

/** What Default gives this launch, and where that came from, in words. */
export function defaultLine(_row: FlagOverrideRow): string {
	void _row;
	return '';
}

/** The flag's value this launch, and where it came from, in words. */
export function launchLine(_row: FlagOverrideRow): string {
	void _row;
	return '';
}

/** Whether the saved choice differs from the one this launch applied:
 *  it waits for the next start. */
export function waitsForRestart(_row: FlagOverrideRow): boolean {
	void _row;
	return false;
}
