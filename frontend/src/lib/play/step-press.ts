/**
 * Whether the answer to where the player's Previous and Next go is
 * out. A press then waits for it; whether a press is taken at all is
 * the step rule's ($lib/play/step-enabled), which reads this as its
 * `unanswered` fact beside a question that failed. And the press itself
 * (`pressStep`): what a press of Previous or Next does once taken.
 */

/** Whether the answer to the player's question about the steps from the
 *  episode playing is out: the question is asked (`asked`), it has not
 *  failed for good (`unanswered`), and no answer to it is drawn yet
 *  (`drawn`). The buttons then name no episode and read dimmed, as a
 *  shut step does, and a press waits for the answer rather than going
 *  nowhere. */
export function stepsWaiting(asked: boolean, unanswered: boolean, drawn: boolean): boolean {
	return asked && !unanswered && !drawn;
}

/** Which of the player's steps was pressed. */
export type StepWay = 'previous' | 'next';

/** What a press of Previous or Next acts through. */
export interface StepPressDeps<
	S extends { around?: Record<StepWay, { episode: number; open: boolean }> }
> {
	/** Whether the button takes a press now ($lib/play/step-enabled). */
	enabled: () => boolean;
	/** Whether the audio the steps are asked in is known. */
	audioKnown: () => boolean;
	/** Runs `again` once that audio is known: the press waits for the
	 *  settings, then goes as one made then. */
	inKnownAudio: (again: () => void) => void;
	/** Acts on the steps from the episode playing, at once when their
	 *  answer is in, else once it is while the press still holds the page,
	 *  `waiting` begun meanwhile; `steps` is absent when they could not be
	 *  asked. */
	withSteps: (act: (steps: S | undefined) => void, waiting: () => () => void) => void;
	/** The press's busy look while it waits. */
	waiting: () => () => void;
	/** The press counts as started: auto-play waiting beside it does not
	 *  go on. */
	started: () => void;
	/** Says where the step goes could not be asked. */
	unchecked: () => void;
	/** Keeps focus to come back to after the switch. */
	comeBack: () => void;
	/** Switches to the episode the step goes to. */
	go: (episode: number) => void;
}

/** A press of Previous or Next (`way`), button or key alike: a press
 *  the button would turn away is not a pick. Where it goes is asked
 *  once the audio is known. A step the viewer took is their word on
 *  what comes next even when the answer leaves it nowhere to go: it
 *  counts as started either way. Once the answer is in, the button's
 *  rule as it reads then decides. */
export function pressStep<
	S extends { around?: Record<StepWay, { episode: number; open: boolean }> }
>(way: StepWay, deps: StepPressDeps<S>): void {
	if (!deps.enabled()) return;
	if (!deps.audioKnown()) return void deps.inKnownAudio(() => pressStep(way, deps));
	deps.withSteps((steps) => {
		deps.started();
		if (!steps) return deps.unchecked();
		const step = steps.around?.[way];
		if (!step?.open || !deps.enabled()) return;
		deps.comeBack();
		deps.go(step.episode);
	}, deps.waiting);
}
