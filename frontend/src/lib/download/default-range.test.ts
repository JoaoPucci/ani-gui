// The range a download's Range mode opens on is the backend's answer
// (offer/steps.rs `download`, held to the shared vectors with the
// cases this file used to hold); the modal asks for it with how far a
// download may go.
import { describe, expect, it, vi } from 'vitest';
import { RANGE_FALLBACK_CAP, rangeOnEnter, seedOver } from './default-range';
import { askFakeSteps } from '../../test/steps-fake';

describe('rangeOnEnter', () => {
	it('asks how far a download may go, and opens on the answer', async () => {
		const ask = vi.fn(askFakeSteps);
		expect(await rangeOnEnter(13, ask)).toEqual({ start: 1, end: 13 });
		expect(ask).toHaveBeenCalledWith([{ download_max: 13 }]);
	});

	it('asks with no bound when the count is unknown', async () => {
		const ask = vi.fn(askFakeSteps);
		expect(await rangeOnEnter(null, ask)).toEqual({ start: 1, end: RANGE_FALLBACK_CAP });
		expect(ask).toHaveBeenCalledWith([{ download_max: null }]);
	});

	it('opens on nothing when the backend cannot be asked', async () => {
		expect(await rangeOnEnter(13, () => Promise.reject(new Error('down')))).toBeNull();
		expect(await rangeOnEnter(13, () => Promise.resolve([]))).toBeNull();
	});
});

describe('seedOver', () => {
	const asked = { start: 3, end: 3 };
	const seed = { start: 1, end: 12 };

	it('takes the opening range while the inputs hold what they held when it was asked', () => {
		expect(seedOver(asked, { start: 3, end: 3 }, seed)).toEqual(seed);
	});

	it('leaves inputs the viewer typed in meanwhile as they are', () => {
		expect(seedOver(asked, { start: 2, end: 3 }, seed)).toBeNull();
		expect(seedOver(asked, { start: 3, end: 8 }, seed)).toBeNull();
	});
});
