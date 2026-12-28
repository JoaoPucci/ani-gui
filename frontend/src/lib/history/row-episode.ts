/**
 * The episode a Continue card's details are read for ($lib/history/row-ready):
 * one read per card at a time, the latest target's.
 *
 * A row is fired more than once (at match release, when the probe
 * refines the cap, when its row is read again, when a click learns a
 * cap) and retargeted when what its cap reads changes. Each fire that
 * names a NEW target starts a read, and the latest wins: a stale
 * earlier read resolving after a newer one must not overwrite its
 * episode.
 *
 * A fire that names the SAME target as the read already out shares it
 * instead. That case is the common one (a later fire usually names
 * the episode the card already offers), so restarting there would
 * double the cold-cache episode traffic for most Continue rows, and
 * would hand the row's outcome to the newer read: if it failed while
 * the original succeeded, the failure would write null and discard
 * the good answer as stale.
 *
 * The entry is dropped once its read settles, so this shares work
 * that is out without becoming a cache: a later fire for the same
 * target reads again.
 *
 * A card names its episode by the count it last asked with (`hear`,
 * handed as it asks, the `RowTarget.listCap` of its latest ask), which
 * tells a list numbered on from an earlier season. A count that comes or
 * changes while the card's read is out reaches what the card names,
 * since nothing is named yet. Once the
 * card shows its episode's details, it is drawn: a read of the same
 * episode again names it by the count it was named by, so a count that
 * comes later changes nothing the card shows.
 *
 * With no count, a page that may be numbered on names no row: its
 * numbers may be the earlier season's. The card waits for the count
 * then ($lib/history/held-reads), and names no row if its wait ends
 * with none.
 */

