// The range a download's Range mode opens on is the backend's answer
// (offer/steps.rs `download`, held to the shared vectors with the
// cases this file used to hold); the modal asks for it with how far a
// download may go.
import { describe, expect, it, vi } from 'vitest';
import { RANGE_FALLBACK_CAP, rangeOnEnter } from './default-range';
import type { Steps, StepsAsk } from '$lib/availability/steps';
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

	it("hands the dialog's signal to the reader", async () => {
		const ask = vi.fn<(asks: StepsAsk[], opts?: { signal?: AbortSignal }) => Promise<Steps[]>>(
			(asks) => askFakeSteps(asks)
		);
		const dialog = new AbortController();
		const open = rangeOnEnter as (
			max: number | null,
			ask: (asks: StepsAsk[], opts?: { signal?: AbortSignal }) => Promise<Steps[]>,
			signal?: AbortSignal
		) => ReturnType<typeof rangeOnEnter>;
		await open(13, ask, dialog.signal);
		expect(ask.mock.calls[0][1]).toEqual({ signal: dialog.signal });
	});

	it('opens on nothing when the backend cannot be asked', async () => {
		expect(await rangeOnEnter(13, () => Promise.reject(new Error('down')))).toBeNull();
		expect(await rangeOnEnter(13, () => Promise.resolve([]))).toBeNull();
	});
});
