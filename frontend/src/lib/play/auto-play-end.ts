/**
 * What the player does once an episode's end has waited for the
 * settings ($lib/play/auto-play-wait): asks where the step on from the
 * episode playing goes, in the audio the settings name, and goes there
 * when auto-play says so ($lib/play/auto-play-next). The page hands in
 * what it reads as it stands when this runs; this module decides.
 */

import type { Steps } from '$lib/availability/steps';
import { decideAutoPlayNext } from './auto-play-next';

export interface AutoPlayEndDeps {
	/** The audio the steps are asked in is known: the settings named it. */
	audioKnown(): boolean;
	/** The player's Next takes a step ($lib/play/step-enabled), as it
	 *  reads now. */
	stepOpen(): boolean;
	/** The steps from the episode playing, once in (absent when they
	 *  could not be asked), handed to `act`. */
	withSteps(act: (steps: Steps | undefined) => void): void;
	/** The auto-play setting as the page holds it. */
	enabled(): boolean;
	/** The episode was handed to another player. */
	handedOff(): boolean;
	/** The episode is still at its end. */
	atEnd(): boolean;
	/** Go on to `target`. */
	advance(target: number): void;
	/** Stayed for want of an answer: said to the viewer. */
	unchecked(): void;
	/** The episode Next stands shut before because it is held
	 *  ($lib/play/held-step), as the page reads it now; `null` when Next
	 *  is open or shut for any other reason. */
	heldStep(): number | null;
	/** Stayed before `episode`, which is held: said to the viewer. */
	held(episode: number): void;
}

/** The end decides: nothing before the audio is known; once Next no
 *  longer takes a step (it can shut while the end waits), it stays;
 *  otherwise, once the steps are in, on to the next episode or stay.
 *  Staying, it says so when that was for want of an answer, or where
 *  Next stands shut before a held episode. */
export function decideAtEnd(deps: AutoPlayEndDeps): void {
	if (!deps.audioKnown()) return;
	if (!deps.stepOpen()) return stayedHeld(deps);
	deps.withSteps((steps) => {
		const decision = decideAutoPlayNext({
			enabled: deps.enabled(),
			handedOff: deps.handedOff(),
			next: steps?.around?.next,
			// The step the Next button and `n` take, or none, as it reads
			// once the answer is in.
			stepOpen: deps.stepOpen(),
			atEnd: deps.atEnd()
		});
		if (decision.advance) return deps.advance(decision.target);
		if (decision.unanswered) return deps.unchecked();
		stayedHeld(deps);
	});
}

/** Stayed where Next stands shut before a held episode, with auto-play
 *  on, the episode not handed off and still at its end: says so. */
function stayedHeld(deps: AutoPlayEndDeps): void {
	if (!deps.enabled() || deps.handedOff() || !deps.atEnd()) return;
	const episode = deps.heldStep();
	if (episode !== null) deps.held(episode);
}
