/**
 * How Settings' saves ($lib/settings/settings-saves, and the player
 * type changes' in $lib/settings/kind-saves) tell the page what became
 * of a write. The page starts a typed value's write, a switch's
 * save and a type change without holding their promise, and may be
 * gone by the time a write is told: a telling that throws is logged
 * here, and so is a type change the page started that rejects.
 * Split from settings-saves.ts for the per-file complexity bar.
 */

import type { ErrorAction } from './error-block';

/** Tell the page a save landed (`told`); a telling that throws is
 *  logged, and the save still landed: it is not a failed one. */
export function tellLanded(told: () => void): void {
	try {
		told();
	} catch (thrown) {
		console.error('settings: a landed save could not be told', thrown);
	}
}

/** Tell the page a type change's answer changed the command it holds
 *  (`told`); a telling that throws is logged, and the change still
 *  saves: it is not a failed one. */
export function tellWritten(told: () => void): void {
	try {
		told();
	} catch (thrown) {
		console.error('settings: a written command could not be told', thrown);
	}
}

/** What logs a write the page started with `void` that rejected. */
export function loggedAs(what: string): (thrown: unknown) => void {
	return (thrown) => console.error(what, thrown);
}

/** Tell `failed` that a save made by `action` failed; a telling that
 *  throws is logged with the failure it was telling. */
export function tellFailed(
	failed: (action: ErrorAction, error: unknown) => void,
	action: ErrorAction,
	error: unknown
): void {
	try {
		failed(action, error);
	} catch (thrown) {
		console.error('settings: a failed save could not be told', thrown, error);
	}
}
