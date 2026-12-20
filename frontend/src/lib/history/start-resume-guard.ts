/**
 * A Continue click ($lib/history/start-resume) with nothing to catch for
 * it. Home starts it from a card's click, a held card's play and the
 * no-dub fallback, none of which holds its promise: a callback that
 * throws outside the play's own failure path would reject it unhandled
 * and leave the card busy, which blocks every Continue card until Home
 * is left. Split from the click for the per-file complexity bar.
 */

import type { StartResumeDeps } from './start-resume';

/** `make`'s click, settled when it throws. A run that took the busy
 *  look clears its progress and busy look if it still holds them and,
 *  while the viewer is still there, says the click could not be
 *  answered, unless it already tried to say so or its failure surface
 *  settled (what that said, or chose not to, stands); every throw is
 *  logged on one line. A run that never took it touches nothing of
 *  another's. */
export function settledOnThrow<A extends unknown[]>(
	deps: StartResumeDeps,
	make: (deps: StartResumeDeps) => (...args: A) => Promise<void>
): (...args: A) => Promise<void> {
	return async (...args) => {
		const run: ResumeRun = {
			took: false,
			busy: false,
			told: false,
			worded: false,
			stillHere: () => true
		};
		const claim = deps.claimNavigation;
		const unanswered = deps.onUnanswered;
		const tracked: StartResumeDeps = {
			...deps,
			onBusy: (id) => {
				run.busy = id !== null;
				run.took ||= run.busy;
				deps.onBusy(id);
			},
			onFailure: async (...failure) => {
				await deps.onFailure(...failure);
				run.worded = true;
			},
			// Counted as said once tried: a notice that threw is not said again.
			onUnanswered:
				unanswered &&
				(() => {
					run.told = true;
					unanswered();
				}),
			claimNavigation: claim && (() => (run.stillHere = claim()))
		};
		try {
			await make(tracked)(...args);
		} catch (thrown) {
			const also = run.took ? freed(deps, run) : [];
			console.error('start-resume: the card could not be played', thrown, ...also);
		}
	};
}

/** What a click had done when it threw. */
interface ResumeRun {
	/** It took the busy look. */
	took: boolean;
	/** It holds the busy look still. */
	busy: boolean;
	/** It tried saying it could not be answered. */
	told: boolean;
	/** Its failure surface settled: what that said, or chose not to,
	 *  stands. */
	worded: boolean;
	/** Whether the viewer is still where the click was made: the claim
	 *  the click takes, or, with none to take, always. */
	stillHere: () => boolean;
}

/** Clear what the click still holds, then say it could not be answered
 *  while the viewer is still there, unless it already tried to or its
 *  failure surface settled; what each step threw. */
function freed(deps: StartResumeDeps, run: ResumeRun): unknown[] {
	const thrown: unknown[] = [];
	const steps = [
		() => run.busy && deps.onProgress(null),
		() => run.busy && deps.onBusy(null),
		() => !run.told && !run.worded && run.stillHere() && deps.onUnanswered?.()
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
