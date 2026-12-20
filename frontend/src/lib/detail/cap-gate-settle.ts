/**
 * Letting the page go when a recheck ($lib/detail/cap-gate-probe)
 * throws. The show page raises its overlay before it asks, holds no
 * promise of the recheck, and counts on one of the outcomes to take
 * the overlay down: a throw that skipped them — the lookup failing to
 * start, the context unreadable, an outcome throwing — would leave it
 * up for good. Split from the probe for the per-file complexity bar.
 */

import type { CapGateProbeDeps } from './cap-gate-probe';

/** The outcomes that let the page go. */
export type SettleOutcome = 'failed' | 'superseded';

/** `deps`, noting in `tried` each outcome that lets the page go as it
 *  is called, so a settle after a throw does not call one again. */
export function triedOutcomes(deps: CapGateProbeDeps, tried: Set<SettleOutcome>): CapGateProbeDeps {
	return {
		...deps,
		onFailed: (episode, refresh) => {
			tried.add('failed');
			deps.onFailed(episode, refresh);
		},
		onSuperseded: (episode) => {
			tried.add('superseded');
			deps.onSuperseded(episode);
		}
	};
}

/** Let the page go after `thrown`: say the recheck failed while the
 *  viewer is still there, else, or when saying so throws, let it go
 *  without a word — each only if not already tried. The throw, and
 *  anything thrown on the way, logged on one line. */
export function settleThrown(
	deps: CapGateProbeDeps,
	episode: number,
	tried: Set<SettleOutcome>,
	thrown: unknown,
	stillHere: () => boolean
): void {
	const also: unknown[] = [];
	const attempt = (outcome: SettleOutcome, call: () => void): boolean => {
		if (tried.has(outcome)) return false;
		try {
			call();
			return true;
		} catch (again) {
			also.push(again);
			return false;
		}
	};
	let here = false;
	try {
		here = stillHere();
	} catch (again) {
		also.push(again);
	}
	const said = here && attempt('failed', () => deps.onFailed(episode, null));
	if (!said) attempt('superseded', () => deps.onSuperseded(episode));
	console.error('cap gate: a recheck threw, and the page was let go', thrown, ...also);
}
