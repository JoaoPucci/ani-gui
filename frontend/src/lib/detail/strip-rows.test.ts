// The rows a page of the episode grid draws, on the show page and the
// player alike.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { KitsuEpisode } from '$lib/api';
import { placeholderEpisode, stripRows, type StripPage } from './strip-rows';

const row = (n: number, id = `k${n}`): KitsuEpisode => ({ ...placeholderEpisode(n), id });
const numbers = (rows: KitsuEpisode[]) => rows.map((r) => r.number);
const ids = (rows: KitsuEpisode[]) => rows.map((r) => r.id);

function strip(over: Partial<StripPage> = {}): StripPage {
	return { read: new Map(), page: 1, pageSize: 5, cap: null, extras: () => [], ...over };
}

describe('placeholderEpisode', () => {
	it('is a keyed tile with nothing but its number', () => {
		expect(placeholderEpisode(7)).toEqual({
			id: '__placeholder__7',
			number: 7,
			relative_number: null,
			season_number: null,
			canonical_title: null,
			synopsis: null,
			airdate: null,
			length: null,
			thumbnail: null
		});
	});
});

describe('stripRows', () => {
	it("draws Kitsu's page as it came, in order, with no cap known", () => {
		expect(ids(stripRows([row(2), row(1)], strip()))).toEqual(['k1', 'k2']);
	});

	it('pads every episode up to the cap the page does not name', () => {
		const rows = stripRows([row(1), row(3)], strip({ cap: 4 }));
		expect(numbers(rows)).toEqual([1, 2, 3, 4]);
		expect(ids(rows)).toEqual(['k1', '__placeholder__2', 'k3', '__placeholder__4']);
	});

	it("pads no further than the page's last episode", () => {
		expect(numbers(stripRows([], strip({ page: 2, cap: 40 })))).toEqual([6, 7, 8, 9, 10]);
	});

	it('splices the listed extras on the page in their place, and none from another page', () => {
		const rows = stripRows([row(1), row(2)], strip({ cap: 2, extras: () => ['1.5', '7.5', 'x'] }));
		expect(numbers(rows)).toEqual([1, 1.5, 2]);
	});

	it('draws no extra while no cap is known, and does not read them then', () => {
		const extras = vi.fn(() => ['1.5']);
		expect(numbers(stripRows([row(1)], strip({ extras })))).toEqual([1]);
		expect(extras).not.toHaveBeenCalled();
	});

	it('puts the rows read elsewhere in the list that belong here in their place', () => {
		const read = new Map([[2, [row(3, 'late3'), row(9, 'late9')]]]);
		expect(ids(stripRows([row(1), row(4)], strip({ read })))).toEqual(['k1', 'late3', 'k4']);
	});

	it("reads a row's place by its number, else its relative number, else as before every episode", () => {
		const relative = { ...row(0, 'rel2'), number: null, relative_number: 2 };
		const unnumbered = { ...row(0, 'none'), number: null, relative_number: null };
		const rows = stripRows([relative, unnumbered, row(1)], strip({ cap: 3 }));
		// The relative 2 counts as had: no placeholder is drawn for it.
		expect(ids(rows)).toEqual(['none', 'k1', 'rel2', '__placeholder__3']);
	});

	it('names every episode of the page up to the cap once, in order (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 4 }),
				fc.option(fc.integer({ min: 0, max: 25 }), { nil: null }),
				fc.uniqueArray(fc.integer({ min: 1, max: 25 }), { maxLength: 8 }),
				(page, cap, have) => {
					const pageSize = 5;
					const [first, last] = [(page - 1) * pageSize + 1, page * pageSize];
					const raw = have.filter((n) => n >= first && n <= last).map((n) => row(n));
					const rows = stripRows(raw, strip({ page, pageSize, cap }));
					const got = numbers(rows) as number[];
					expect(got).toEqual([...got].sort((a, b) => a - b));
					expect(new Set(got).size).toBe(got.length);
					for (const r of raw) expect(rows).toContain(r);
					if (cap !== null)
						for (let n = first; n <= Math.min(last, cap); n++) expect(got).toContain(n);
					else expect(got.length).toBe(raw.length);
				}
			)
		);
	});
});
