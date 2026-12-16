import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { AiringStatus } from '$lib/api';
import { fresh, same } from './airing-answers';

const answer = (at: number | null): AiringStatus => ({
	aired: 5,
	next_episode: 6,
	next_airing_at: at,
	upcoming: []
});

describe('fresh', () => {
	it('holds with no next airing, and until the next airing comes', () => {
		expect(fresh(answer(null), 10_000)).toBe(true);
		expect(fresh(answer(11), 10_999)).toBe(true);
		expect(fresh(answer(11), 11_000)).toBe(false);
	});

	it('is whether the next airing, in seconds, is still ahead of the clock in ms', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 4e9 }),
				fc.integer({ min: 0, max: 4e12 }),
				(at, now) => {
					expect(fresh(answer(at), now)).toBe(now < at * 1000);
				}
			)
		);
	});
});

describe('same', () => {
	it('compares what two answers say', () => {
		expect(same(answer(11), answer(11))).toBe(true);
		expect(same(answer(11), answer(12))).toBe(false);
		expect(same(undefined, answer(11))).toBe(false);
		expect(same(null, answer(11))).toBe(false);
	});
});
