/**
 * The search page's availability filter in the video sources' mode,
 * where no card leaves the list. Split from progressive.ts, which
 * holds the released filter and the probe pool both use, so each file
 * stays under the complexity ratchet's high-risk line.
 */

import { availabilitySeed } from '$lib/api';
import type { KitsuAnimeRef } from '$lib/api';
import { keptAudios, listVerdicts, type KnownAudios } from './any-audio';
import { probeScope } from './probe-scope';
import { probeInline, stillAsked } from './progressive';

/** The search page's filter in the video sources' mode: nothing
 *  leaves the list and nothing is held back. Every card is handed to
 *  `emit` once, at once, with the kept verdicts handed to `onVerdicts`
 *  before it. A show's verdict is whether any audio has it
 *  ($lib/availability/any-audio). Each show with none is then checked
 *  as a card is, in the list's order, and each verdict that lands is
 *  handed to `onVerdicts` and moves no card, a show with nothing left
 *  to ask ($lib/availability/progressive `stillAsked`) excepted. The
 *  backend is handed the shows checked first, in one seed ($lib/api
 *  `availabilitySeed`).
 *  Resolves once every check has settled. */
export async function filterAvailableInPlace<T extends KitsuAnimeRef>(
	items: T[],
	emit: (visible: T[]) => void,
	onVerdicts: (verdicts: Record<string, boolean>) => void,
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
	// A run that ended while the batch was read has nobody to show
	// the list to, and no verdict to hand over.
	if (run?.aborted) return;
	const cached = listVerdicts(ids, known);
	onVerdicts({ ...cached });
	emit(items);
	// A show with no verdict and nothing left to ask (one on air whose
	// subtitles are known missing) is neither seeded nor checked.
	const unknown = items.filter((i) => !(i.id in cached) && stillAsked(i, known));
	if (unknown.length === 0) return;
	// Taken once, when the page asks: every check this pool sends
	// belongs to the page that started it.
	const signal = run ?? probeScope.signal();
	// Each check reads, alone, which AniList media record its show's
	// MyAnimeList id: the backend is handed every unchecked card's show
	// first, to ask that of all of them together. Not waited on, and a
	// seed that fails leaves each check to ask on its own.
	void availabilitySeed(
		unknown.map((i) => i.id),
		{ signal }
	).catch(() => {});
	await probeInline(
		unknown,
		known,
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
