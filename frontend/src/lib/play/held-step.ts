/**
 * The episode the player's Next stands shut before because it is held:
 * an episode that exists and cannot be played right now. Auto-play
 * never steps over it ($lib/play/auto-play-end), and, stopping there,
 * says so.
 *
 * Next can stand shut for other reasons, and only this one is said:
 * the show's last episode, with nothing held after it, an episode past
 * what has aired, a single video, a switch on its way, an episode the
 * switch refuses.
 * Where the steps are not in, Next is not shut: a press, and an end,
 * wait for them, and say so when they could not be asked.
 */

import { heldEpisode, type OfferedEpisodes } from '$lib/availability/episode-offer';
import type { Steps } from '$lib/availability/steps';
import { stepsEnabled, type StepFacts } from './step-enabled';

/** What the play page knows when it reads it. */
export interface HeldStepFacts {
	/** The video sources' rollout switch is on. */
	readonly sourcesOn: boolean;
	/** The steps from the episode playing, as the page draws them now;
	 *  absent while they are not in. */
	readonly steps: Steps | undefined;
	/** What the show's check says past the count ($lib/availability/offer). */
	readonly offered: OfferedEpisodes | null;
	/** What Next is judged on ($lib/play/step-enabled). */
	readonly step: StepFacts;
}

/** The episode Next stands shut before because it is held, or `null`.
 *  With the video sources on, the step on is closed at a whole episode
 *  the steps answer says is a plain hole (`next_held`), or one the
 *  show's check withholds, past the count the step closes at; and
 *  nothing but that step keeps Next shut. With them off nothing is
 *  held. */
export function heldStep({ sourcesOn, steps, offered, step }: HeldStepFacts): number | null {
	const next = steps?.around?.next;
	if (!sourcesOn || !next || next.open || !Number.isInteger(next.episode)) return null;
	if (!shutByStep(step)) return null;
	const held = steps?.next_held === true || heldEpisode(next.episode, offered, []);
	return held ? next.episode : null;
}

/** Whether Next is shut by its step alone: it would take a press were
 *  the step open. */
function shutByStep(step: StepFacts): boolean {
	return !stepsEnabled(step).next && stepsEnabled({ ...step, nextOpen: true }).next;
}
