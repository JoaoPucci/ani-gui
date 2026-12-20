/**
 * Settling a pick switch ($lib/play/pick-switch) that threw in a step
 * around the switch: the player holds no promise of it, so whatever the
 * switch still holds — the lock, the carried audio, the paused video —
 * is let go here. Split from the switch for the per-file complexity
 * bar.
 */

import type { SwitchOutcome } from './switch-show';
import type { Pick, PickSwitchDeps } from './pick-switch';

/** What a switch had done when it threw. */
export interface PickRun {
	/** It holds the lock. */
	busy: boolean;
	/** It carries the pick's audio still. */
	carried: boolean;
	/** It paused the video, which was playing. */
	pausedPlaying: boolean;
	/** It said it failed, or tried to. */
	told: boolean;
	/** It played the video on, or tried to. */
	resumed: boolean;
	/** What the switch itself came to, once it did. */
	outcome: SwitchOutcome | null;
	/** Whether the viewer is still on the player: the switch's claim,
	 *  once taken. */
	here: () => boolean;
}

export function newPickRun(): PickRun {
	return {
		busy: false,
		carried: false,
		pausedPlaying: false,
		told: false,
		resumed: false,
		outcome: null,
		here: () => true
	};
}

/** `deps`, noting in `run` what the switch takes and gives back. Each
 *  is noted as it is tried, so a settle does not try it again. */
export function trackedDeps(deps: PickSwitchDeps, run: PickRun): PickSwitchDeps {
	let playing = false;
	return {
		...deps,
		playback: () => {
			const playback = deps.playback();
			playing = playback.playing;
			return playback;
		},
		pause: () => {
			run.pausedPlaying = playing;
			deps.pause();
		},
		setBusy: (busy) => {
			run.busy = busy;
			deps.setBusy(busy);
		},
		carryAudio: (showId, audio) => {
			run.carried = true;
			deps.carryAudio(showId, audio);
		},
		takeAudio: (showId) => {
			run.carried = false;
			deps.takeAudio(showId);
		},
		claim: () => {
			const here = deps.claim();
			run.here = here;
			return here;
		},
		run: async (req, here) => {
			const outcome = await deps.run(req, here);
			run.outcome = outcome;
			return outcome;
		},
		failed: (pick) => {
			run.told = true;
			deps.failed(pick);
		},
		resume: () => {
			run.resumed = true;
			deps.resume();
		}
	};
}

/** The steps that let go of what `run` still holds after a throw, in
 *  order: the lock, the audio, then — for a switch that failed, or one
 *  that threw before it came to anything while the viewer is still on
 *  the player — the failure said and the video played on. `settled`
 *  hears what the switch came to. */
export function settleSteps(
	pick: Pick,
	deps: PickSwitchDeps,
	run: PickRun,
	settled: (outcome: SwitchOutcome) => void
): (() => void)[] {
	let failed = false;
	return [
		() => {
			failed = run.outcome === 'failed' || (run.outcome === null && run.here());
			settled(run.outcome ?? (failed ? 'failed' : 'abandoned'));
		},
		() => run.busy && deps.setBusy(false),
		() => run.carried && deps.takeAudio(pick.id),
		() => failed && !run.told && deps.failed(pick),
		() => failed && run.pausedPlaying && !run.resumed && deps.resume()
	];
}
