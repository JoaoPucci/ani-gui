/**
 * How a held card's check again ($lib/history/continue-held
 * `checkHeldAgain`) settles when one of the page's callbacks throws.
 * Home starts the check with `void`, so nothing may escape it: the card
 * leaves its busy look, the viewer is told it could not be checked, and
 * the throw is logged once. Split from the check for the per-file
 * complexity bar.
 */

import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import { within } from '$lib/within';
import type { CheckHeldDeps } from './continue-held';

/** What a check has done so far, so settling neither repeats a step a
 *  callback already took nor skips one it never reached. */
export interface HeldRun {
	/** The card was asked to leave its busy look. */
	idle: boolean;
	/** The viewer was told it could not be checked. */
	told: boolean;
	/** The check came back: the viewer may have moved on since the click. */
	answered: boolean;
}

/** The answer `deps.ask` gives, or null for a check that failed: one
 *  that rejects, one that throws before it hands back a promise, which
 *  is logged, or one that has not answered `CHECK_BOUND_MS` after it
 *  was asked. What a late one says reaches nobody: the next click asks
 *  again. */
export function asked<T>(ask: () => Promise<T>): Promise<T | null> {
	let pending: Promise<T>;
	try {
		pending = ask();
	} catch (thrown) {
		console.error('continue-held: the check could not be sent', thrown);
		return Promise.resolve(null);
	}
	return within(
		CHECK_BOUND_MS,
		pending.catch(() => null),
		null
	);
}

/** Whether the viewer is still where the click was made. One that
 *  cannot be read is taken as gone, logged: a notice would land on
 *  whatever page they moved to. */
export function stillCurrent(deps: CheckHeldDeps): boolean {
	try {
		return deps.isCurrent?.() !== false;
	} catch (thrown) {
		console.error('continue-held: whether the viewer is still there could not be read', thrown);
		return false;
	}
}

/** Ask the card to leave its busy look, once. */
export function idle(deps: CheckHeldDeps, run: HeldRun): void {
	run.idle = true;
	deps.onBusy(false);
}

/** Tell the viewer the episode could not be checked, once. */
export function couldNotCheck(deps: CheckHeldDeps, run: HeldRun): void {
	run.told = true;
	deps.couldNotCheck();
}

/** Settle a check `thrown` broke off: the steps it had not taken yet,
 *  each tried once, and one log line with every throw. */
export function settleThrown(deps: CheckHeldDeps, run: HeldRun, thrown: unknown): void {
	const also: unknown[] = [];
	if (!run.idle) attempt(() => idle(deps, run), also);
	// Once the check came back, only a viewer still there is told: the
	// notice is global. One whose presence cannot be read is taken as gone.
	if (!run.told && (!run.answered || here(deps, also))) {
		attempt(() => couldNotCheck(deps, run), also);
	}
	console.error('continue-held: the card could not be checked again', thrown, ...also);
}

function here(deps: CheckHeldDeps, thrown: unknown[]): boolean {
	try {
		return deps.isCurrent?.() !== false;
	} catch (again) {
		thrown.push(again);
		return false;
	}
}

function attempt(step: () => void, thrown: unknown[]): void {
	try {
		step();
	} catch (again) {
		thrown.push(again);
	}
}
