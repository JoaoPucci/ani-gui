/**
 * Whether a Continue card asks where it goes now, waits for its show's
 * check, or is drawn without a number.
 *
 * A card names the episode its click plays, as the backend answers it
 * from the row's history and a cap: the source's episode count, else
 * the show's as Kitsu has it, stopped at the aired count
 * ($lib/detail/episode-caps `resumeCap`). Only the show's availability
 * check knows the source's count, and the answer can turn on it: a
 * show Kitsu counts 12 episodes of and the source 10, watched to 10,
 * goes on to 11 by the first and replays 10 by the second. So a card
 * whose answer can turn on that count asks nothing until the count is
 * known, and never names an episode it would then change.
 *
 * Some answers cannot turn on it (`independentOfSource`): a row whose
 * episode does not read as one starts at episode 1, and an episode left
 * part-way is played again. With the video sources switch off those ask
 * at once, and without the count (`asks-uncounted`), so that a check
 * landing later asks nothing new and leaves the card as it is — once
 * the row's own read on the page is in (`read`), since that read can
 * renumber the row or move the position it was left at. A row watched
 * to the aired count is not one of them: its card reads the episodes
 * past its own, which can raise what has aired. With the switch on the check also
 * says whether the episode can be played now and which episodes the
 * file it plays holds ($lib/history/continue-held), drawn on the card,
 * so every card waits for it.
 *
 * A card whose check will not be waited for (`givenUp`: it failed,
 * settled nothing, ran past its bound, or the site was found down
 * while it waited, $lib/history/site-wait.svelte) cannot know where it
 * goes: it is drawn with the art it already shows, else its show's
 * poster, and "Next episode", no number (`unsure`), once its row's own
 * read is in. Its click works the episode out then, as any click does.
 *
 * A card keeps the gate it was first drawn by on the page (`latched`,
 * $lib/history/site-wait.svelte `pin`): one that named an episode never
 * goes back to waiting, and one drawn without a number stays so,
 * whatever lands after. One exception: a card asked without the count
 * whose row was read again so that the count can move it now asks with
 * the count once its check landed, and until then names no number.
 */

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { parseHistoryEpisode } from '$lib/play/episode-number';

/** What a matched card does about where it goes: asks with the count
 *  its check found (`asks`), asks without one (`asks-uncounted`), waits
 *  for its check (`waits`), or names no episode (`unsure`). */
export type CardGate = 'asks' | 'asks-uncounted' | 'waits' | 'unsure';

/** What is known of a matched row that decides its gate. */
export interface GateFacts {
	/** The video sources switch is on. */
	sourcesOn: boolean;
	/** Its answer cannot turn on the source's count ({@link independentOfSource}). */
	independent: boolean;
	/** Its show waits for its first airing answer
	 *  ($lib/history/continue-airing.svelte `held`). */
	held: boolean;
	/** Its check landed with an answer. */
	landed: boolean;
	/** Its check will not be waited for. */
	givenUp: boolean;
	/** The gate it was first drawn by on this page, if kept. */
	latched?: CardGate;
	/** Its row's own reads on this page are in: none can move its
	 *  episode or the position it was left at any more. */
	read: boolean;
}

/** The gate for a row with the facts `f`. */
export function cardGate(f: GateFacts): CardGate {
	// Asked without the count, its row read again so that the count can
	// move it now: asked without it, the card would name an episode its
	// click does not play.
	if (f.latched === 'asks-uncounted' && (f.sourcesOn || !f.independent))
		return f.landed ? 'asks' : 'unsure';
	if (f.latched !== undefined) return f.latched;
	if (f.held) return 'waits';
	if (!f.sourcesOn && f.independent && f.read) return 'asks-uncounted';
	if (f.landed) return 'asks';
	return f.givenUp && f.read ? 'unsure' : 'waits';
}

/** Whether `gate` asks where the card goes. */
export function gateAsks(gate: CardGate): boolean {
	return gate === 'asks' || gate === 'asks-uncounted';
}

/** Whether the episode Continue plays for a row cannot turn on the
 *  source's episode count: `last`, the row's episode (null when it
 *  reads as none), left part-way or not. The backend's rule
 *  (offer/resume.rs `resume`): no episode → 1; part-way → `last`; else
 *  the next episode unless it passes the cap, then `last`. */
export function independentOfSource(last: number | null, partWay: boolean): boolean {
	return last === null || partWay;
}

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
