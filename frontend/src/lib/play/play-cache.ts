import type { CreateSessionResponse, PlayProgress, VersionKind } from '$lib/api';
import { resetPrefetchSlotsForTests, withSlot } from './prefetch-slots';
import { sweepShow } from './play-cache-sweep';
import { FailedWarms } from './failed-warms';
import { heardRevision } from '$lib/availability/steps-facts';

/**
 * In-flight + result cache for `play()` calls. Backs the prefetch
 * path on the detail / player pages: when the page mounts we fire
 * a play() request for the likely-next episode and store the promise
 * here; when the user later clicks, we return the same promise (or
 * its resolved value) instead of starting a fresh resolve.
 *
 * The cache also tracks **progress subscribers**. The prefetch passes
 * `playStream`'s SSE events into the entry; a later click that races
 * an in-flight prefetch can subscribe via `getOrFire`'s `onProgress`
 * argument and receive the remaining events as resolution runs. The
 * latest event is replayed to new subscribers so they see what's
 * already happened (e.g. `youtube ✓`) and not just future events.
 *
 * The cache lives only for the renderer process — backing storage
 * for the resolution itself is the backend's SessionTable, which has
 * its own 4 h TTL. Navigating away from a show calls `clearForShow`
 * to release entries.
 */

/** Opaque cache key. Constructed via {@link makeKey}. */
export type CacheKey = string & { readonly __brand: 'PlayCacheKey' };

/**
 * Build a stable, deterministic key from the axes that decide
 * whether two `play()` requests would resolve to the same session.
 * The mode matters because the backend resolves a different embed URL
 * for each — the quality does not, since every play gets the master;
 * the version because each version of a show is
 * its own listing, so a session warmed for one must never answer a
 * request naming another — or naming none. The captions choice because
 * the backend keeps the subtitle tracks a listing past its cap has room
 * for by it, so a session cut for one need not carry the language
 * another names.
 */
export function makeKey(
	showId: string,
	episode: number,
	mode: string,
	version?: VersionKind,
	guessRow?: string,
	caption?: string,
	cardRow?: string,
	place?: number
): CacheKey {
	// A guessed card's plays ask whether they landed on that card's own
	// listing, and a card's play no guess opened whether it keeps the
	// line's show (`line_kept`): a session fired by any other caller never
	// answered that for this row. The rows and the captions choice go
	// before the version, which stays the key's last axis
	// (clearBackgroundForOtherVersions).
	const axes: string[] = [showId, String(episode), mode];
	if (guessRow) axes.push(`guess=${encodeURIComponent(guessRow)}`);
	if (cardRow) axes.push(`card=${encodeURIComponent(cardRow)}`);
	if (caption) axes.push(`cc=${encodeURIComponent(caption)}`);
	// A play asked for a place in a later episode may be answered with
	// that episode instead ($lib/play/opened-inside): a session fired
	// for the episode alone never was.
	if (place !== undefined) axes.push(`place=${place}`);
	axes.push(version ?? '');
	return axes.join('|') as CacheKey;
}

interface CacheEntry {
	promise: Promise<CreateSessionResponse>;
	/** Most recent progress event received from `fire`'s emit. Replayed
	 *  to new subscribers so a late `getOrFire` call sees `youtube ✓`
	 *  even if it joined after that event already streamed. */
	latestProgress: PlayProgress | null;
	/** Active progress callbacks. The producer's emit fan-outs to all
	 *  members. Subscribers add themselves on getOrFire and stay
	 *  attached until the entry is evicted. */
	subscribers: Set<(p: PlayProgress) => void>;
	/** Swap the stored producer for a foreground one, if the fire
	 *  hasn't started yet. A detail-page warm registers entries with
	 *  a prefetch:true closure; a click attaching before it starts
	 *  must run its own foreground closure instead, or the request
	 *  keeps Background priority and the backend's scraper gate can
	 *  refuse the user's play. No-op once the fire is running. */
	promote?: (fire: FireFn) => void;
	/** True while the entry's request still runs the closure it was
	 *  created with by a background caller (prefetch). Cleared when a
	 *  promotion swaps in a foreground closure pre-start, or when the
	 *  promise fulfills — a resolved prefetch is a plain cache hit.
	 *  Drives the click-side bypass: a foreground caller attaching to
	 *  a started background entry aborts it and refires with its own
	 *  Interactive closure instead of waiting behind the backend
	 *  gate's Background pacing. */
	createdInBackground?: boolean;
	/** Whether the underlying fire has begun (withSlot released it). */
	hasStarted?: () => boolean;
	/** When the entry is still waiting for a slot in `withSlot`'s queue,
	 *  this is the resolver that, when called, lets it run. A click
	 *  (priority subscriber) calls this to cut the queue rather than
	 *  sit on a Lottie while the backend warms unrelated episodes, and
	 *  so does `getOrFireNow` for a warm a click waits on. A no-op once
	 *  the slot is acquired and `fire` actually starts. */
	startNow?: () => void;
	/** Drives cancellation when the user navigates away mid-resolve
	 *  (clearForShow aborts; playStream's listener closes the
	 *  EventSource and rejects). One controller per entry — getOrFire's
	 *  `fire` argument receives the signal as its second parameter. */
	abortController: AbortController;
}

