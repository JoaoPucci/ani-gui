/**
 * List-view availability gate. Reads the backend's cache via the
 * batch endpoint, drops cards we KNOW are unavailable in every audio
 * ($lib/availability/any-audio), and fires a background warm so the
 * next visit's cache is fuller. The caller never sees cards disappear
 * mid-session — filtering is a snapshot taken before render; warming
 * runs concurrent and silent.
 */

import { altTitlesFromKitsu, availabilityWarm, yearFromKitsuRef } from '$lib/api';
import type { KitsuAnimeRef, ReadOptions } from '$lib/api';
import { keptAudios, listVerdicts, nextAudio, type KnownAudios } from './any-audio';
import { warmLedger } from './warm-ledger';

/** Whether an `available: false` verdict counts against this card:
 *  the lists that leave shows out leave it out, and the ones that keep
 *  every card mark it "No video" ($lib/search/no-video). Only a
 *  FINISHED show missing from the provider is confidently gone; upcoming
 *  seasons exist on Kitsu before the provider catalogs them, and airing
 *  shows can lag the catalog the same way. Those stay visible so the
 *  user can open the page and plan them — the detail page's play
 *  surfaces gate themselves on availability + airing separately.
 *  Unknown status keeps the card: hide only on confident evidence. */
export function unavailableMayHide(status: string | null | undefined): boolean {
	return status === 'finished';
}

/** The shared drop-by-cache predicate all the variants filter with
 *  (including the render-then-prune one in progressive.ts). */
export function keepCard(cached: Record<string, boolean>, item: KitsuAnimeRef): boolean {
	return cached[item.id] !== false || !unavailableMayHide(item.status);
}

/** Filter `items` against the availability cache, then warm uncached
 *  entries in the background. Returns the filtered list immediately;
 *  the warm Promise is intentionally swallowed (fire-and-forget). */
export async function filterAvailable<T extends KitsuAnimeRef>(
	items: T[],
	opts: ReadOptions = {}
): Promise<T[]> {
	if (items.length === 0) return items;
	let known: KnownAudios;
	try {
		known = await keptAudios(
			items.map((i) => i.id),
			opts
		);
	} catch (e) {
		// The page that asked has gone: no list, filtered or not, and
		// nothing warmed for it.
		if (opts.signal?.aborted) throw e;
		// Cache fetch failed — render everything; lazy click path
		// still surfaces real errors.
		return items;
	}
	const cached = listVerdicts(
		items.map((i) => i.id),
		known
	);
	const filtered = items.filter((i) => keepCard(cached, i));
	warmUnknown(items, known);
	return filtered;
}

/** Fire-and-forget warm for each of `items` with no verdict, in the
 *  audio it is asked next ({@link nextAudio}): the subtitles, or the
 *  dub of a finished show known to have no subtitles. Skipping items whose
 *  verdict is already known keeps the queue short, and so does
 *  skipping the ones this session has already handed in, until a
 *  retry is due (see warm-ledger.ts). */
function warmUnknown(items: KitsuAnimeRef[], known: KnownAudios): void {
	const asked = items.flatMap((item) => {
		const mode = nextAudio(known.sub[item.id], known.dub[item.id], unavailableMayHide(item.status));
		return mode ? [{ item, mode, key: `${mode}:${item.id}` }] : [];
	});
	const now = Date.now();
	const due = new Set(warmLedger.take([...new Set(asked.map((a) => a.key))], now));
	const toWarm = asked
		.filter((a) => due.has(a.key))
		.map(({ item, mode }) => ({
			title: item.canonical_title,
			mode,
			alt_titles: altTitlesFromKitsu(item),
			episode_count: item.episode_count ?? undefined,
			year: yearFromKitsuRef(item) ?? undefined,
			kitsu_id: item.id,
			subtype: item.subtype ?? undefined,
			status: item.status ?? undefined
		}));
	if (toWarm.length > 0) {
		// A warm that never reached the backend is due again at once.
		void availabilityWarm(toWarm).catch(() => warmLedger.forget([...due], now));
	}
}

/** Cache-only variant: same drop-by-cache shape as {@link filterAvailable}
 *  but skips the fire-and-forget warm entirely. Use on surfaces that
 *  fire often — the topbar live-search, where every settled keystroke
 *  would otherwise enqueue redundant upstream probes for overlapping
 *  hits. The cache fills via other surfaces (home rows, detail page);
 *  the dropdown is just a quick-jump aid and doesn't need to actively
 *  prime the cache. */
export async function filterAvailableCacheOnly<T extends KitsuAnimeRef>(
	items: T[],
	opts: ReadOptions = {}
): Promise<T[]> {
	if (items.length === 0) return items;
	const ids = items.map((i) => i.id);
	let cached: Record<string, boolean>;
	try {
		cached = listVerdicts(ids, await keptAudios(ids, opts));
	} catch (e) {
		// The search that asked has moved on: no list for it.
		if (opts.signal?.aborted) throw e;
		// Cache fetch failed — render everything; lazy click path
		// still surfaces real errors.
		return items;
	}
	return items.filter((i) => keepCard(cached, i));
}
