/**
 * Render-then-prune availability gate for search. Split from
 * filter.ts: the probe pool plus deadline bookkeeping put the
 * combined file over the complexity ratchet's high-risk line,
 * and the two files serve different surfaces anyway — filter.ts
 * gates the passive list views, this module gates the one page
 * where the user is actively waiting on results.
 */

import {
	altTitlesFromKitsu,
	availabilityBatch,
	checkAvailability,
	yearFromKitsuRef
} from '$lib/api';
import type { KitsuAnimeRef } from '$lib/api';
import { keepCard } from './filter';
import { probeScope } from './probe-scope';
import { availabilityVerdict } from './verdict';

/** Inline probe pool: drains `uncached` with capped concurrency,
 *  writing each verdict into `cached`. `onVerdict` fires after
 *  every settled probe, success or failure. `asCard` asks each as a
 *  card's check rather than one a viewer waits on. */
async function probeInline<T extends KitsuAnimeRef>(
	uncached: T[],
	mode: 'sub' | 'dub',
	cached: Record<string, boolean>,
	concurrency: number,
	signal: AbortSignal,
	onVerdict?: () => void,
	asCard = false
): Promise<void> {
	const queue = uncached.slice();
	const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
		// A page left is a pool done: what is in flight is aborted by
		// the scope, and nothing more is asked.
		while (queue.length > 0 && !signal.aborted) {
			const item = queue.shift();
			if (!item) break;
			try {
				const r = await checkAvailability(
					{
						title: item.canonical_title,
						mode,
						alt_titles: altTitlesFromKitsu(item),
						episode_count: item.episode_count ?? undefined,
						year: yearFromKitsuRef(item) ?? undefined,
						kitsu_id: item.id,
						subtype: item.subtype ?? undefined,
						status: item.status ?? undefined,
						// Interactive, unlike the rail fills: the user is
						// actively waiting on these results, and the gate's
						// paced background slots would turn a cold ~20-hit
						// search into a ~20-second wait. In the video
						// sources' mode the page waits on nothing, and the
						// check is a card's: the backend asks each source at
						// its pace for cards.
						...(asCard ? { background: true } : {})
					},
					{ signal }
				);
				// An unsettled answer established nothing — its
				// `available: false` is no verdict — so, like a failed
				// probe, it leaves the card and remembers nothing; a
				// refusal by name is the verdict that the catalogue
				// does not carry the show, recorded as `false` — which
				// prunes a finished show's card and, by `keepCard`'s
				// status rule, leaves every other status's, as for any
				// show not listed yet.
				const verdict = availabilityVerdict(r);
				if (verdict !== null) cached[item.id] = verdict;
			} catch {
				// Probe failed — leave unset so we render the card
				// (lazy click path will surface the real error).
			}
			onVerdict?.();
		}
	});
	await Promise.all(workers);
}

/** Render-then-prune variant for search. Probes uncached items
 *  inline, but the caller renders through `emit` instead of a
 *  return value: if every verdict settles within `graceMs` the
 *  page gets a single flicker-free render with no known-unavailable
 *  card in it; otherwise it renders at the deadline with unknown
 *  verdicts still visible, and each late negative prunes its card.
 *  The tradeoff is deliberate — a throttled upstream once held ~20
 *  ready cards hostage for 45 seconds behind one hung probe, and a
 *  card that vanishes a beat later beats a page that never appears.
 *  Resolves once every probe has settled. */
export async function filterAvailableProgressive<T extends KitsuAnimeRef>(
	items: T[],
	mode: 'sub' | 'dub',
	emit: (visible: T[]) => void,
	graceMs = 2000,
	concurrency = 4,
	run?: AbortSignal
): Promise<void> {
	if (items.length === 0) {
		emit(items);
		return;
	}
	const ids = items.map((i) => i.id);
	let cached: Record<string, boolean> = {};
	try {
		const r = await availabilityBatch(ids, mode, { signal: run });
		cached = r.cached;
	} catch {
		// A run that ended has nobody to show the list to.
		if (!run?.aborted) emit(items);
		return;
	}

	// Emits are pure prunes: a card only ever leaves the list (an
	// unknown verdict keeps it, a late `true` changes nothing), so a
	// length comparison is enough to skip no-op re-renders.
	let lastLength = -1;
	const emitIfChanged = () => {
		const visible = items.filter((i) => keepCard(cached, i));
		if (visible.length === lastLength) return;
		lastLength = visible.length;
		emit(visible);
	};

	const uncached = items.filter((i) => !(i.id in cached));
	if (uncached.length === 0) {
		emitIfChanged();
		return;
	}

	let deadlinePassed = false;
	const deadline = setTimeout(() => {
		deadlinePassed = true;
		emitIfChanged();
	}, graceMs);
	// Taken once, when the page asks: every probe this pool sends
	// belongs to the page that started it.
	const signal = run ?? probeScope.signal();
	await probeInline(uncached, mode, cached, concurrency, signal, () => {
		if (deadlinePassed) emitIfChanged();
	});
	clearTimeout(deadline);
	emitIfChanged();
}

/** The search page's filter in the video sources' mode: nothing
 *  leaves the list and nothing is held back. Every card is handed to
 *  `emit` once, at once, with the kept verdicts handed to `onVerdicts`
 *  before it; each show with none is then checked as a card is, in
 *  the list's order, and each verdict that lands is handed to
 *  `onVerdicts` and moves no card. Resolves once every check has
 *  settled. */
export async function filterAvailableInPlace<T extends KitsuAnimeRef>(
	items: T[],
	mode: 'sub' | 'dub',
	emit: (visible: T[]) => void,
	onVerdicts: (verdicts: Record<string, boolean>) => void,
	concurrency = 4,
	run?: AbortSignal
): Promise<void> {
	if (items.length === 0) {
		emit(items);
		return;
	}
	let cached: Record<string, boolean> = {};
	try {
		const r = await availabilityBatch(
			items.map((i) => i.id),
			mode,
			{ signal: run }
		);
		cached = r.cached;
	} catch {
		// A run that ended has nobody to show the list to.
		if (!run?.aborted) emit(items);
		return;
	}
	// A run that ended while the batch was read has nobody to show
	// the list to, and no verdict to hand over.
	if (run?.aborted) return;
	onVerdicts({ ...cached });
	emit(items);
	const unknown = items.filter((i) => !(i.id in cached));
	if (unknown.length === 0) return;
	// Taken once, when the page asks: every check this pool sends
	// belongs to the page that started it.
	const signal = run ?? probeScope.signal();
	await probeInline(
		unknown,
		mode,
		cached,
		concurrency,
		signal,
		// A pool whose run has ended has nobody to hand a verdict to.
		() => {
			if (!signal.aborted) onVerdicts({ ...cached });
		},
		true
	);
}
