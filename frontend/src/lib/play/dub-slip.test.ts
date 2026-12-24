import { describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';
import type { DubCheck, DubCheckState } from '$lib/api';
import { dubSlipShown, type DubCheckRead, type DubSlip } from './dub-caught';
import fc from 'fast-check';
import { CaughtWatch, dubSlipDrawn, dubSlipSaid, slipOnCaught, watchDubCheck } from './dub-slip';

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
	it('logs a page callback that throws as the slip opens once, and nothing rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const caught = vi.fn(() => {
				throw new Error('the page is gone');
			});
			watchDubCheck('s1', answering('caught'), caught);
			await vi.waitFor(() => expect(caught).toHaveBeenCalledTimes(1));
			await new Promise((r) => setTimeout(r, 0));
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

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

describe('slipOnCaught', () => {
	it('opens the slip for the session on screen, or again over a dub found to be caught too', () => {
		expect(slipOnCaught('hidden', 's1', 's1', false)).toBe('caught');
		expect(slipOnCaught('found', 's2', 's2', false)).toBe('caught');
	});

	it('leaves the slip as it is for a session the page has left or is leaving', () => {
		expect(slipOnCaught('hidden', 's1', 's2', false)).toBe('hidden');
		expect(slipOnCaught('hidden', 's1', 's1', true)).toBe('hidden');
		expect(slipOnCaught('found', 's1', 's1', true)).toBe('found');
	});

	it('never interrupts a look or its outcome on the subtitles', () => {
		fc.assert(
			fc.property(
				fc.constantFrom<DubSlip>('caught', 'looking', 'not_found'),
				fc.boolean(),
				fc.boolean(),
				(slip, same, switching) => {
					expect(slipOnCaught(slip, 's1', same ? 's1' : 's2', switching)).toBe(slip);
				}
			)
		);
	});
});

describe('CaughtWatch', () => {
	/** A page whose slip stands at `slip`, on `session`. */
	function slipPage(slip: DubSlip = 'hidden', session = 's1') {
		const state = { slip, session, switching: false };
		return {
			state,
			page: {
				now: () => ({ ...state }),
				set: vi.fn((next: DubSlip) => void (state.slip = next))
			}
		};
	}

	it('opens the slip when the check of the session on screen caught its dub', async () => {
		const { state, page } = slipPage();
		const stop = new CaughtWatch().follow('s1', () => true, answering('caught'), page);
		expect(stop).toBeTypeOf('function');
		await vi.waitFor(() => expect(state.slip).toBe('caught'));
	});

	it('watches nothing while it may not, for no session, or for one already said', async () => {
		const watch = new CaughtWatch();
		const read = answering('caught');
		expect(watch.follow('s1', () => false, read, slipPage().page)).toBeUndefined();
		expect(watch.follow('', () => true, read, slipPage('hidden', '').page)).toBeUndefined();
		expect(read).not.toHaveBeenCalled();

		const { state, page } = slipPage();
		watch.follow('s1', () => true, read, page);
		await vi.waitFor(() => expect(state.slip).toBe('caught'));
		// Asked again after a switch that did not happen: not said twice.
		state.slip = 'hidden';
		expect(watch.follow('s1', () => true, answering('caught'), page)).toBeUndefined();
		// Another session is watched.
		expect(watch.follow('s2', () => true, answering('clean'), page)).toBeTypeOf('function');
	});

	it('sets the slip from the page as it stands when the catch lands, and says it again later if not opened', async () => {
		const watch = new CaughtWatch();
		const { state, page } = slipPage();
		// The page moved on to another session by the time the check
		// answered: the slip stays, and the session is not counted as said.
		state.session = 's2';
		watch.follow('s1', () => true, answering('caught'), page);
		await vi.waitFor(() => expect(page.set).toHaveBeenCalledWith('hidden'));
		state.session = 's1';
		watch.follow('s1', () => true, answering('caught'), page);
		await vi.waitFor(() => expect(state.slip).toBe('caught'));
	});

	it('says nothing once stopped', async () => {
		const { page } = slipPage();
		let answer: (state: DubCheckState) => void = () => {};
		const read = vi.fn<DubCheckRead>(
			() => new Promise<DubCheck>((resolve) => (answer = (state) => resolve({ state })))
		);
		const stop = new CaughtWatch().follow('s1', () => true, read, page);
		await vi.waitFor(() => expect(read).toHaveBeenCalled());
		stop?.();
		answer('caught');
		await new Promise((r) => setTimeout(r, 0));
		expect(page.set).not.toHaveBeenCalled();
	});
});
