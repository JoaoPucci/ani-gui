/**
 * Whether the player's Previous and Next take a press: the one answer
 * the buttons render as enabled or disabled, and their keys (`p` and
 * `n`, $lib/play/keyboard) go by. A key never does what its button
 * would turn away.
 *
 * A step needs somewhere to go: an episode before this one for
 * Previous, and for Next an episode after it within what the page
 * allows (`stepOpen`, $lib/play/up-next-window). Either is held back
 * while an episode switch is on its way, as the switch takes one at a
 * time. Next is also held while what has aired is still being read,
 * since until then the page cannot tell an episode that has aired from
 * one that has not. Neither goes anywhere on a show the provider no
 * longer lists in the chosen audio: the switch refuses every episode of
 * it ($lib/play/reload-offer), and the episode tiles are disabled.
 */

/** What the play page knows when it decides. */
export interface StepFacts {
	/** There is an episode before this one to go to. */
	readonly previousOpen: boolean;
	/** There is an episode after this one to go to (`stepOpen`). */
	readonly nextOpen: boolean;
	/** An episode switch is on its way. */
	readonly switching: boolean;
	/** What has aired is still being read. */
	readonly airingPending: boolean;
	/** The provider no longer lists the show in the chosen audio. An
	 *  answer not in yet says nothing. */
	readonly delisted: boolean;
}

export interface StepsEnabled {
	readonly previous: boolean;
	readonly next: boolean;
}

export function stepsEnabled(facts: StepFacts): StepsEnabled {
	return {
		previous: facts.previousOpen && !facts.switching && !facts.delisted,
		next: facts.nextOpen && !facts.switching && !facts.airingPending && !facts.delisted
	};
}
