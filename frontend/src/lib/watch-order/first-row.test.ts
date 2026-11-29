import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { RowWire, SectionWire } from '$lib/api';
import { firstRowId } from './first-row';

const row = (id: string) => ({ entry: { id } }) as unknown as RowWire;

describe('firstRowId', () => {
	it('is the first row of the first section, or of its first way', () => {
		const line: SectionWire = { kind: 'line', rows: [row('a'), row('b')], unplaced: false };
		expect(firstRowId([line])).toBe('a');
		const ways: SectionWire = { kind: 'ways', ways: [[row('c')], [row('d')]] };
		expect(firstRowId([ways, line])).toBe('c');
		expect(firstRowId([{ kind: 'group', rows: [row('e')] }])).toBe('e');
	});

	it('is none for a page with no rows', () => {
		expect(firstRowId([])).toBeNull();
		expect(firstRowId([{ kind: 'ways', ways: [] }])).toBeNull();
		expect(firstRowId([{ kind: 'line', rows: [], unplaced: false }])).toBeNull();
	});

	it('is always a row the page shows, and the first it shows (property)', () => {
		const ids = fc.array(fc.string({ minLength: 1, maxLength: 4 }), { maxLength: 4 });
		const section = fc.oneof(
			ids.map((r): SectionWire => ({ kind: 'line', rows: r.map(row), unplaced: false })),
			ids.map((r): SectionWire => ({ kind: 'group', rows: r.map(row) })),
			fc
				.array(ids, { maxLength: 3 })
				.map((w): SectionWire => ({ kind: 'ways', ways: w.map((r) => r.map(row)) }))
		);
		fc.assert(
			fc.property(fc.array(section, { maxLength: 4 }), (sections) => {
				const first = sections[0];
				const rows = !first ? [] : first.kind === 'ways' ? (first.ways[0] ?? []) : first.rows;
				return firstRowId(sections) === (rows[0]?.entry.id ?? null);
			})
		);
	});
});
