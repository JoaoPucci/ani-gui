/**
 * Whether an entry that hands the episode on screen to something else
 * takes a press now: the one answer such an entry renders as enabled
 * or disabled, and that its handler goes by, so a press its item turns
 * away does nothing either way it arrives.
 *
 * What it hands is the episode on screen, read as the press lands. An
 * episode switch replaces that episode only once its navigation has
 * landed, so a press while the switch is on its way would hand the
 * episode the viewer is leaving, while the one they picked loads behind
 * it. The entry is held for the whole switch, and takes a press again
 * once the new episode is on screen. It is also held while a launch of
 * its own is out, so one press makes one launch, and until what it
 * hands is known, so an item that shows enabled does what it says.
 */

/** What the play page knows when it decides. */
export interface HandoffFacts {
	/** An episode switch is on its way. */
	readonly switching: boolean;
	/** A launch from this same entry is still out. */
	readonly launching: boolean;
	/** What the entry hands is known: the show, and what else its
	 *  handler reads before it hands anything. */
	readonly ready: boolean;
}

export function handoffOpen(facts: HandoffFacts): boolean {
	return !facts.switching && !facts.launching && facts.ready;
}
