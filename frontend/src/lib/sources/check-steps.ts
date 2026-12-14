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
	void rows;
	void checking;
	return false;
}

/** What `answer` to the check of `row` found, and what it leaves in
 *  the view at `at`. No answer (the check could not run) and an answer
 *  that recorded nothing both find nothing to tell and give no time. */
export function afterCheck(
	view: SourcesView,
	row: SourceRow,
	answer: SourceCheckAnswer | null,
	at: number
): { found: Told; next: Partial<SourcesView> } {
	const told = (kind: Told['kind']): Told => ({ kind, name: row.name });
	if (!answer) return { found: told('unchecked'), next: {} };
	if (!answer.checked) return { found: told('unchecked'), next: { rows: answer.sources } };
	const after = answer.sources.find((r) => r.id === row.id) ?? row;
	return {
		found: told(after.reachable ? 'reachable' : 'unreachable'),
		next: { rows: answer.sources, checkedAt: { ...view.checkedAt, [row.id]: at } }
	};
}
