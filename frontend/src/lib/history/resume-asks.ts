/**
 * What a Continue click asks before it plays
 * ($lib/history/start-resume): the audio it plays in, the count it goes
 * by, and the cap its steps are asked with — stopped at the show's
 * aired count, which it asks for once its settings are in; what it asks
 * its play with; and how it lets go when its steps cannot be had, or its
 * count lookup is given up. Split
 * from the click for the per-file complexity bar.
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { resumeCap } from '$lib/detail/episode-caps';
import { guessRow } from '$lib/play/play-origin';
import { resolveResumeCount } from './resume-episode';
import { checkInTime } from '$lib/availability/check-in-time';
import type { ResumePlayArgs, StartResumeDeps } from './start-resume';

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

/** The clicked show's own Sub or Dub, undefined when it has none
 *  (`modeFor` gives the default back) or none can be asked. */
export function ownAudioOf(
	modeFor: ((kitsuId: string, fallback: 'sub' | 'dub') => 'sub' | 'dub') | undefined,
	kitsuId: string
): 'sub' | 'dub' | undefined {
	if (!modeFor) return undefined;
	// A show with an audio of its own plays it whatever the default is.
	const withSub = modeFor(kitsuId, 'sub');
	return withSub === modeFor(kitsuId, 'dub') ? withSub : undefined;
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

/** The count the click goes by for the row `row`: the card's, when it is
 *  exact, else the one `fetch` looks up ($lib/history/resume-episode). */
export function clickCount(
	deps: Pick<StartResumeDeps, 'getPlayableCount' | 'isPlayableCountApproximate'>,
	row: string,
	fetch: () => Promise<{ count: number | null; approximate: boolean }>
): Promise<{ count: number | null; approximate: boolean }> {
	const approximate = () => deps.isPlayableCountApproximate?.(row) ?? false;
	return resolveResumeCount(
		deps.getPlayableCount(row),
		fetch,
		// Re-read rather than reuse the snapshot above: the
		// background probe can publish a cap while the interactive
		// lookup is in flight, and any cap beats falling back to
		// Kitsu's optimistic count if the lookup fails.
		() => ({ count: deps.getPlayableCount(row), approximate: approximate() }),
		approximate()
	);
}

/** {@link clickCount}, with the lookup given the bound every check a
 *  viewer waits on has ($lib/availability/check-in-time): one still out
 *  past it is given up, its request ended through the signal `fetch` is
 *  handed, and so is the click (null): it goes by no count at all. A
 *  lookup that fails within the bound is no answer, and the click goes
 *  by the count known, as before. */
export async function boundedClickCount(
	deps: Pick<StartResumeDeps, 'getPlayableCount' | 'isPlayableCountApproximate'>,
	row: string,
	fetch: (signal: AbortSignal) => Promise<{ count: number | null; approximate: boolean }>
): Promise<{ count: number | null; approximate: boolean } | null> {
	let givenUp = false;
	const counted = await clickCount(deps, row, async () => {
		const stop = new AbortController();
		const answer = await checkInTime(fetch(stop.signal), () => stop.abort());
		if (answer) return answer;
		givenUp = true;
		throw new Error('resume-asks: the count lookup was given up past the check bound');
	});
	return givenUp ? null : counted;
}

/** What the play of `line` is asked with: a guess names its row. No
 *  guess names the card's line, so a correction that lands before the
 *  play is recorded keeps its show. */
export function playArgs(play: ResumePlayArgs & { guess: boolean }, line: string): ResumePlayArgs {
	const row = guessRow(play.guess, line);
	return row ? { ...play, row } : { ...play, cardRow: line };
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