const cached = new Map<CacheKey, CacheEntry>();
/** The page warms that failed, held back from a page's redraws
 *  ({@link fireWarm}). */
const failedWarms = new FailedWarms<CacheKey>();

/**
 * Look up an existing entry for `key` or fire a fresh one. Repeated
 * calls share the in-flight promise; once resolved, the value sticks
 * so a later call is instant.
 *
 * Progress events from the underlying stream are broadcast to every
 * caller that passed an `onProgress` callback for this key, in arrival
 * order. Late subscribers are replayed the most recent event so the
 * UI shows current state (`youtube ✓`) instead of waiting for the
 * next one.
 *
 * Failures drop the entry so a retry can fire fresh — a transient
 * upstream 403 / timeout shouldn't permanently mask the show.
 *
 * @param fire   Producer. Called only on the first hit for `key`.
 *               Receives an `emit` function that should be invoked
 *               with each progress event the resolution surfaces.
 * @param onProgress Optional consumer. Subscribes to progress
 *               events from the underlying stream — including a
 *               replay of the most recent event when this call
 *               attaches mid-flight.
 */
type FireFn = (
	emit: (p: PlayProgress) => void,
	signal: AbortSignal
) => Promise<CreateSessionResponse>;

export function getOrFire(
	key: CacheKey,
	fire: FireFn,
	onProgress?: (p: PlayProgress) => void
): Promise<CreateSessionResponse> {
	let entry = cached.get(key);
	if (!entry) {
		const subscribers = new Set<(p: PlayProgress) => void>();
		const abortController = new AbortController();
		const newEntry: CacheEntry = {
			promise: Promise.resolve({} as CreateSessionResponse), // placeholder, replaced below
			latestProgress: null,
			subscribers,
			abortController
		};
		const emit = (p: PlayProgress) => {
			newEntry.latestProgress = p;
			for (const s of subscribers) s(p);
		};
		const fireRef = { current: fire };
		// An entry cleared while it waited for its slot leaves the queue
		// and never fires; one cleared after its slot was granted, before
		// it started, rejects as its aborted stream would have.
		const slot = withSlot(
			() =>
				abortController.signal.aborted
					? Promise.reject(new Error('playStream: aborted'))
					: fireRef.current(emit, abortController.signal),
			abortController.signal
		);
		newEntry.promise = slot.promise;
		newEntry.startNow = slot.startNow;
		newEntry.hasStarted = slot.hasStarted;
		newEntry.createdInBackground = !onProgress;
		newEntry.promote = (f) => {
			if (!slot.hasStarted()) {
				fireRef.current = f;
				newEntry.createdInBackground = false;
			}
		};
		cached.set(key, newEntry);
		newEntry.promise.then(
			() => {
				// A fulfilled prefetch is a plain cache hit from here on
				// — later clicks reuse the session, never refire past it.
				newEntry.createdInBackground = false;
			},
			() => {
				// Only drop if this is still the current entry — a race
				// where the same key was re-fired after rejection should
				// leave the newer attempt in place.
				if (cached.get(key) === newEntry) cached.delete(key);
			}
		);
		entry = newEntry;
	}
	if (onProgress) {
		// The fire already started with the background closure — its
		// request may be sleeping behind the backend gate's Background
		// pacing, or heading into a refusal a click must never see.
		// Either way the click doesn't wait on it: abort the shared
		// request (keeping it running would double the provider traffic
		// for the same episode) and fire fresh with the click's own
		// Interactive closure. Fulfilled entries never get here —
		// reuse is the point of warming.
		if (entry.createdInBackground && entry.hasStarted?.()) {
			entry.abortController.abort();
			cached.delete(key);
			return getOrFire(key, fire, onProgress);
		}
		entry.subscribers.add(onProgress);
		// Replay the most recent event so a late subscriber sees the
		// state the rest of the band is already in.
		if (entry.latestProgress) onProgress(entry.latestProgress);
		// Foreground click: swap in the click's own closure (so the
		// request runs with Interactive priority at the gate) before
		// cutting the queue. Both are no-ops once already running.
		entry.promote?.(fire);
		entry.startNow?.();
	}
	return entry.promise;
}

