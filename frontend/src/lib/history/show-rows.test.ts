import { describe, expect, it } from 'vitest';

import type { KitsuAnimeRef } from '$lib/api';
import { rowsOfShow } from './show-rows';

// The cards a change to one show's airing can move.

describe('rowsOfShow', () => {
	it('finds every row matched to the show, with its match', () => {
		const a = { id: 'k1' } as KitsuAnimeRef;
		const b = { id: 'k2' } as KitsuAnimeRef;
		expect(rowsOfShow({ r1: a, r2: b, r3: null, r4: undefined, r5: a }, 'k1')).toEqual([
			['r1', a],
			['r5', a]
		]);
	});
});

describe('rowsOfShow, given the rows the page holds', () => {
	it('finds only those, in their order: a removed row is not moved', () => {
		const a = { id: 'k1' } as KitsuAnimeRef;
		expect(rowsOfShow({ r1: a, r2: a, r3: a }, 'k1', [{ id: 'r3' }, { id: 'r1' }])).toEqual([
			['r3', a],
			['r1', a]
		]);
	});
});
