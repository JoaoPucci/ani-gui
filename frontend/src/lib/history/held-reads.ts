/**
 * The Continue cards whose episode page is in but cannot be read yet
 * ($lib/history/row-episode): a page of Kitsu's list that may be
 * numbered on from an earlier season, read with no count. Its rows'
 * numbers may be the earlier season's, so which row is the card's
 * episode turns on the count, as the episode of a card that waits for
 * its check does ($lib/history/card-gate). The card names none until
 * the count comes (`heard`), or its wait for it ends (`countWait`, the
 * row's check landed or given up, $lib/history/checked-rows.svelte
 * `when`): it then names its episode by the count it has, or with none,
 * no row. While a card is held it draws nothing (`holding`): what it
 * would draw is not known yet.
 */

import type { KitsuEpisode } from '$lib/api';
import type { ListedRow } from '$lib/detail/listed-episodes';
import { byNumberWithoutCount } from '$lib/detail/listed-reach';

/** Whether a card's read of Kitsu's page `page`, landed with `rows`,
 *  waits for the count: read with none (`listCap`), for an episode the
 *  card does not show yet (`named`), on a page that may be numbered on. */
export function waitsForCount(
	read: { listCap: number | null; named: boolean },
	page: number,
	rows: readonly ListedRow[]
): boolean {
	return read.listCap === null && !read.named && !byNumberWithoutCount(page, rows);
}

/** A card's page held for its count. */
export interface HeldRead {
	/** The request key the card's episode and its page make. */
	target: string;
	/** The show the page is of: a count of another show tells nothing. */
	kitsuId: string;
	/** The page's rows, as read or as refilled since. */
	rows: KitsuEpisode[];
	/** Name the card's episode among `rows` by `listCap` (null: the count
	 *  the card has, if any). */
	name: (listCap: number | null, rows: KitsuEpisode[]) => void;
}

export interface HeldReadDeps {
	/** Settles once the card's wait for its count is over: its check
	 *  landed, its count with it if it found one, or was given up.
	 *  Omitted, a card waits for nothing, and names its episode with the
	 *  count it has. */
	countWait?: (entryId: string) => Promise<void>;
	/** The card `entryId` is held (`true`), or no longer (`false`). */
	holding?: (entryId: string, held: boolean) => void;
}

export function createHeldReads(deps: HeldReadDeps) {
	const held = new Map<string, HeldRead>();
	const drop = (entryId: string): void => {
		if (held.delete(entryId)) deps.holding?.(entryId, false);
	};
	const release = (entryId: string, h: HeldRead, listCap: number | null): void => {
		if (held.get(entryId) !== h) return;
		drop(entryId);
		try {
			h.name(listCap, h.rows);
		} catch (thrown) {
			console.error('continue watching: a held card episode could not be shown', thrown);
		}
	};
	return {
		/** Hold the card `entryId`'s page, `h`, until its count comes or
		 *  its wait ends. Without a wait, it is named at once. */
		hold(entryId: string, h: HeldRead): void {
			const wait = deps.countWait;
			if (!wait) return h.name(null, h.rows);
			drop(entryId);
			held.set(entryId, h);
			deps.holding?.(entryId, true);
			void wait(entryId).then(() => release(entryId, h, null));
		},
		/** The count `listCap` of `kitsuId` came for the card `entryId`. */
		heard(entryId: string, kitsuId: string, listCap: number): void {
			const h = held.get(entryId);
			if (h?.kitsuId === kitsuId) release(entryId, h, listCap);
		},
		/** The rows of `target`'s page refilled (a still AniList held back
		 *  landing): whether the card `entryId` is held on it, and takes
		 *  them for when it is named. */
		refill(entryId: string, target: string, rows: KitsuEpisode[]): boolean {
			const h = held.get(entryId);
			if (h?.target !== target) return false;
			h.rows = rows;
			return true;
		},
		/** The target the card `entryId` is held on, if it is. */
		target: (entryId: string): string | undefined => held.get(entryId)?.target,
		/** The card `entryId` is held no more: its page is not named. */
		drop
	};
}
