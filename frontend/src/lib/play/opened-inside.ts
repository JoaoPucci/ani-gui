/**
 * Continue onto a place kept inside a file that holds several
 * episodes. Either the steps answer opens such a file for the episode
 * the history names (`resume_at`: the backend answers the file's first
 * episode, and where in the file it keeps the later one beginning), or
 * the point kept for the episode Continue opens was left inside its
 * file's later episode. The play is then asked with that later episode
 * beside it (`place`), and the place is kept both ways: as a point in
 * the file Continue expects, with what that file holds, for the player
 * to open in whichever joined file serves it ($lib/play/file-place),
 * and under the later episode itself, which the backend plays instead
 * when the file served holds the first alone, and which keeps the
 * place when the play fails. The joined file's end forgets the latter
 * ($lib/play/finished-file).
 */

import type { Steps } from '$lib/availability/steps';
import { placeAt } from './file-place';
import {
	markStarted,
	readKept,
	readPosition,
	savePosition,
	type PositionStorage
} from './watch-position';

/** Keep the place Continue's answer `steps` opens for `showId`, from
 *  `last`, the episode the history names, when it lies inside a file
 *  in an episode after the one opened. That later episode, or `null`
 *  when Continue opens where the viewer left it. */
export function openedInside(
	showId: string,
	last: number | null,
	steps: Pick<Steps, 'resume' | 'resume_at'> | undefined,
	storage?: PositionStorage | null
): number | null {
	if (steps === undefined) return null;
	const episode = steps.resume.episode;
	const at = steps.resume_at;
	if (typeof at === 'number') {
		if (!Number.isFinite(at) || at < 0 || last === null || last <= episode) return null;
		const into = readPosition(showId, last, storage) ?? 0;
		savePosition(showId, episode, at + into, Number.NaN, storage, null, { last, split: at });
		// Started there when nothing was kept: a play answered with the
		// later episode instead opens it from its start.
		markStarted(showId, last, storage);
		return last;
	}
	const kept = readKept(showId, episode, storage);
	if (!kept) return null;
	const place = placeAt(episode, kept.seconds, kept.holds);
	if (place.episode === episode) return null;
	savePosition(showId, place.episode, place.seconds, Number.NaN, storage);
	return place.episode;
}

/** Keeps the place the answer `steps` opens, through `open`
 *  ({@link openedInside}), and asks `args`' play with the later episode
 *  whose place it opens, which the backend plays instead when the file
 *  served holds `episode` alone. No answer, nothing. */
export function askPlaceOf(
	args: { place?: number },
	episode: number,
	steps: Steps | undefined,
	open: (steps: Steps) => unknown
): void {
	if (steps === undefined) return;
	const place = open(steps);
	if (typeof place === 'number' && place > episode) args.place = place;
}
