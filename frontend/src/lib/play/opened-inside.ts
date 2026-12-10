/**
 * Continue onto a place kept inside a file that holds several episodes
 * (the steps' `resume_at`): the backend answers the file's first
 * episode and where in it the kept episode begins. The place is kept
 * under the file's episode, where the player resumes from, in place of
 * the one kept under the later episode, which no file opens any more.
 */

import type { Steps } from '$lib/availability/steps';
import { clearPosition, savePosition, type PositionStorage } from './watch-position';

/** Keep where `steps` opens Continue's file for `showId`, when it
 *  opens inside it, moving the place kept for `last`, the episode the
 *  history names, onto the file's. Whether it did. */
export function openedInside(
	showId: string,
	last: number | null,
	steps: Pick<Steps, 'resume' | 'resume_at'> | undefined,
	storage?: PositionStorage | null
): boolean {
	const at = steps?.resume_at;
	if (steps === undefined || typeof at !== 'number' || !Number.isFinite(at) || at < 0) {
		return false;
	}
	const episode = steps.resume.episode;
	if (last !== null && last !== episode) clearPosition(showId, last, storage);
	savePosition(showId, episode, at, Number.NaN, storage);
	return true;
}
