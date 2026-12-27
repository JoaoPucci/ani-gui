/**
 * Render-then-prune availability gate for search. Split from
 * filter.ts: the probe pool plus deadline bookkeeping put the
 * combined file over the complexity ratchet's high-risk line,
 * and the two files serve different surfaces anyway — filter.ts
 * gates the passive list views, this module gates the one page
 * where the user is actively waiting on results.
 */

import { altTitlesFromKitsu, checkAvailability, yearFromKitsuRef } from '$lib/api';
import type { KitsuAnimeRef } from '$lib/api';
import { anyAudio, keptAudios, listVerdicts, nextAudio, type KnownAudios } from './any-audio';
import { keepCard, unavailableMayHide } from './filter';
import { probeScope } from './probe-scope';
import { availabilityVerdict, refusedByName } from './verdict';

/** Inline probe pool: drains `uncached` with capped concurrency,
 *  asking each show's audios in turn ($lib/availability/any-audio
 *  `nextAudio`: the subtitles, then the dub only once the subtitles
 *  are known to be missing, of a finished show, the one show a dub
 *  answer can change the card of), writing what each audio answered into
 *  `known` and the show's list verdict into `cached` once it has one.
 *  `onVerdict` fires after every show settles, success or failure.
 *  `asCard` asks each as a card's check rather than one a viewer waits
 *  on. */
export async function probeInline<T extends KitsuAnimeRef>(
	uncached: T[],
	known: KnownAudios,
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
			await probeShow(item, known, signal, asCard);
			const verdict = anyAudio(known.sub[item.id], known.dub[item.id]);
			if (verdict !== undefined) cached[item.id] = verdict;
			onVerdict?.();
		}
	});
	await Promise.all(workers);
}

/** Whether `item` has an audio left to ask: the next audio
 *  {@link probeShow} would ask, the dub only of a finished show. */
export function stillAsked(item: KitsuAnimeRef, known: KnownAudios): boolean {
	return (
		nextAudio(known.sub[item.id], known.dub[item.id], unavailableMayHide(item.status)) !== null
	);
}

/** Ask `item`'s audios in turn until it has a verdict, one answers
 *  nothing, or the page is left. */
async function probeShow(
	item: KitsuAnimeRef,
	known: KnownAudios,
	signal: AbortSignal,
	asCard: boolean
): Promise<void> {
	const dubMatters = unavailableMayHide(item.status);
	for (
		let mode = nextAudio(known.sub[item.id], known.dub[item.id], dubMatters);
		mode !== null && !signal.aborted;
		mode = nextAudio(known.sub[item.id], known.dub[item.id], dubMatters)
	) {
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
			// probe, it leaves the card, remembers nothing and asks
			// no other audio; a refusal by name is the verdict that
			// the catalogue does not carry the show in that audio,
			// recorded as `false`. It is recorded for the other audio
			// too, which is then not asked: the released probe picks the
			// show by name before it reads any audio, so it would refuse
			// the dub as well. A card's check never answers a refusal
			// (`offer::card::told`).
			const verdict = availabilityVerdict(r);
			if (verdict === null) return;
			known[mode][item.id] = verdict;
			if (refusedByName(r)) known.sub[item.id] = known.dub[item.id] = false;
		} catch {
			// Probe failed — leave unset so we render the card
			// (lazy click path will surface the real error).
			return;
		}
	}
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
	let known: KnownAudios;
	try {
		known = await keptAudios(ids, { signal: run });
	} catch {
		// A run that ended has nobody to show the list to.
		if (!run?.aborted) emit(items);
		return;
	}
	const cached = listVerdicts(ids, known);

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
	await probeInline(uncached, known, cached, concurrency, signal, () => {
		if (deadlinePassed) emitIfChanged();
	});
	clearTimeout(deadline);
	emitIfChanged();
}
