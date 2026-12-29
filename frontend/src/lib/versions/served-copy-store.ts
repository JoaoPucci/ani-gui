/**
 * The storage behind $lib/versions/served-copy: the entries kept, read
 * and written with the copy choices' tolerances, a refused or corrupt
 * storage reading as nothing kept. Split from that module for the
 * per-file complexity bar.
 */

import { storedChoice, type ChoiceStorage } from './version-choice';
import { storeLocally } from '$lib/local-store';

/** How many show-and-audio entries are kept; the oldest go first. */
export const MAX_SERVED = 500;

const KEY = 'ani-gui.served-copies';

/** `[kitsuId, audio, copy, chosen, session]` entries, oldest write
 *  first: the copy served (`''` the numbered copy), the copy chosen at
 *  that play (`''` none) and the play's session (`''` when not said). */
export type Entry = [string, string, string, string, string];
type Kept = Entry[];

const isKept = (e: unknown): e is Entry =>
	Array.isArray(e) && e.length === 5 && e.every((part) => typeof part === 'string');

export function load(storage: ChoiceStorage | null): Kept {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isKept) : [];
	} catch {
		return [];
	}
}

/** The copy chosen a kept copy stands by: the one the play was asked
 *  with when that is told, else the one chosen at the keep, as a
 *  launch `win` reads it. */
export function stamp(
	kitsuId: string,
	chosen: string | null | undefined,
	storage: ChoiceStorage | null,
	win: Parameters<typeof storedChoice>[2]
): string {
	return (chosen === undefined ? storedChoice(kitsuId, storage, win) : chosen) ?? '';
}

/** Write `kept`, the newest last, keeping the most recent
 *  {@link MAX_SERVED}. Whether the storage took it. */
export function store(kept: Kept, storage: ChoiceStorage): boolean {
	return storeLocally(storage, KEY, JSON.stringify(kept.slice(-MAX_SERVED)));
}
