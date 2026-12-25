// The download dialog's seed, with nothing handed in for how to ask:
// it asks the steps route through the app's reader, with the ask's own
// signal.

import { describe, expect, it, vi } from 'vitest';
import type { StepsAsk } from '$lib/availability/steps';
import { askFakeSteps } from '../../test/steps-fake';

const asked: { asks: StepsAsk[]; signal?: AbortSignal }[] = [];
vi.mock('$lib/availability/steps-ask', () => ({
	askSteps: (asks: StepsAsk[], opts?: { signal?: AbortSignal }) => {
		asked.push({ asks, signal: opts?.signal });
		return askFakeSteps(asks);
	}
}));

const { rangeSeed } = await import('./range-seed');

describe('rangeSeed, asking through the app', () => {
	it("asks the steps route for the count's range, with the ask's signal", async () => {
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply });
		seed.ask(13);
		await vi.waitFor(() => expect(apply).toHaveBeenCalledWith({ start: 1, end: 13 }));
		expect(asked[0].asks).toEqual([{ download_max: 13 }]);
		expect(asked[0].signal?.aborted).toBe(false);
		seed.drop();
		expect(asked[0].signal?.aborted).toBe(true);
	});
});
