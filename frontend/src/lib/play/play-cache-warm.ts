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
 * through here.
 *
 * A failure is held at the count heard when it fails, not when it was
 * fired: a change heard while the walk ran does not walk it again. That
 * keeps a walk's own write from asking for it once more when the count
 * it moves arrives before the failure; one arriving after (a walk that
 * found an episode missing for the first time notes it, which moves the
 * count) lets the page's next run walk it once more, and the note
 * written again then, while it still stands, moves nothing (backend `steps_read_moved`), so it is
 * held after that.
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
