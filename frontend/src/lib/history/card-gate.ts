/**
 * Whether a Continue card asks where it goes now, waits for its show's
 * check, or is drawn without a number. Not read by any page yet.
 */

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';

/** What a matched card does about where it goes. */
export type CardGate = 'asks' | 'asks-uncounted' | 'waits' | 'unsure';

/** What is known of a matched row that decides its gate. */
export interface GateFacts {
	sourcesOn: boolean;
	independent: boolean;
	held: boolean;
	landed: boolean;
	givenUp: boolean;
	pinned: boolean;
}

/** The gate for a row with the facts `f`. */
export function cardGate(_f: GateFacts): CardGate {
	void _f;
	return 'waits';
}

/** Whether one of the two asking gates. */
export function gateAsks(_gate: CardGate): boolean {
	void _gate;
	return false;
}

/** Whether the episode Continue plays for a row cannot depend on the
 *  source's episode count. */
export function independentOfSource(
	_last: number | null,
	_partWay: boolean,
	_aired: number | null
): boolean {
	void [_last, _partWay, _aired];
	return false;
}

/** What the gates read for each row. */
export interface GateReads {
	sourcesOn: boolean;
	leftPartWay: (kitsuId: string, episode: number) => boolean;
	aired: (kitsuId: string) => number | null;
	held: (match: KitsuAnimeRef) => boolean;
	landed: (row: string) => boolean;
	givenUp: (row: string) => boolean;
	pinned: (row: string) => boolean;
}

/** The gate of each matched row, by row id. */
export function continueGates(
	_rows: readonly Pick<HistoryEntry, 'id' | 'ep_no'>[],
	_matches: Record<string, KitsuAnimeRef | null | undefined>,
	_read: GateReads
): Record<string, CardGate> {
	void [_rows, _matches, _read];
	return {};
}

/** The matches of the rows whose gate asks. */
export function askedMatches(
	_matches: Record<string, KitsuAnimeRef | null | undefined>,
	_gates: Record<string, CardGate>
): Record<string, KitsuAnimeRef> {
	void [_matches, _gates];
	return {};
}

/** The counts the asks are made with. */
export function askedCounts(
	counts: Record<string, number | undefined>,
	_gates: Record<string, CardGate>
): Record<string, number | undefined> {
	void _gates;
	return counts;
}
