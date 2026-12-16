/**
 * Two answers a Continue click asks before it plays
 * ($lib/history/start-resume): the audio it plays in, and the cap its
 * steps are asked with; and how it lets go when its steps cannot be
 * had.
 */

import type { StartResumeDeps } from './start-resume';

/** The audio the click plays in: the one the viewer took for it (the
 *  subtitles, for an episode with no dub), else the show's own through
 *  `modeFor`, else the settings'. */
export function clickMode(
	asked: 'sub' | 'dub' | undefined,
	modeFor: ((kitsuId: string, fallback: 'sub' | 'dub') => 'sub' | 'dub') | undefined,
	kitsuId: string,
	settingsMode: 'sub' | 'dub'
): 'sub' | 'dub' {
	if (asked !== undefined) return asked;
	return modeFor ? modeFor(kitsuId, settingsMode) : settingsMode;
}

/** The cap the steps are asked with: `stepsCap`'s answer from the
 *  settled one, else the settled one. */
export function stepsCapOf(
	stepsCap: ((kitsuId: string, cap: number | null) => number | null) | undefined,
	kitsuId: string,
	cap: number | null
): number | null {
	return stepsCap ? stepsCap(kitsuId, cap) : cap;
}

/** A click whose steps could not be asked: nothing is played, the card
 *  is free to be clicked again, which asks again, and the viewer is told
 *  so, unless they moved on meanwhile (`stillHere`). */
export function letGo(
	deps: Pick<StartResumeDeps, 'onProgress' | 'onBusy' | 'onUnanswered'>,
	stillHere: () => boolean
): void {
	deps.onProgress(null);
	deps.onBusy(null);
	if (stillHere()) deps.onUnanswered?.();
}
