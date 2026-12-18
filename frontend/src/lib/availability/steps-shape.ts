/**
 * What an answer of the steps route (`POST /api/availability/steps`)
 * is: the shape every page reads off it, checked where an answer comes
 * in ($lib/availability/steps-kept `askAll`, $lib/availability/steps-ask
 * `shaped`, $lib/history/asked-together). Split from those for the
 * per-file complexity bar.
 */

import type { Steps } from './steps';

/** Whether `steps` is a list of `n` answers. */
export function answersAll(steps: unknown, n: number): steps is Steps[] {
	return Array.isArray(steps) && steps.length === n && steps.every(isAnswer);
}

/** Whether `one` is an answer to a steps ask: one that names the
 *  episode Continue goes to and, when it names steps around the
 *  episode playing, the episode of both, as the backend answers
 *  (`offer::steps`). What the pages read off it is there to read. */
export function isAnswer(one: unknown): one is Steps {
	if (!isObject(one)) return false;
	const { resume, around } = one as { resume?: unknown; around?: unknown };
	if (!namesEpisode(resume)) return false;
	if (around === undefined || around === null) return true;
	if (!isObject(around)) return false;
	const { previous, next } = around as { previous?: unknown; next?: unknown };
	return namesEpisode(previous) && namesEpisode(next);
}

function isObject(one: unknown): one is object {
	return typeof one === 'object' && one !== null;
}

/** Whether `one` is an object naming an episode by number. */
function namesEpisode(one: unknown): boolean {
	return isObject(one) && typeof (one as { episode?: unknown }).episode === 'number';
}
