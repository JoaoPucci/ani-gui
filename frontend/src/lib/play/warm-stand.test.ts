import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createVisits } from './warm-stand';

describe('createVisits', () => {
	it('counts the first place as the first visit, and staying as the same one', () => {
		const visit = createVisits<number>();
		expect(visit(5)).toBe(1);
		expect(visit(5)).toBe(1);
	});

	it('counts coming back to a place as a visit of its own', () => {
		const visit = createVisits<number>();
		expect([visit(5), visit(3), visit(5)]).toEqual([1, 2, 3]);
	});

	it('moves exactly when the place does, whatever the places', () => {
		fc.assert(
			fc.property(fc.array(fc.integer({ min: 1, max: 4 })), (places) => {
				const visit = createVisits<number>();
				let expected = 0;
				let last: number | undefined;
				for (const place of places) {
					if (place !== last) expected += 1;
					last = place;
					expect(visit(place)).toBe(expected);
				}
			})
		);
	});
});
