/**
 * The words of one row of Settings' "Streaming sources" list, from the
 * data the backend sends for it (`GET /api/sources`): the sites it
 * contacts, the line saying what it brings, the notes under it, and
 * the times it gives. `$lib/sources/settings-list` runs the list.
 */

import type { SourceRow } from '$lib/api';
import { m } from '$lib/paraglide/messages';

/** What a source that is on and does not answer means for playing:
 *  skipped for the others, or, with no other source on, nothing plays
 *  until it answers. */
export type AwayNote = 'skipped' | 'alone';

/** `names` as one phrase: commas, and one "and" before the last. */
export function joinNames(names: readonly string[]): string {
	if (names.length < 2) return names[0] ?? '';
	return m.settings_sources_list_and({
		first: names.slice(0, -1).join(', '),
		second: names[names.length - 1]
	});
}

/** The sites `row` contacts, with the sources whose servers its own
 *  list points at. */
export function sitesText(row: SourceRow): string {
	const sites = row.sites.join(', ');
	if (row.servers_of.length === 0) return m.settings_sources_contacts({ sites });
	return m.settings_sources_contacts_and_servers({ sites, others: joinNames(row.servers_of) });
}

/** The line saying what `row` brings; `null` for a key this build has
 *  no words for, or a line missing the name it speaks of. */
export function lineText(row: SourceRow): string | null {
	const about = row.line.about;
	switch (row.line.key) {
		case 'settings_sources_line_most':
			return m.settings_sources_line_most();
		case 'settings_sources_line_listing':
			return m.settings_sources_line_listing();
		case 'settings_sources_line_same':
			return about ? m.settings_sources_line_same({ name: about }) : null;
		default:
			return null;
	}
}

/** The note under `id` when it is on and does not answer. */
export function awayNote(rows: readonly SourceRow[], id: string): AwayNote | null {
	const self = rows.find((r) => r.id === id);
	if (!self || !self.on || self.reachable || !self.usable_here) return null;
	// A source this build cannot make is never asked, on or not.
	return rows.some((r) => r.id !== id && r.on && r.usable_here) ? 'skipped' : 'alone';
}

/** The name of the source that still plays video kept on `row`'s
 *  servers while `row` is switched off: the first the backend names
 *  that is on and answers. A source that does not answer plays
 *  nothing, its own or another's. */
export function stillServedBy(rows: readonly SourceRow[], row: SourceRow): string | null {
	if (row.on) return null;
	return (
		row.still_served_by.find((name) => rows.some((r) => r.name === name && r.on && r.reachable)) ??
		null
	);
}

/** The settings' switched-off list once `id` is switched `on` or off. */
export function offAfter(off: readonly string[], id: string, on: boolean): string[] {
	if (on) return off.filter((x) => x !== id);
	return off.includes(id) ? [...off] : [...off, id];
}

/** `at` (milliseconds) as a row gives it, seen at `now`: the time on
 *  the same day, the day and the time before it. */
export function clockOf(at: number, now: number, locale: string): string {
	const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
	const options: Intl.DateTimeFormatOptions = sameDay
		? { hour: '2-digit', minute: '2-digit' }
		: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
	return new Intl.DateTimeFormat(locale, options).format(at);
}
