import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { KitsuAnimeRef } from '$lib/api';
import { rowsOfShow } from './show-rows';

// The cards a change to one show's airing can move.

describe('rowsOfShow', () => {
	it('finds every row matched to the show, with its match', () => {
		const a = { id: 'k1' } as KitsuAnimeRef;
		const b = { id: 'k2' } as KitsuAnimeRef;
		const matches = { r1: a, r2: b, r3: null, r4: undefined, r5: a };
		const held = Object.keys(matches).map((id) => ({ id }));
		expect(rowsOfShow(matches, 'k1', held)).toEqual([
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

describe('rowsOfShow, for any rows', () => {
	const shows = ['k1', 'k2', 'k3'];
	const matches = fc.dictionary(
		fc.constantFrom('r1', 'r2', 'r3', 'r4', 'r5'),
		fc.option(
			fc.constantFrom(...shows).map((id) => ({ id }) as KitsuAnimeRef),
			{ nil: undefined }
		)
	);

	it("finds the show's rows only, each once, with its own match", () => {
		fc.assert(
			fc.property(matches, fc.constantFrom(...shows), (m, show) => {
				const found = rowsOfShow(
					m,
					show,
					Object.keys(m).map((id) => ({ id }))
				);
				expect(found.map(([row]) => row).sort()).toEqual(
					Object.keys(m)
						.filter((row) => m[row]?.id === show)
						.sort()
				);
				for (const [row, match] of found) expect(match).toBe(m[row]);
			})
		);
	});

	it('given the rows the page holds, keeps their order and drops any other', () => {
		fc.assert(
			fc.property(
				matches,
				fc.constantFrom(...shows),
				fc.uniqueArray(fc.constantFrom('r1', 'r2', 'r3', 'r4', 'r5', 'r6')),
				(m, show, held) => {
					const found = rowsOfShow(
						m,
						show,
						held.map((id) => ({ id }))
					).map(([row]) => row);
					expect(found).toEqual(held.filter((row) => m[row]?.id === show));
				}
			)
		);
	});
});
