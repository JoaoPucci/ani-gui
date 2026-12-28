/**
 * The storage under watch-position.ts: the one local-storage key the
 * kept positions live under, and reading and writing them. Split from
 * it so each file stays inside the CRAP gate's per-file bar.
 */

import type { Holds } from './file-place';
import { storeLocally } from '$lib/local-store';

/** How many episodes' positions are kept. */
export const MAX_POSITIONS = 200;

const KEY = 'ani-gui.watch-positions';

export type PositionStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** `[show:episode, seconds]` entries, oldest first. One a session a
 *  Continue card opened wrote carries the card's history row — its
 *  provider show id — third: removing the card forgets it, whatever
 *  show the card names by then. The latest write decides it. One kept
 *  in a file that holds the next episode too carries what it holds
 *  fourth, after its row or `null`. */
export type Position =
	| [string, number]
	| [string, number, string]
	| [string, number, string | null, Holds];
export type Positions = Position[];

export function defaultStorage(): PositionStorage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

export function load(storage: PositionStorage | null): Positions {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
		return Array.isArray(parsed)
			? parsed
					.filter(
						(p): p is unknown[] =>
							Array.isArray(p) &&
							typeof p[0] === 'string' &&
							typeof p[1] === 'number' &&
							(p[2] === undefined || p[2] === null || typeof p[2] === 'string')
					)
					.map(positionOf)
			: [];
	} catch {
		return [];
	}
}

/** A stored entry as a position: what its file held kept only when it
 *  reads as such, a row only when it is one. */
function positionOf(p: unknown[]): Position {
	const [key, seconds, row, holds] = p as [string, number, string | null | undefined, unknown];
	if (isHolds(holds)) return [key, seconds, row ?? null, holds];
	return typeof row === 'string' ? [key, seconds, row] : [key, seconds];
}

function isHolds(h: unknown): h is Holds {
	if (typeof h !== 'object' || h === null) return false;
	const { last, split } = h as Record<string, unknown>;
	return (
		typeof last === 'number' &&
		Number.isFinite(last) &&
		typeof split === 'number' &&
		Number.isFinite(split) &&
		split >= 0
	);
}

/** The entry for `key` at `seconds`, with `row` and `holds` when
 *  there are any. */
export function entry(
	key: string,
	seconds: number,
	row: string | null | undefined,
	holds: Holds | undefined
): Position {
	if (holds) return [key, seconds, row ?? null, holds];
	return row ? [key, seconds, row] : [key, seconds];
}

/** Whether the storage took the write. With no storage there is
 *  nothing to refuse it, and it is taken as written, as before. A
 *  storage that refuses loses the resume point, and says so in the log
 *  ($lib/local-store). */
export function store(storage: PositionStorage | null, positions: Positions): boolean {
	if (!storage) return true;
	return storeLocally(storage, KEY, JSON.stringify(positions.slice(-MAX_POSITIONS)));
}

export const keyOf = (showId: string, episode: number) => `${showId}:${episode}`;
