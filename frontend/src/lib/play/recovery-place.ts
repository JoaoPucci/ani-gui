/**
 * Where a stale-stream recovery stands in the file it recovers from,
 * which may hold the episode after the one asked for too
 * ($lib/play/file-place): the point, with what that file holds, and the
 * later episode the replacement's play is asked with (`place`) when the
 * point lies in it, so the backend plays that episode instead when the
 * file it serves holds the first alone.
 */

import { holdsOf, placeAt, type KeptPoint, type ServedFile } from './file-place';

/** What a recovery at `seconds` into the file of `episode`, `served`
 *  as its session said, carries to the replacement. */
export function recoveryPoint(
	episode: number,
	seconds: number,
	served: ServedFile
): { point: KeptPoint; place?: number } {
	const holds = holdsOf(episode, served);
	const point: KeptPoint = holds ? { seconds, holds } : { seconds };
	const place = placeAt(episode, seconds, holds).episode;
	return place > episode ? { point, place } : { point };
}
