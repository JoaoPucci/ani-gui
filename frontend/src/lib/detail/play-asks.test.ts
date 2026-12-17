import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';

import { playAsks } from './play-asks';
import type { StepsAsk } from '$lib/availability/steps';

describe('playAsks', () => {
	it('asks nothing, and works out no question, before the count is in', () => {
		const ask = vi.fn((): StepsAsk => ({ cap: 12, last_watched: 10 }));
		expect(playAsks(false, ask)).toEqual({});
		expect(ask).not.toHaveBeenCalled();
	});

	it("asks the page's question once the count is in", () => {
		expect(playAsks(true, () => ({ cap: 10, last_watched: 10 }))).toEqual({
			page: { cap: 10, last_watched: 10 }
		});
	});

	it('holds a place exactly when the count is in, whatever the question', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.option(fc.integer({ min: 0, max: 2000 }), { nil: null }),
				fc.option(fc.integer({ min: 1, max: 2000 }), { nil: null }),
				(known, cap, last) => {
					const asks = playAsks(known, () => ({ cap, last_watched: last }));
					expect(Object.keys(asks)).toEqual(known ? ['page'] : []);
					if (known) expect(asks.page).toEqual({ cap, last_watched: last });
				}
			)
		);
	});
});
