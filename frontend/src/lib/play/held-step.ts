/**
 * The episode the player's Next stands shut before because it is held:
 * an episode that exists and cannot be played right now. Auto-play
 * never steps over it ($lib/play/auto-play-end), and, stopping there,
 * says so.
 */

import type { OfferedEpisodes } from '$lib/availability/episode-offer';
import type { Steps } from '$lib/availability/steps';
import type { StepFacts } from './step-enabled';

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
 *  Nothing is read as held yet: the rule comes with its tests. */
export function heldStep(facts: HeldStepFacts): number | null {
	void facts;
	return null;
}
