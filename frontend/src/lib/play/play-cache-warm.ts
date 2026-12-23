/**
 * A page's background warm, through the play cache ($lib/play/
 * play-cache), held back while it is asked from where it failed
 * ($lib/play/failed-warms). Split from the cache for the per-file
 * complexity bar.
 */

import type { CreateSessionResponse } from '$lib/api';
import { heardRevision } from '$lib/availability/steps-facts';
import { entrySignal, getOrFire, type CacheKey, type FireFn } from './play-cache';
import { failedWarms } from './failed-warms';

/**
 * A page's background warm of `key`, asked from `stand`, the place the
 * viewer stands on the page that asks it: `getOrFire` as a
 * background caller, or nothing when the warm is not walked.
 *
 * A warm that failed is not walked again while it is asked from where
 * it failed: from the same `stand`, with no change in what the sources
 * keep heard since ($lib/availability/steps-facts `heardRevision`,
 * which moves only with the video sources on). A page's warm effect
 * runs again on every redraw of what it reads, and a redraw is not a
 * reason to walk the video sources again: the viewer moving, the page
 * opened again, or the backend saying the sources keep something new,
 * is. The show's sweeps forget its failures with its warms, so a page
 * opened again, or a version or captions choice moved, warms afresh. A
 * warm aborted (swept, or taken over by a click) learned nothing and
 * is not held back; a click is never held back, as it does not come
 * through here. A failure said by the backend in the same breath as a
 * change it made itself (a walk that noted an episode missing) is told
 * apart by nothing here: the change reads as new, and the warm is
 * walked once more, after which that note keeps the sources it named
 * from being asked again.
 */
export function fireWarm(
	key: CacheKey,
	fire: FireFn,
	stand: string
): Promise<CreateSessionResponse> | null {
	const at = () => `${heardRevision()}|${stand}`;
	if (!entrySignal(key) && failedWarms.held(key, at())) return null;
	const promise = getOrFire(key, fire);
	const signal = entrySignal(key);
	promise.then(
		() => failedWarms.forget(key),
		() => {
			if (signal && !signal.aborted) failedWarms.failed(key, at());
		}
	);
	return promise;
}
