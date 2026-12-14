import { describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';
import type { DubCheck, DubCheckState } from '$lib/api';
import { dubSlipShown, type DubCheckRead, type DubSlip } from './dub-caught';
import { dubSlipDrawn, dubSlipSaid, watchDubCheck } from './dub-slip';

/** A read answering `states` in turn, then the last one for good. */
function answering(...states: DubCheckState[]) {
	let i = 0;
	return vi.fn<DubCheckRead>(async () => {
		const state = states[Math.min(i, states.length - 1)];
		i += 1;
		return { state };
	});
}

const SLIPS: DubSlip[] = ['hidden', 'caught', 'looking', 'found', 'not_found'];

describe('dubSlipDrawn', () => {
	it('waits out fullscreen, and draws under the player once it ends', () => {
		expect(dubSlipDrawn('not_found', false, true)).toBe(false);
		expect(dubSlipDrawn('not_found', false, false)).toBe(true);
	});

	it('waits for the guess slip, and draws nothing while hidden', () => {
		expect(dubSlipDrawn('caught', true, false)).toBe(false);
		expect(dubSlipDrawn('hidden', false, false)).toBe(false);
	});

	it('is drawn exactly when shown and not in fullscreen', () => {
		for (const slip of SLIPS)
			for (const guess of [false, true])
				for (const full of [false, true])
					expect(dubSlipDrawn(slip, guess, full)).toBe(dubSlipShown(slip, guess) && !full);
	});
});

describe('dubSlipSaid', () => {
	it('says the sentence, with the search while it looks, and nothing while hidden', () => {
		expect(dubSlipSaid('hidden')).toBe('');
		expect(dubSlipSaid('caught')).toBe(m.play_dub_caught());
		expect(dubSlipSaid('looking')).toBe(`${m.play_dub_caught()} ${m.play_dub_caught_looking()}`);
		expect(dubSlipSaid('not_found')).toBe(m.play_dub_caught_not_found());
	});
});

describe('watchDubCheck', () => {
	it('opens the slip once when the check caught the dub', async () => {
		const caught = vi.fn();
		watchDubCheck('s1', answering('checking', 'caught'), caught);
		await vi.waitFor(() => expect(caught).toHaveBeenCalledTimes(1));
	});

	it('says nothing for a clean play', async () => {
		const caught = vi.fn();
		const read = answering('clean');
		watchDubCheck('s1', read, caught);
		await vi.waitFor(() => expect(read).toHaveBeenCalled());
		await Promise.resolve();
		expect(caught).not.toHaveBeenCalled();
	});

	it('says nothing once the page has left the session', async () => {
		const caught = vi.fn();
		let answer: (state: DubCheckState) => void = () => {};
		const read = vi.fn<DubCheckRead>(
			() => new Promise<DubCheck>((resolve) => (answer = (state) => resolve({ state })))
		);
		const stop = watchDubCheck('s1', read, caught);
		await vi.waitFor(() => expect(read).toHaveBeenCalled());
		stop();
		answer('caught');
		await new Promise((r) => setTimeout(r, 0));
		expect(caught).not.toHaveBeenCalled();
	});
});
