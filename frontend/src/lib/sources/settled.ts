/**
 * The settling of Settings' "Streaming sources" list
 * (`./settings-list`): the page starts its load, each switch, a row's
 * own check and "Check now" with `void`, holding no promise of them, so
 * a step that throws is logged once here and nothing rejects; a
 * pressed switch is saved whatever drawing it does. Split from the
 * control and its switches for the per-file complexity bar.
 */

import type { SourceRow } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';
import { within } from '$lib/within';
import type { Told } from './settings-list';
import type { SwitchesHost } from './switches';

/** What the page presses, as the control runs them. */
export interface Presses {
	load(): Promise<void>;
	toggle(id: string): Promise<void>;
	checkNow(id: string): Promise<void>;
	checkOn(): Promise<void>;
}

/** `presses`, each of which never rejects: a throw is logged once. */
export function settledPresses(presses: Presses): Presses {
	return {
		load: () => settleOnThrow('sources: the list could not be loaded', presses.load),
		toggle: (id) =>
			settleOnThrow('sources: a switch could not be settled', () => presses.toggle(id)),
		checkNow: (id) =>
			settleOnThrow('sources: a check could not be settled', () => presses.checkNow(id)),
		checkOn: () => settleOnThrow('sources: "Check now" could not be settled', presses.checkOn)
	};
}

/** What `check` found of `row`. A step that throws ends the check all
 *  the same, logged, `release` taking the source out of the ones being
 *  asked, and the source could not be checked. */
export async function settledCheck(
	row: SourceRow,
	check: (row: SourceRow) => Promise<Told | null>,
	release: () => void
): Promise<Told | null> {
	let found: Told | null = null;
	await settleOnThrow(
		'sources: a check could not be settled',
		async () => {
			found = await check(row);
		},
		() => {
			found = { kind: 'unchecked', name: row.name };
		},
		release
	);
	return found;
}

/** What `ask` answers within `ms`, or null: it failed, or is late. One
 *  that is late is ended by the signal it was asked with, so its request
 *  holds no connection. */
export async function answeredWithin<T>(
	ms: number,
	ask: (stop: AbortSignal) => Promise<T>
): Promise<T | null> {
	const stop = new AbortController();
	const settled = await within(
		ms,
		ask(stop.signal).then(
			(answer) => ({ answer }),
			() => ({ answer: null })
		),
		null
	);
	if (settled === null) stop.abort();
	return settled && settled.answer;
}

/** What ends a read of the rows: `stop`, its bound, and, unless it is
 *  read for the switches' queue (`lasting`), the page's own going. */
export function readEnds(page: AbortSignal, lasting = false, stop?: AbortSignal): AbortSignal {
	const own = lasting ? [] : [page];
	return AbortSignal.any(stop ? [...own, stop] : own);
}

/** Draw `id`'s switch pressed `on`: a draw that throws is logged, and
 *  the press is saved all the same (`./switches`). */
export function drawSwitched(
	host: Pick<SwitchesHost, 'rows' | 'draw'>,
	id: string,
	on: boolean
): void {
	try {
		host.draw(host.rows().map((r) => (r.id === id ? { ...r, on } : r)));
	} catch (thrown) {
		console.error('sources: a pressed switch could not be drawn', thrown);
	}
}

/** Draw `ids` as the switches pressed off that wait: a mark that throws
 *  is logged, and the presses are decided and saved all the same
 *  (`./switches`). */
export function markWaiting(host: Pick<SwitchesHost, 'waiting'>, ids: string[]): void {
	try {
		host.waiting(ids);
	} catch (thrown) {
		console.error('sources: a waiting switch could not be drawn', thrown);
	}
}

/** Say why a waiting press of the locked switch did not move: a saying
 *  that throws is logged, and the press is let go all the same
 *  (`./switches`). */
export function markLocked(host: Pick<SwitchesHost, 'nudge'>): void {
	try {
		host.nudge();
	} catch (thrown) {
		console.error('sources: a locked switch could not be said', thrown);
	}
}
