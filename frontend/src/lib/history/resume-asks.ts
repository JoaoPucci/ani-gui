/**
 * Two answers a Continue click asks before it plays
 * ($lib/history/start-resume): the audio it plays in, and the cap its
 * steps are asked with — stopped at the show's aired count, which it
 * asks for once its settings are in; and how it lets go when its steps
 * cannot be had.
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { resumeCap } from '$lib/detail/episode-caps';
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

/** The show's airing, asked through `airingFor` once the click's
 *  settings are in, which a click that gave up on them never does: once
 *  in, a reader of it as the card reads it. None asked, or a read that
 *  failed, is null: nothing known, which gates nothing. */
export function airingAsked(
	airingFor: StartResumeDeps['airingFor'],
	match: KitsuAnimeRef
): Promise<(() => AiringStatus | null) | null> {
	return Promise.resolve(airingFor?.(match) ?? null).catch(() => null);
}

/** The cap the click's steps are asked with: the settled `count`, else
 *  the show's, on through `stepsCap` (`stepsCapOf`), then stopped at
 *  the aired count `readAiring` reads (`resumeCap`, the show page's
 *  rule): no run past a gap and no held episode reaches past what has
 *  aired. */
export function clickCap(
	stepsCap: StartResumeDeps['stepsCap'],
	match: Pick<KitsuAnimeRef, 'id' | 'episode_count'>,
	count: number | null,
	readAiring: (() => AiringStatus | null) | null
): number | null {
	return resumeCap(count, match.episode_count ?? null, readAiring?.() ?? null, (cap) =>
		stepsCapOf(stepsCap, match.id, cap)
	);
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
