/**
 * Decide whether to auto-advance to the next episode after the current
 * one finishes playing (the `<video>` `ended` event). The /play page
 * wires this to the user's `auto_play_next` setting + the current
 * episode position; the function itself is pure so the policy is
 * unit-testable without a DOM.
 *
 * The chain stops naturally at the last known episode. When
 * `totalEpisodes` is null (Kitsu lacks an episode count for some
 * sequels/specials), advance anyway and let the upstream
 * play's failure surface a play-failure overlay — same
 * "best effort" stance as the existing prev/next buttons' hasNext
 * derivation.
 */
import { nextEpisode, stepAllowed } from './episode-number';

export interface AutoPlayInput {
	enabled: boolean;
	episodeNum: number;
	totalEpisodes: number | null;
	/** The fractional extras the provider lists. */
	extras?: readonly number[];
	/** The episode was handed to another player. */
	handedOff?: boolean;
	/** The player's Next takes a step ($lib/play/step-enabled); open unless said. */
	stepOpen?: boolean;
	/** The episode is still at its end: a viewer who sought back or
	 *  played it again while the answer was out is watching it, and
	 *  nothing advances under them. At its end unless said. */
	atEnd?: boolean;
}

export type AutoPlayDecision = { advance: true; target: number } | { advance: false };

export function decideAutoPlayNext({
	enabled,
	episodeNum,
	totalEpisodes,
	extras = [],
	handedOff = false,
	stepOpen = true,
	atEnd = true
}: AutoPlayInput): AutoPlayDecision {
	if (!enabled || handedOff || !atEnd || !stepOpen) return { advance: false };
	const target = nextEpisode(episodeNum, extras);
	if (!stepAllowed(target, totalEpisodes, extras)) return { advance: false };
	return { advance: true, target };
}
