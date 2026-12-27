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
 */

import type { KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';
import { pickEpisode, pickInSeason, type RowTarget } from './row-target';
import { pageByNumber } from '$lib/detail/listed-reach';

export interface EpisodeReadDeps {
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
	/** The row is matched to `matchId` now (null: nothing). Matched to
	 *  another show than its card's episode was read for, what was read,
	 *  or is still out, is the former show's: none of it is taken, and the
	 *  page drops the details it holds. */
	leave: (entryId: string, matchId: string | null) => void;
}

/** Hand `eps`, Kitsu's page `page` of `kitsuId`, to the aired floor,
 *  unless it is of a list numbered on from an earlier season against
 *  `listCap`: dated, its rows say nothing of the episodes of their
 *  numbers ($lib/detail/listed-reach `pageByNumber`). */
export function noteByNumber(
	deps: Pick<EpisodeReadDeps, 'notePage'>,
	kitsuId: string,
	page: number,
	eps: KitsuEpisode[],
	listCap: number | null
): void {
	if (pageByNumber(page, eps, listCap) !== eps) return;
	deps.notePage?.(kitsuId, eps, page);
}

export function createEpisodeReads(deps: EpisodeReadDeps): EpisodeReads {
	const inFlight = new Map<string, { target: string; token: object }>();
	// The target each row's card shows, once its read settled: a refill
	// applies only to the card still showing its target.
	const shown = new Map<string, string>();
	// The show each card's episode was last read for.
	const showOf = new Map<string, string>();
	const place = (entryId: string, match: KitsuAnimeRef, t: RowTarget): void => {
		const { nextEpisode, kitsuPage, listCap, target } = t;
		// A list numbered on from an earlier season names no episode by
		// the number of a row of it.
		const pick = (eps: KitsuEpisode[]) =>
			pageByNumber(kitsuPage, eps, listCap) === eps
				? pickEpisode(eps, nextEpisode)
				: pickInSeason(eps, nextEpisode);
		if (inFlight.get(entryId)?.target === target) return;
		const token = {};
		inFlight.set(entryId, { target, token });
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
			const ep = pick(eps);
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
				deps.setEpisode(entryId, null, nextEpisode);
				return;
			}
			await settleOnThrow('continue watching: a card episode could not be shown', () => {
				if (inFlight.get(entryId)?.token !== token) return;
				settle();
				shown.set(entryId, target);
				deps.setEpisode(entryId, pick(eps), nextEpisode);
			});
			// The page's dated episodes are evidence of what has aired
			// whichever card asked for it.
			noteByNumber(deps, match.id, kitsuPage, eps, listCap);
		});
	};
	return {
		place,
		current: (entryId) => inFlight.get(entryId)?.target ?? shown.get(entryId),
		leave: (entryId, matchId) => {
			if (!showOf.has(entryId) || showOf.get(entryId) === matchId) return;
			showOf.delete(entryId);
			inFlight.delete(entryId);
			shown.delete(entryId);
			deps.forgetEpisode?.(entryId);
		}
	};
}
