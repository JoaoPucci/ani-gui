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

/** What `answer` to the check of `row` found, and what it leaves in
 *  the view at `at`, with the switches still being written as pressed.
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
	const rows = fresh ? { rows: withFlips(answer.sources, flips) } : {};
	if (!answer.checked) return { found: told('unchecked'), next: rows };
	const after = answer.sources.find((r) => r.id === row.id) ?? row;
	return {
		found: told(after.reachable ? 'reachable' : 'unreachable'),
		next: { ...rows, checkedAt: { ...view.checkedAt, [row.id]: at } }
	};
}
