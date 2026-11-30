import { describe, expect, it } from 'vitest';
import { countsLine, orderLine, readStreamRoute } from './stream-route';
import { m } from '$lib/paraglide/messages';
import type { StreamRouteView } from '$lib/api';

const VIEW: StreamRouteView = {
	flag: { name: 'direct_route_first', on: true, origin: 'file' },
	order: ['megaplay', 'hianime'],
	counts: { direct: 3, fallback: 1, unplaced: 0 }
};

describe('the stream route on the Debug page', () => {
	it('reads the view, or failed when the backend cannot answer', async () => {
		expect(await readStreamRoute(async () => VIEW)).toEqual({ kind: 'read', view: VIEW });
		expect(
			await readStreamRoute(async () => {
				throw new Error('down');
			})
		).toEqual({ kind: 'failed' });
	});

	it('names the order and the counts', () => {
		expect(orderLine(VIEW)).toBe(m.diagnostics_stream_route_order({ order: 'megaplay, hianime' }));
		expect(countsLine(VIEW)).toBe(
			m.diagnostics_stream_route_counts({ direct: 3, fallback: 1, unplaced: 0 })
		);
	});
});
