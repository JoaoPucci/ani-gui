/**
 * The franchise page's first row, the one the page's tour points at
 * (`data-onboard="franchise-row"`): the first row of its first section,
 * or of that section's first way. Rendering: which row on screen
 * carries the mark, so only one does.
 */
import type { SectionWire } from '$lib/api';

export function firstRowId(sections: readonly SectionWire[]): string | null {
	const first = sections[0];
	if (!first) return null;
	const row = first.kind === 'ways' ? first.ways[0]?.[0] : first.rows[0];
	return row?.entry.id ?? null;
}
