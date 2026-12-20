/**
 * How Settings' saves ($lib/settings/settings-saves) tell the page what
 * became of a write. The page starts a typed value's write and a type
 * change with `void`, holding no promise of them, and may be gone by
 * the time a write is told: a telling that throws is logged here.
 * Split from settings-saves.ts for the per-file complexity bar.
 */

import type { ErrorAction } from './error-block';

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
