/**
 * Whether the player's Previous and Next take a press: the one answer
 * the buttons render as enabled or disabled, their keys (`p` and `n`,
 * $lib/play/keyboard) go by, and auto-play at the end of an episode
 * reads for Next. A key never does what its button would turn away,
 * and auto-play never takes a step Next would not.
 *
 * A step is taken only on an entry known to be one of several
 * episodes (`episodic`): not on one the player treats as a single
 * video, whose buttons it does not draw, nor before the show's details
 * are in, when that cannot be told. It needs somewhere to go: an
 * episode before this one for Previous, and for Next an episode after
 * it within what the page allows (`stepOpen`,
 * $lib/play/up-next-window) — or, where the steps go is not in
 * (`unanswered`), a press that asks again or waits for the answer
 * ($lib/play/step-press). Either is held back
 * while an episode switch is on its way, as the switch takes one at a
 * time, and for as long as the switch would refuse the episode it goes
 * to ({@link switchRefuses}). What the switch does with an episode it
 * does not refuse is {@link switchGate}'s.
 */

import { deadEnd, type EpisodeStanding } from './reload-offer';

/** Whether the episode switch, the one every play path on the player
 *  goes through, refuses an episode standing as `standing`: while what
 *  has aired is still being read, since until then the page cannot
 *  tell an episode that has aired from one that has not; and for an
 *  episode no play can reach — of a show the provider no longer lists
 *  in the chosen audio, unaired, or past the playable count
 *  ($lib/play/reload-offer). With the video sources on (`rechecks`),
 *  an episode past the playable count is not refused: the switch
 *  checks it again, as its card does, and plays it if it is back. An
 *  episode not known yet (`null`: where the step goes is not in) is
 *  refused only while what has aired is read. */
export function switchRefuses(
	airingPending: boolean,
	standing: EpisodeStanding | null,
	rechecks = false
): boolean {
	if (airingPending) return true;
	if (standing === null) return false;
	const end = deadEnd(standing);
	return end !== null && !(rechecks && end === 'beyond-playable');
}

/** What a switch onto an episode does, by its standing judged in the
 *  audio the switch asks in: refused as {@link switchRefuses} has it;
 *  with the video sources on (`rechecks`), an episode past the playable
 *  count is checked again, as its card does, rather than played; any
 *  other is played. */
export function switchGate(
	airingPending: boolean,
	standing: EpisodeStanding,
	rechecks: boolean
): 'refused' | 'recheck' | 'switch' {
	if (switchRefuses(airingPending, standing, rechecks)) return 'refused';
	return deadEnd(standing) === 'beyond-playable' ? 'recheck' : 'switch';
}

/** What the play page knows when it decides. */
export interface StepFacts {
	/** The page knows the entry to be one of several episodes: its
	 *  details are in, and the player does not treat it as a single
	 *  video. */
	readonly episodic: boolean;
	/** There is an episode before this one to go to. */
	readonly previousOpen: boolean;
	/** There is an episode after this one to go to (`stepOpen`). */
	readonly nextOpen: boolean;
	/** Where the steps from the episode playing go is not in: they
	 *  could not be asked, when a press asks again, or their answer is
	 *  out, when a press waits for it. */
	readonly unanswered: boolean;
	/** An episode switch is on its way. */
	readonly switching: boolean;
	/** The switch would refuse the episode Previous goes to. */
	readonly previousRefused: boolean;
	/** The switch would refuse the episode Next goes to. */
	readonly nextRefused: boolean;
}

export interface StepsEnabled {
	readonly previous: boolean;
	readonly next: boolean;
}

export function stepsEnabled(facts: StepFacts): StepsEnabled {
	const takes = (open: boolean, refused: boolean) =>
		facts.episodic && (open || facts.unanswered) && !facts.switching && !refused;
	return {
		previous: takes(facts.previousOpen, facts.previousRefused),
		next: takes(facts.nextOpen, facts.nextRefused)
	};
}
