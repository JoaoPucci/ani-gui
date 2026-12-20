/**
 * A Continue click ($lib/history/start-resume) with nothing to catch for
 * it. Home starts it from a card's click, a held card's play and the
 * no-dub fallback, none of which holds its promise: a callback that
 * throws outside the play's own failure path would reject it unhandled
 * and leave the card busy, which blocks every Continue card until Home
 * is left. Split from the click for the per-file complexity bar.
 */

import type { StartResumeDeps } from './start-resume';

/** `make`'s click, settled when it throws: a run that set the busy look
 *  clears its progress and busy look and, while the viewer is still
 *  there, says the click could not be answered; every throw is logged
 *  on one line. A run that never set it touches nothing of another's. */
export function settledOnThrow<A extends unknown[]>(
	deps: StartResumeDeps,
	make: (deps: StartResumeDeps) => (...args: A) => Promise<void>
): (...args: A) => Promise<void> {
	return async (...args) => {
		let busy = false;
		// The claim the click itself takes; with none to take, it holds.
		let stillHere: () => boolean = () => true;
		const claim = deps.claimNavigation;
		const tracked: StartResumeDeps = {
			...deps,
			onBusy: (id) => {
				busy = id !== null;
				deps.onBusy(id);
			},
			claimNavigation: claim && (() => (stillHere = claim()))
		};
		try {
			await make(tracked)(...args);
		} catch (thrown) {
			const also = busy ? freed(deps, stillHere) : [];
			console.error('start-resume: the card could not be played', thrown, ...also);
		}
	};
}

/** Clear the progress and the busy look, then say the click could not
 *  be answered while the viewer is still there; what each threw. */
function freed(deps: StartResumeDeps, stillHere: () => boolean): unknown[] {
	const thrown: unknown[] = [];
	const steps = [
		() => deps.onProgress(null),
		() => deps.onBusy(null),
		() => {
			if (stillHere()) deps.onUnanswered?.();
		}
	];
	for (const step of steps) {
		try {
			step();
		} catch (again) {
			thrown.push(again);
		}
	}
	return thrown;
}
