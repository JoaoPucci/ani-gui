// The player's question about where the viewer goes, asked first by
// whatever opens it, so the answer is in when it asks.

import { describe, expect, it, vi } from 'vitest';
import type { StepsAsk } from '$lib/availability/steps';
import { StepsBook } from '$lib/availability/steps-book.svelte';
import { playerStepsAsk, stepsAudio, warmPlayerSteps } from './player-steps';
import { fakeSteps } from '../../test/steps-fake';

describe('playerStepsAsk', () => {
	it('asks with the cap, the extras and the episode playing', () => {
		expect(playerStepsAsk(12, ['5.5'], 5)).toEqual({ cap: 12, extras: ['5.5'], playing: 5 });
		expect(playerStepsAsk(null, [], 1)).toEqual({ cap: null, extras: [], playing: 1 });
	});

	it('names the show, the audio and how far the file playing goes', () => {
		expect(playerStepsAsk(12, [], 1, { kitsuId: '7', mode: 'dub', covers: 2 })).toEqual({
			cap: 12,
			extras: [],
			playing: 1,
			kitsu_id: '7',
			mode: 'dub',
			covers: 2
		});
		expect(playerStepsAsk(12, [], 1, { kitsuId: '7', mode: 'sub', covers: null })).toEqual({
			cap: 12,
			extras: [],
			playing: 1,
			kitsu_id: '7',
			mode: 'sub'
		});
	});

	it('names the copy the player plays, and none when none is chosen', () => {
		expect(
			playerStepsAsk(12, [], 1, { kitsuId: '7', mode: 'sub', version: 'uncensored' }).version
		).toBe('uncensored');
		expect(playerStepsAsk(12, [], 1, { kitsuId: '7', mode: 'sub' })).not.toHaveProperty('version');
	});

	it('steps past a file its play said holds the next episode too', () => {
		const [covered] = fakeSteps([
			playerStepsAsk(12, [], 1, { kitsuId: '7', mode: 'sub', covers: 2 })
		]);
		expect(covered.around?.next).toEqual({ episode: 3, open: true });
		const [plain] = fakeSteps([playerStepsAsk(12, [], 1, { kitsuId: '7', mode: 'sub' })]);
		expect(plain.around?.next).toEqual({ episode: 2, open: true });
	});
});

describe('warmPlayerSteps', () => {
	it('leaves the answer where a player asking the same is answered at once', async () => {
		const read = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		await warmPlayerSteps(playerStepsAsk(null, [], 4), read);
		expect(read).toHaveBeenCalledTimes(1);
		const player = new StepsBook(read);
		player.update({ player: playerStepsAsk(null, [], 4) });
		expect(player.now('player')?.around?.next.episode).toBe(5);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('asks nothing more once it failed: the player asks again if it must', async () => {
		vi.useFakeTimers();
		try {
			const read = vi.fn(() => Promise.reject(new Error('down')));
			await warmPlayerSteps(playerStepsAsk(null, [], 4), read);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(read).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('settles when the backend cannot be asked', async () => {
		await expect(
			warmPlayerSteps(playerStepsAsk(null, [], 4), () => Promise.reject(new Error('down')))
		).resolves.toBeUndefined();
	});
});

describe('stepsAudio', () => {
	it("names the show's own choice, else the switch's, without waiting on the settings", () => {
		expect(stepsAudio('dub', 'sub', null, false)).toBe('dub');
		expect(stepsAudio(undefined, 'dub', null, false)).toBe('dub');
	});

	it('names nothing until the settings were read, then their audio', () => {
		// Asked before, the question would name the sub for a viewer whose
		// Settings say dub, and miss the answer the opening page kept.
		expect(stepsAudio(undefined, undefined, null, false)).toBeNull();
		expect(stepsAudio(undefined, undefined, { mode: 'dub' }, true)).toBe('dub');
		expect(stepsAudio(undefined, undefined, { mode: 'sub' }, true)).toBe('sub');
	});

	it('names the sub once the settings could not be read', () => {
		expect(stepsAudio(undefined, undefined, null, true)).toBe('sub');
	});
});
