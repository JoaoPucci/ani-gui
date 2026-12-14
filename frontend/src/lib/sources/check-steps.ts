/**
 * The steps of a check on Settings' "Streaming sources" list that
 * decide nothing but data: which sources "Check now" asks, and what one
 * answer leaves in the view. `$lib/sources/settings-list` runs them.
 */

import type { SourceCheckAnswer, SourceRow } from '$lib/api';
import type { SourcesView, Told } from './settings-list';

/** The sources "Check now" asks: those on that this build can make and
 *  that are not being asked already. Never one switched off. */
export function onToCheck(rows: readonly SourceRow[], checking: readonly string[]): string[] {
	return rows.filter((r) => r.on && r.usable_here && !checking.includes(r.id)).map((r) => r.id);
}

/** The sources "Check now" asks in `view`: as `onToCheck`, and never
 *  one whose switch was pressed off and waits to switch it. */
export function toCheck(view: SourcesView): string[] {
	return onToCheck(view.rows, [...view.checking, ...view.waiting]);
}

/** What a press that waited to switch `id` to `on` does on `rows`,
 *  read after the saves before it: switch it, say the switch is
 *  locked, or nothing, the switch being gone or already so. */
export function waited(
	rows: readonly SourceRow[],
	id: string,
	on: boolean
): 'switch' | 'locked' | 'none' {
	const row = rows.find((r) => r.id === id);
	if (!row || row.on === on) return 'none';
	return row.locked ? 'locked' : 'switch';
}

/** Whether a source that is on is being asked: "Check now" is busy. */
export function onBusy(rows: readonly SourceRow[], checking: readonly string[]): boolean {
	return rows.some((r) => r.on && checking.includes(r.id));
}

/** `rows` as the backend read them, with each switch pressed whose
 *  write is still out shown as pressed: a read taken before the write
 *  landed does not flip it back. */
export function withFlips(
	rows: readonly SourceRow[],
	flips: Readonly<Record<string, boolean>>
): SourceRow[] {
	return rows.map((r) => (r.id in flips ? { ...r, on: flips[r.id] } : r));
}

/** `rows` as the backend read them, each with the health of the same
 *  row in `drawn` where that was read later: a reading taken before a
 *  check recorded a source's health never draws the older health over
 *  the newer. */
export function newerHealth(drawn: readonly SourceRow[], rows: readonly SourceRow[]): SourceRow[] {
	const later = new Map(drawn.map((r) => [r.id, r]));
	return rows.map((r) => {
		const had = later.get(r.id);
		if (!had || had.health_stamp <= r.health_stamp) return r;
		const { reachable, since, strikes, next_trial_at, health_stamp } = had;
		return { ...r, reachable, since, strikes, next_trial_at, health_stamp };
	});
}

/** What `answer` to the check of `row` found, and what it leaves in
 *  the view at `at`, with the switches still being written as pressed
 *  and each row's newer health kept.
 *  An answer asked for before a switch's write started or ended is
 *  `fresh` no longer: its rows are left out.
 *  No answer (the check could not run), one with no rows, and one that
 *  recorded nothing find nothing to tell and give no time. */
export function afterCheck(
	view: SourcesView,
	row: SourceRow,
	answer: SourceCheckAnswer | null,
	at: number,
	flips: Readonly<Record<string, boolean>>,
	fresh: boolean
): { found: Told; next: Partial<SourcesView> } {
	const told = (kind: Told['kind']): Told => ({ kind, name: row.name });
	if (!Array.isArray(answer?.sources)) return { found: told('unchecked'), next: {} };
	// Rows read before a switch's write moved are not drawn.
	const rows = fresh ? { rows: withFlips(newerHealth(view.rows, answer.sources), flips) } : {};
	if (!answer.checked) return { found: told('unchecked'), next: rows };
	const after = answer.sources.find((r) => r.id === row.id) ?? row;
	return {
		found: told(after.reachable ? 'reachable' : 'unreachable'),
		next: { ...rows, checkedAt: { ...view.checkedAt, [row.id]: at } }
	};
}