import type { KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';
import { pickEpisode, pickInSeason, type RowTarget } from './row-target';
import { byNumberWithoutCount, pageByNumber } from '$lib/detail/listed-reach';
import { createHeldReads, type HeldReadDeps } from './held-reads';

export interface EpisodeReadDeps extends HeldReadDeps {
	fetchKitsuEpisodes: (
		kitsuId: string,
		page: number,
		opts?: { onRefill?: (eps: KitsuEpisode[]) => void; signal?: AbortSignal }
	) => Promise<KitsuEpisode[]>;
	signal?: AbortSignal;
	fillThumbnail?: (
		entryId: string,
		episodeId: string,
		thumbnail: { original: string | null }
	) => void;
	setEpisode: (entryId: string, episode: KitsuEpisode | null, forEpisode: number) => void;
	forgetEpisode?: (entryId: string) => void;
	notePage?: (kitsuId: string, eps: KitsuEpisode[], page: number) => void;
}

export interface EpisodeReads {
	/** Read the card's episode, unless that read is already out. */
	place: (entryId: string, match: KitsuAnimeRef, t: RowTarget) => void;
	/** The target the card's read is out for, else the one it shows. */
	current: (entryId: string) => string | undefined;
	/** The card asks for `kitsuId` with `listCap` now: its read still out
	 *  names the episode by it when it lands, unless it is none. Handed as
	 *  the card asks, before the backend answers where it goes. A count
	 *  is the show's it was asked for: another show starts with none. */
	hear: (entryId: string, kitsuId: string, listCap: number | null) => void;
	/** The row is matched to `matchId` now (null: nothing). Matched to
	 *  another show than its card's episode was read for, what was read,
	 *  or is still out, is the former show's: none of it is taken, and the
	 *  page drops the details it holds. */
	leave: (entryId: string, matchId: string | null) => void;
}

/** The episode a card shows for `n` among `eps`, Kitsu's page `page`,
 *  read against `listCap`: a list numbered on from an earlier season
 *  names no episode by the number of a row of it
 *  ($lib/detail/listed-reach `pageByNumber`). With no count, a page that
 *  may be so numbered names none at all
 *  ($lib/detail/listed-reach `byNumberWithoutCount`). */
export function pickOnPage(
	eps: KitsuEpisode[],
	n: number,
	page: number,
	listCap: number | null
): KitsuEpisode | null {
	if (listCap === null && !byNumberWithoutCount(page, eps)) return null;
	return pageByNumber(page, eps, listCap) === eps ? pickEpisode(eps, n) : pickInSeason(eps, n);
}

/** A card's read that is out: the count it will name the episode by
 *  when it lands, which follows the card's latest count unless the card
 *  already names this episode (`named`). */
interface Out {
	target: string;
	token: object;
	listCap: number | null;
	named: boolean;
}

export function createEpisodeReads(deps: EpisodeReadDeps): EpisodeReads {
	const inFlight = new Map<string, Out>();
	// The last count each card was handed, with the show it was asked
	// for: a fire that hands none leaves it standing, as the floor does,
	// and one for another show drops it.
	const known = new Map<string, { kitsuId: string; count: number }>();
	// The cards whose page is in, held for the count ($lib/history/held-reads).
	const held = createHeldReads(deps);
	const hear = (entryId: string, kitsuId: string, listCap: number | null): void => {
		if (known.get(entryId)?.kitsuId !== kitsuId) known.delete(entryId);
		if (listCap === null) return;
		known.set(entryId, { kitsuId, count: listCap });
		const out = inFlight.get(entryId);
		if (out && !out.named) out.listCap = listCap;
		held.heard(entryId, kitsuId, listCap);
	};
	const knownFor = (entryId: string, kitsuId: string): number | null => {
		const k = known.get(entryId);
		return k?.kitsuId === kitsuId ? k.count : null;
	};
	// The target each row's card shows, once its read settled: a refill
	// applies only to the card still showing its target.
	const shown = new Map<string, string>();
	// The count each card named the episode it shows by: a read of the
	// same episode again names it by the same count, so a drawn card
	// keeps what it names whatever count comes after.
	const namedBy = new Map<string, number | null>();
	// The show each card's episode was last read for.
	const showOf = new Map<string, string>();
	const place = (entryId: string, match: KitsuAnimeRef, t: RowTarget): void => {
		const { nextEpisode, kitsuPage, target } = t;
		const pick = (eps: KitsuEpisode[], listCap: number | null) =>
			pickOnPage(eps, nextEpisode, kitsuPage, listCap);
		// Shared while out, and named by the count as it stands when it
		// lands. That count is the one the card last asked with (`hear`),
		// not `t`'s: an earlier ask answered after a later one carries an
		// older count.
		if (inFlight.get(entryId)?.target === target || held.target(entryId) === target) return;
		held.drop(entryId);
		const token = {};
		const named = shown.get(entryId) === target && namedBy.has(entryId);
		const listCap = named ? (namedBy.get(entryId) ?? null) : knownFor(entryId, match.id);
		const entry: Out = { target, token, listCap, named };
		inFlight.set(entryId, entry);
		showOf.set(entryId, match.id);
		// A settled read clears its own entry, but only while it is
		// still the current one: a superseded read leaves the newer
		// entry alone.
		const settle = () => {
			if (inFlight.get(entryId)?.token === token) inFlight.delete(entryId);
		};
		// A thumbnail AniList's pacing held back lands later: the card
		// takes it while it still shows this episode and no newer
		// read has replaced it.
		const onRefill = (eps: KitsuEpisode[]) => {
			if (shown.get(entryId) !== target || inFlight.has(entryId)) return;
			const ep = pick(eps, namedBy.get(entryId) ?? null);
			if (ep?.thumbnail?.original) deps.fillThumbnail?.(entryId, ep.id, ep.thumbnail);
		};
		// Nobody holds the read: a step that throws as it lands or fails is
		// logged. Showing the card's episode and noting the page's aired
		// episodes are guarded apart, so neither costs the other.
		void settleOnThrow('continue watching: a card episode could not be read', async () => {
			let eps: KitsuEpisode[];
			try {
				eps = await deps.fetchKitsuEpisodes(match.id, kitsuPage, { onRefill, signal: deps.signal });
			} catch {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.delete(entryId);
				namedBy.delete(entryId);
				deps.setEpisode(entryId, null, nextEpisode);
				return;
			}
			await settleOnThrow('continue watching: a card episode could not be shown', () => {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				const show = (listCap: number | null) => {
					shown.set(entryId, target);
					namedBy.set(entryId, listCap);
					deps.setEpisode(entryId, pick(eps, listCap), nextEpisode);
				};
				// Read with no count, a page that may be numbered on waits
				// for it; one drawn already names by the count it was named by.
				if (entry.listCap !== null || entry.named || byNumberWithoutCount(kitsuPage, eps))
					return show(entry.listCap);
				held.hold(entryId, {
					target,
					kitsuId: match.id,
					name: (listCap) => show(listCap ?? knownFor(entryId, match.id))
				});
			});
			// The page's dated episodes are evidence of what has aired
			// whichever card asked for it; the floor reads them against the
			// count ($lib/history/continue-airing.svelte).
			deps.notePage?.(match.id, eps, kitsuPage);
		});
	};
	return {
		place,
		current: (entryId) =>
			inFlight.get(entryId)?.target ?? held.target(entryId) ?? shown.get(entryId),
		hear,
		leave: (entryId, matchId) => {
			if (!showOf.has(entryId) || showOf.get(entryId) === matchId) return;
			showOf.delete(entryId);
			inFlight.delete(entryId);
			held.drop(entryId);
			shown.delete(entryId);
			namedBy.delete(entryId);
			known.delete(entryId);
			deps.forgetEpisode?.(entryId);
		}
	};
}
