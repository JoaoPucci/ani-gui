// What a stale-stream recovery carries of the file it recovers from.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { recoveryPoint } from './recovery-place';

describe('recoveryPoint', () => {
	it('asks for the later episode when the point lies in it, with what the file holds', () => {
		expect(recoveryPoint(1, 1800, { covers: 2, split: 1440 })).toEqual({
			point: { seconds: 1800, holds: { last: 2, split: 1440 } },
			place: 2
		});
	});

	it('carries what the file holds, and asks nothing more, before the later episode begins', () => {
		expect(recoveryPoint(1, 600, { covers: 2, split: 1440 })).toEqual({
			point: { seconds: 600, holds: { last: 2, split: 1440 } }
		});
	});

	it('carries the point alone from a file of its episode alone, or one its play said nothing of', () => {
		for (const served of [
			{ covers: 1, split: null },
			{ covers: null, split: null }
		]) {
			expect(recoveryPoint(1, 1800, served)).toEqual({ point: { seconds: 1800 } });
		}
	});

	it('asks for the later episode exactly when the point is at or past where it begins', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 50 }),
				fc.integer({ min: 0, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.integer({ min: 0, max: 6000 }),
				(episode, more, split, seconds) => {
					const covers = episode + more;
					const { point, place } = recoveryPoint(episode, seconds, { covers, split });
					expect(point.seconds).toBe(seconds);
					expect(place).toBe(more > 0 && seconds >= split ? covers : undefined);
				}
			)
		);
	});
});
