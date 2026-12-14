import { describe, expect, it } from 'vitest';

import type { SourceRow } from '$lib/api';
import { onBusy } from './check-steps';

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
