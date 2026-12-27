/**
 * The gates of Home's Continue cards, and the asks Home makes from them.
 *
 * Each matched card's gate ($lib/history/card-gate `cardGate`) is worked
 * out from what is known of its row (`continueGates`); Home asks where a
 * card goes only for the rows whose gate asks (`askedMatches`), and
 * without the count for a row asked without one (`askedCounts`).
 */

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { parseHistoryEpisode } from '$lib/play/episode-number';
import { cardGate, gateAsks, independentOfSource, type CardGate } from './card-gate';

/** What the gates read for each row. */
export interface GateReads {
	sourcesOn: boolean;
	leftPartWay: (kitsuId: string, episode: number) => boolean;
	held: (match: KitsuAnimeRef) => boolean;
	landed: (row: string) => boolean;
	givenUp: (row: string) => boolean;
	latched: (row: string) => CardGate | undefined;
	read: (row: string) => boolean;
}

/** The gate of each matched row of `rows`, by row id. An unmatched row
 *  names no episode and has none. */
export function continueGates(
	rows: readonly Pick<HistoryEntry, 'id' | 'ep_no'>[],
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	read: GateReads
): Record<string, CardGate> {
	const gates: Record<string, CardGate> = {};
	for (const row of rows) {
		// Read as the row's own: a row's id is a key whatever it reads as.
		const match = Object.hasOwn(matches, row.id) ? matches[row.id] : undefined;
		if (!match) continue;
		const last = parseHistoryEpisode(row.ep_no);
		const partWay = last !== null && read.leftPartWay(match.id, last);
		gates[row.id] = cardGate({
			sourcesOn: read.sourcesOn,
			independent: independentOfSource(last, partWay),
			held: read.held(match),
			landed: read.landed(row.id),
			givenUp: read.givenUp(row.id),
			latched: read.latched(row.id),
			read: read.read(row.id)
		});
	}
	return gates;
}

/** The gate of `row` in `gates`, read as its own. */
function gateOf(gates: Record<string, CardGate>, row: string): CardGate | undefined {
	return Object.hasOwn(gates, row) ? gates[row] : undefined;
}

/** The matches of the rows whose gate asks: the asks Home makes. */
export function askedMatches(
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	gates: Record<string, CardGate>
): Record<string, KitsuAnimeRef> {
	const asked: Record<string, KitsuAnimeRef> = {};
	for (const [row, match] of Object.entries(matches)) {
		const gate = gateOf(gates, row);
		if (match && gate !== undefined && gateAsks(gate)) asked[row] = match;
	}
	return asked;
}

/** The counts the asks are made with: `counts`, but for a row asked
 *  without one, so a check landing for it asks nothing new. */
export function askedCounts(
	counts: Record<string, number | undefined>,
	gates: Record<string, CardGate>
): Record<string, number | undefined> {
	const asked: Record<string, number | undefined> = {};
	for (const [row, count] of Object.entries(counts)) {
		if (gateOf(gates, row) !== 'asks-uncounted') asked[row] = count;
	}
	return asked;
}
