/**
 * Decide whether to auto-advance to the next episode after the current
 * one finishes playing (the `<video>` `ended` event). The /play page
 * wires this to the user's `auto_play_next` setting and the backend's
 * step on from the episode playing (`POST /api/availability/steps`,
 * `$lib/availability/steps-book.svelte`); the function itself is pure
 * so the policy is unit-testable without a DOM.
 *
 * Where the step goes, and whether it is open, is the backend's: the
 * chain stops at the last episode the player may step to, and goes on
 * when the count is unknown, letting the play's own failure surface
 * an overlay. Without an answer for the episode playing it stays put.
 */
import type { Step } from '$lib/availability/steps';

export interface AutoPlayInput {
	enabled: boolean;
	/** The step on from the episode playing, as the backend answered
	 *  it; absent without an answer. */
	next: Step | null | undefined;
	/** The episode was handed to another player. */
	handedOff?: boolean;
	/** The player's next-episode step is open (`stepOpen`); open unless said. */
	stepOpen?: boolean;
	/** The episode is still at its end: a viewer who sought back or
	 *  played it again while the answer was out is watching it, and
	 *  nothing advances under them. At its end unless said. */
	atEnd?: boolean;
}

export type AutoPlayDecision = { advance: true; target: number } | { advance: false };

export function decideAutoPlayNext({
	enabled,
	next,
	handedOff = false,
	stepOpen = true,
	atEnd = true
}: AutoPlayInput): AutoPlayDecision {
	if (!enabled || handedOff || !stepOpen || !atEnd || !next?.open) return { advance: false };
	return { advance: true, target: next.episode };
}