/**
 * A page's background warm of `key`, asked from `stand`, the place the
 * viewer stands on the page that asks it: {@link getOrFire} as a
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
	if (!cached.has(key) && failedWarms.held(key, at())) return null;
	const promise = getOrFire(key, fire);
	const entry = cached.get(key);
	promise.then(
		() => failedWarms.forget(key),
		() => {
			if (entry && !entry.abortController.signal.aborted) failedWarms.failed(key, at());
		}
	);
	return promise;
}

/**
 * {@link getOrFire} for a background caller that must not wait behind
 * the prefetch cap: the entry is a background one — a click attaching
 * while it runs still aborts it and fires its own Interactive request —
 * but it starts now, past the queue, as a click's would. For a warm a
 * click waits on.
 */
export function getOrFireNow(key: CacheKey, fire: FireFn): Promise<CreateSessionResponse> {
	const promise = getOrFire(key, fire);
	cached.get(key)?.startNow?.();
	return promise;
}

/**
 * Drop every cache entry for the given show and abort any in-flight
 * fires. Called on detail-page / player-page unmount so prefetched-
 * but-unused sessions don't keep streaming SSE events into the void
 * (and don't keep the resolver holding provider rate-limit slots) while
 * the user is on a different page.
 *
 * The abort propagates through `fire`'s signal argument — playStream
 * closes its EventSource and rejects with an "aborted" error. Cache
 * entries are deleted regardless of fire state, so a future click on
 * the same key fires fresh.
 */
export function clearForShow(showId: string): void {
	sweepShow(cached, showId, () => true);
	failedWarms.sweep(showId, () => true);
}

/**
 * Drop the background entries for the given show — the warms nobody
 * is waiting on — and abort their fires, leaving any a click owns.
 * For a page that stays mounted while it moves to another show.
 */
export function clearBackgroundForShow(showId: string): void {
	sweepShow(cached, showId, (_key, entry) => entry.createdInBackground === true);
	// Every failure held back is a warm's.
	failedWarms.sweep(showId, () => true);
}

/**
 * Drop the given show's background entries for every version but
 * `version` — no version being the default copy's — and abort their
 * fires, leaving any a click owns. For a page whose version choice
 * moved: the other versions' warms are for listings nobody will play.
 */
export function clearBackgroundForOtherVersions(
	showId: string,
	version: VersionKind | undefined
): void {
	// The version is the key's last axis (`makeKey`).
	const chosen = `|${version ?? ''}`;
	sweepShow(
		cached,
		showId,
		(key, entry) => entry.createdInBackground === true && !key.endsWith(chosen)
	);
	failedWarms.sweep(showId, (key) => !key.endsWith(chosen));
}

/** Test seam: wipe the whole cache between vitest cases, including
 *  the withSlot semaphore ($lib/play/prefetch-slots). Without resetting it,
 *  state from a prior test where saturated fires never resolved
 *  would leak — the next test's fire would queue forever. Each
 *  entry's controller is also aborted to release any awaits. */
export function __resetPlayCacheForTests(): void {
	for (const entry of cached.values()) entry.abortController.abort();
	cached.clear();
	failedWarms.clear();
	resetPrefetchSlotsForTests();
}
