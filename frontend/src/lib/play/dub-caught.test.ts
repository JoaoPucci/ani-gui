import { describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';
import type { DubCheck, DubCheckState } from '$lib/api';
import {
	MAX_ASKS,
	dismissed,
	dubCheckFound,
	dubSlipCopy,
	dubSlipDrawn,
	dubSlipSaid,
	dubSlipShown,
	lookForDub,
	slipAfterCheck,
	watchDubCheck,
	type DubCheckRead,
	type DubSlip,
	type LookForDub
} from './dub-caught';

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

describe('dubCheckFound', () => {
	it('asks again while the check runs, and answers what it found', async () => {
		const read = answering('checking', 'checking', 'caught');
		await expect(dubCheckFound('s-1', read)).resolves.toBe('caught');
		expect(read).toHaveBeenCalledTimes(3);
		expect(read.mock.calls.every(([session]) => session === 's-1')).toBe(true);
	});

	it('a check with nothing to tell is clean', async () => {
		await expect(dubCheckFound('s-1', answering('clean'))).resolves.toBe('clean');
	});

	it('passes the visit signal to every ask', async () => {
		const visit = new AbortController();
		const read = answering('checking', 'clean');
		await dubCheckFound('s-1', read, visit.signal);
		expect(read.mock.calls.map(([, opts]) => opts?.signal)).toEqual([visit.signal, visit.signal]);
	});

	it('a read that fails has nothing to tell, and is not asked again', async () => {
		const read = vi.fn(async () => {
			throw new Error('offline');
		});
		await expect(dubCheckFound('s-1', read)).resolves.toBe('clean');
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('a visit that left stops asking and tells nothing', async () => {
		const visit = new AbortController();
		const read = vi.fn(async (): Promise<DubCheck> => {
			visit.abort();
			return { state: 'checking' };
		});
		await expect(dubCheckFound('s-1', read, visit.signal)).resolves.toBe('clean');
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('a check that never finishes is given up after the last ask', async () => {
		const read = answering('checking');
		await expect(dubCheckFound('s-1', read)).resolves.toBe('clean');
		expect(read).toHaveBeenCalledTimes(MAX_ASKS);
	});

	it('an answer it does not know has nothing to tell', async () => {
		const read = vi.fn(async () => ({ state: 'later' }) as unknown as DubCheck);
		await expect(dubCheckFound('s-1', read)).resolves.toBe('clean');
		expect(read).toHaveBeenCalledTimes(1);
	});
});

describe('the slip', () => {
	it('opens on a caught dub only', () => {
		expect(slipAfterCheck('caught')).toBe('caught');
		expect(slipAfterCheck('clean')).toBe('hidden');
	});

	it('waits while the guess slip is open, and shows after it', () => {
		for (const slip of SLIPS) {
			expect(dubSlipShown(slip, true)).toBe(false);
			expect(dubSlipShown(slip, false)).toBe(slip !== 'hidden');
		}
	});

	it('closes unless a look is under way', () => {
		expect(dismissed('looking')).toBe('looking');
		for (const slip of SLIPS.filter((s) => s !== 'looking')) {
			expect(dismissed(slip)).toBe('hidden');
		}
	});

	it('says what it found, with the button only while there is a dub to look for', () => {
		expect(dubSlipCopy('hidden')).toBeNull();
		expect(dubSlipCopy('caught')).toEqual({
			text: m.play_dub_caught(),
			action: m.play_dub_caught_look(),
			busy: false
		});
		expect(dubSlipCopy('looking')).toEqual({
			text: m.play_dub_caught(),
			action: m.play_dub_caught_looking(),
			busy: true
		});
		expect(dubSlipCopy('found')).toEqual({
			text: m.play_dub_caught_found(),
			action: null,
			busy: false
		});
		expect(dubSlipCopy('not_found')).toEqual({
			text: m.play_dub_caught_not_found(),
			action: null,
			busy: false
		});
	});
});

describe('lookForDub', () => {
	/** A page at `at` seconds whose plays answer `answers` in turn: a
	 *  value rejects with it, `undefined` plays. */
	function page(at: number, ...answers: unknown[]) {
		const plays: Array<['dub' | 'sub', number]> = [];
		const steps: string[] = [];
		const deps: LookForDub = {
			at: () => at,
			forget: () => {
				steps.push('forget');
			},
			play: async (mode, from) => {
				plays.push([mode, from]);
				steps.push(mode);
				const answer = answers[plays.length - 1];
				if (answer !== undefined) throw answer;
			}
		};
		return { deps, plays, steps };
	}

	it('forgets the sessions the page keeps for the show before asking again', async () => {
		// A session kept for this episode in the dub is the caught file's:
		// answered from the cache, the plan would never be asked again.
		const { deps, steps } = page(30, { kind: 'no_dub' });
		await lookForDub(deps);
		expect(steps).toEqual(['forget', 'dub', 'sub']);
	});

	it('plays the dub again at the moment on screen', async () => {
		const { deps, plays } = page(754.5);
		await expect(lookForDub(deps)).resolves.toBe('found');
		expect(plays).toEqual([['dub', 754.5]]);
	});

	it('with no dub anywhere, plays the subtitled version at that moment', async () => {
		const { deps, plays } = page(754.5, { kind: 'no_dub', key: 'error.play.no_dub' });
		await expect(lookForDub(deps)).resolves.toBe('not_found');
		expect(plays).toEqual([
			['dub', 754.5],
			['sub', 754.5]
		]);
	});

	it('any other failure goes back to the caught slip, asking nothing more', async () => {
		const { deps, plays } = page(12, { kind: 'timeout' });
		await expect(lookForDub(deps)).resolves.toBe('caught');
		expect(plays).toEqual([['dub', 12]]);
	});

	it('a subtitled version that fails to play goes back to the caught slip', async () => {
		const { deps, plays } = page(12, { kind: 'no_dub' }, { kind: 'timeout' });
		await expect(lookForDub(deps)).resolves.toBe('caught');
		expect(plays).toHaveLength(2);
	});
});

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
