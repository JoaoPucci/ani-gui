// Playback held while the change-show picker is open over the player.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { holdPlayback, type Playable } from './hold-playback';

function media(playing: boolean) {
	const listeners = new Set<() => void>();
	const m = {
		paused: !playing,
		pause: vi.fn(() => {
			m.paused = true;
		}),
		play: vi.fn(async () => {
			m.paused = false;
		}),
		addEventListener: (_: 'play', fn: () => void) => void listeners.add(fn),
		removeEventListener: (_: 'play', fn: () => void) => void listeners.delete(fn),
		/** Something other than the hold starts the video: its stream's
		 *  own start, the resume seek's, a media key. */
		start() {
			m.paused = false;
			for (const fn of [...listeners]) fn();
		},
		listeners
	};
	return m satisfies Playable;
}

describe('holdPlayback', () => {
	it('pauses a playing video, and plays it again on release', () => {
		const v = media(true);
		const release = holdPlayback(v);
		expect(v.pause).toHaveBeenCalledTimes(1);
		expect(v.paused).toBe(true);
		release();
		expect(v.play).toHaveBeenCalledTimes(1);
	});

	it('leaves a paused video paused, then and on release', () => {
		const v = media(false);
		holdPlayback(v)();
		expect(v.pause).not.toHaveBeenCalled();
		expect(v.play).not.toHaveBeenCalled();
	});

	it('does not play again a video already playing at release', () => {
		const v = media(true);
		const release = holdPlayback(v);
		v.paused = false;
		release();
		expect(v.play).not.toHaveBeenCalled();
	});

	it('holds back a video that starts while held, and plays it on release', () => {
		const v = media(false);
		const release = holdPlayback(v);
		v.start();
		expect(v.pause).toHaveBeenCalledTimes(1);
		expect(v.paused).toBe(true);
		release();
		expect(v.play).toHaveBeenCalledTimes(1);
		// Released, it holds nothing back.
		expect(v.listeners.size).toBe(0);
		v.start();
		expect(v.pause).toHaveBeenCalledTimes(1);
	});

	it('released without play, lets go and plays nothing, even what started while held', () => {
		const v = media(true);
		const release = holdPlayback(v);
		v.start();
		release(false);
		expect(v.play).not.toHaveBeenCalled();
		expect(v.paused).toBe(true);
		expect(v.listeners.size).toBe(0);
	});

	it('holds nothing without a video', () => {
		expect(() => holdPlayback(null)()).not.toThrow();
		expect(() => holdPlayback(undefined)()).not.toThrow();
	});

	it('swallows a refused play', async () => {
		const v = media(true);
		v.play.mockImplementation(() => Promise.reject(new Error('NotAllowedError')));
		holdPlayback(v)();
		await Promise.resolve();
		expect(v.play).toHaveBeenCalledTimes(1);
	});

	it('plays at most once, and only if it was playing or started while held, however often it is released', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.integer({ min: 0, max: 3 }),
				fc.integer({ min: 1, max: 5 }),
				(playing, starts, releases) => {
					const v = media(playing);
					const release = holdPlayback(v);
					for (let i = 0; i < starts; i++) v.start();
					// Held, it stays paused whatever starts it.
					expect(v.paused).toBe(true);
					for (let i = 0; i < releases; i++) release();
					const plays = playing || starts > 0;
					expect(v.play).toHaveBeenCalledTimes(plays ? 1 : 0);
					expect(v.paused).toBe(!plays);
				}
			)
		);
	});
});
