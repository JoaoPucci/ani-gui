/**
 * Settling a Continue click ($lib/history/start-resume) that threw in
 * a step outside its play's own catch, or in the failure it reports.
 * Home holds no promise of the click, and the click holds the busy
 * look over every card from its start: whatever it still holds is let
 * go here, and the viewer told. Split from the click for the per-file
 * complexity bar.
 */

import { claimOrHold } from '$lib/navigation/claims';
import type { StartResumeDeps } from './start-resume';

/** What a click had done when it threw. */
export interface ResumeRun {
	/** It holds the busy look. */
	held: boolean;
	/** Its player opened. */
	landed: boolean;
	/** The play's own failure, once the click began to report it. */
	failure: { error: unknown } | null;
	/** It reported the failure, all the way. */
	told: boolean;
	/** Whether the viewer is still there: the click's claim, once taken. */
	here: () => boolean;
}

export function newResumeRun(): ResumeRun {
	return { held: false, landed: false, failure: null, told: false, here: () => true };
}

/** `deps`, noting in `run` what the click takes and how far it came. */
export function trackedResumeDeps(deps: StartResumeDeps, run: ResumeRun): StartResumeDeps {
	return {
		...deps,
		onBusy: (id) => {
			run.held = id !== null;
			deps.onBusy(id);
		},
		claimNavigation: () => {
			const here = claimOrHold(deps.claimNavigation);
			run.here = here;
			return here;
		},
		landed: (kitsuId, sessionId) => (run.landed = deps.landed(kitsuId, sessionId)),
		onFailure: async (...args) => {
			run.failure = { error: args[1] };
			await deps.onFailure(...args);
			run.told = true;
		}
	};
}

/** The steps that settle a click after a throw: the busy look let go
 *  while the click holds it, then — unless its player opened, its
 *  failure was reported, or the viewer moved on — the click said to
 *  have failed, about the play's own failure when there was one. */
export function resumeSettleSteps(
	deps: StartResumeDeps,
	run: ResumeRun,
	title: string | null | undefined
): ((thrown: unknown) => void)[] {
	return [
		() => {
			if (!run.held) return;
			deps.onProgress(null);
			deps.onBusy(null);
		},
		(thrown) => {
			if (run.landed || run.told || !title || !run.here()) return;
			deps.failed?.(title, run.failure ? run.failure.error : thrown);
		}
	];
}
