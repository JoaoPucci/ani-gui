import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { SourceRow } from '$lib/api';
import { newerHealth, onBusy, waited } from './check-steps';

function row(id: string, on: boolean): SourceRow {
	return {
		id,
		name: id,
		on,
		locked: false,
		usable_here: true,
		reachable: true,
		strikes: 0,
		health_stamp: 0,
		sites: [],
		servers_of: [],
		line: { key: 'settings_sources_line_most' },
		still_served_by: []
	};
}

describe('"Check now" busy', () => {
	it('is busy while a source that is on is being asked, not a switched-off row', () => {
		const rows = [row('a', true), row('b', false)];
		expect(onBusy(rows, [])).toBe(false);
		expect(onBusy(rows, ['b'])).toBe(false);
		expect(onBusy(rows, ['a'])).toBe(true);
		expect(onBusy(rows, ['gone'])).toBe(false);
	});
});

describe("a row's newer health", () => {
	const down = (id: string, stamp: number, on = true): SourceRow => ({
		...row(id, on),
		reachable: false,
		since: 50,
		strikes: 2,
		next_trial_at: 110,
		health_stamp: stamp
	});
	const up = (id: string, stamp: number, on = true): SourceRow => ({
		...row(id, on),
		health_stamp: stamp
	});

	it('keeps the health drawn when it was read later, and the rest of the new reading', () => {
		const [kept] = newerHealth([down('a', 5)], [up('a', 3, false)]);
		expect(kept).toEqual({ ...down('a', 5), on: false });
	});

	it('takes the new reading whole when it was read later or at the same stamp', () => {
		expect(newerHealth([down('a', 3)], [up('a', 5)])).toEqual([up('a', 5)]);
		expect(newerHealth([down('a', 5)], [up('a', 5)])).toEqual([up('a', 5)]);
	});

	it('takes a row nothing drew as read, and drops one the reading no longer has', () => {
		expect(newerHealth([down('gone', 9)], [up('b', 1)])).toEqual([up('b', 1)]);
	});

	it('draws the later stamp of each row, with its own health, whatever the order', () => {
		fc.assert(
			fc.property(fc.nat(), fc.nat(), fc.boolean(), (drawnAt, readAt, on) => {
				const [out] = newerHealth([down('a', drawnAt)], [up('a', readAt, on)]);
				const newer = drawnAt > readAt ? down('a', drawnAt) : up('a', readAt);
				expect(out).toEqual({ ...newer, on });
			})
		);
	});
});

describe('a press that waited', () => {
	it('switches a row the rows read after the saves before it free, and not a locked one', () => {
		const rows = [row('a', true), { ...row('b', true), locked: true }, row('c', false)];
		expect(waited(rows, 'a', false)).toBe('switch');
		expect(waited(rows, 'b', false)).toBe('locked');
		expect(waited(rows, 'c', false)).toBe('none');
		expect(waited(rows, 'gone', false)).toBe('none');
	});
});
