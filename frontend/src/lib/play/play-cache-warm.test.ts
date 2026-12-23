import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateSessionResponse } from '$lib/api';
import {
	__resetPlayCacheForTests,
	clearBackgroundForOtherVersions,
	clearBackgroundForShow,
	clearForShow,
	getOrFire,
	makeKey
} from './play-cache';
import { fireWarm } from './play-cache-warm';
import { factsSeen } from '$lib/availability/steps-facts';
import { sessionAnswer } from '$lib/testing/wire-answers';

const answer = (seed: string): CreateSessionResponse =>
	sessionAnswer({
		session_id: seed,
		media_url: `http://x/s/${seed}/master.m3u8`,
		media_kind: 'hls'
	});

/** A warm's walk that fails, counting how often it is walked. */
function failing() {
	const fire = vi.fn(() => Promise.reject(new Error('nothing playable')));
	return fire;
}

/** Let a fire's settle reach every handler. */
const settle = () => new Promise((r) => setTimeout(r, 0));

let said = 0;
/** A backend response saying its count of changes moved, in a window
 *  launched with the video sources `on` (else off). */
function changed(on: boolean) {
	if (on) vi.stubGlobal('window', { aniGui: { flags: { video_sources: true } } });
	try {
		factsSeen(`warm-changed-${++said}`);
	} finally {
		vi.unstubAllGlobals();
	}
}
// The count the backend said first: where the renderer starts.
changed(false);

afterEach(() => {
	__resetPlayCacheForTests();
});

describe('fireWarm', () => {
	const key = makeKey('show-1', 2, 'sub');

	it('walks a warm once, and shares and keeps it as getOrFire does', async () => {
		const fire = vi.fn(() => Promise.resolve(answer('a')));
		const first = fireWarm(key, fire, 'stand-1');
		expect(first).not.toBeNull();
		await expect(first).resolves.toEqual(answer('a'));
		await expect(fireWarm(key, fire, 'stand-1')).resolves.toEqual(answer('a'));
		expect(fire).toHaveBeenCalledTimes(1);
	});

	it('holds back a warm that failed, asked again from where it was asked', async () => {
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow('nothing playable');
		await settle();
		expect(fireWarm(key, fire, 'stand-1')).toBeNull();
		expect(fireWarm(key, fire, 'stand-1')).toBeNull();
		expect(fire).toHaveBeenCalledTimes(1);
	});

	it('walks it again from another stand: the viewer moved', async () => {
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow();
		await settle();
		const again = fireWarm(key, fire, 'stand-2');
		expect(again).not.toBeNull();
		await expect(again).rejects.toThrow();
		expect(fire).toHaveBeenCalledTimes(2);
	});

	it('walks it again once the backend says what the sources keep changed', async () => {
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow();
		await settle();
		changed(true);
		const again = fireWarm(key, fire, 'stand-1');
		expect(again).not.toBeNull();
		await expect(again).rejects.toThrow();
		await settle();
		// Failed again, with nothing changed since: held back again.
		expect(fireWarm(key, fire, 'stand-1')).toBeNull();
		expect(fire).toHaveBeenCalledTimes(2);
	});

	it('holds it back still for a change said with the switch off', async () => {
		// With the switch off no page hears a change: none is real to it.
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow();
		await settle();
		changed(false);
		expect(fireWarm(key, fire, 'stand-1')).toBeNull();
		expect(fire).toHaveBeenCalledTimes(1);
	});

	it('does not count a warm that was aborted as failed', async () => {
		// Swept as its page went, or its version left: nothing was
		// learned of it, and it is walked again when asked.
		let started!: () => void;
		const running = new Promise<void>((r) => (started = r));
		const fire = vi.fn(
			(_emit: unknown, signal: AbortSignal) =>
				new Promise<CreateSessionResponse>((_resolve, reject) => {
					started();
					signal.addEventListener('abort', () => reject(new Error('aborted')));
				})
		);
		const first = fireWarm(key, fire, 'stand-1');
		await running;
		clearBackgroundForShow('show-1');
		await expect(first).rejects.toThrow('aborted');
		await settle();
		expect(fireWarm(key, fire, 'stand-1')).not.toBeNull();
		expect(fire).toHaveBeenCalledTimes(2);
	});

	it('does not count a warm a click took over as failed', async () => {
		let started!: () => void;
		const running = new Promise<void>((r) => (started = r));
		const background = vi.fn(
			(_emit: unknown, signal: AbortSignal) =>
				new Promise<CreateSessionResponse>((_resolve, reject) => {
					started();
					signal.addEventListener('abort', () => reject(new Error('aborted')));
				})
		);
		const warm = fireWarm(key, background, 'stand-1');
		await running;
		// A click attaching to a started warm aborts it and fires its own.
		const click = getOrFire(
			key,
			() => Promise.reject(new Error('click failed')),
			() => {}
		);
		await expect(warm).rejects.toThrow('aborted');
		await expect(click).rejects.toThrow('click failed');
		await settle();
		// The click's own failure is the click's to say; the warm that
		// was aborted for it learned nothing.
		expect(fireWarm(key, background, 'stand-1')).not.toBeNull();
	});

	it('forgets the failures of a show swept as its page goes', async () => {
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow();
		await settle();
		clearForShow('show-1');
		expect(fireWarm(key, fire, 'stand-1')).not.toBeNull();
	});

	it("forgets the failures of a show's warms swept for another show", async () => {
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow();
		await settle();
		clearBackgroundForShow('show-1');
		expect(fireWarm(key, fire, 'stand-1')).not.toBeNull();
	});

	it("forgets the failures of the versions left, and keeps the chosen version's", async () => {
		const standard = makeKey('show-1', 2, 'sub', 'standard');
		const uncensored = makeKey('show-1', 2, 'sub', 'uncensored');
		const fire = failing();
		await expect(fireWarm(standard, fire, 'stand-1')).rejects.toThrow();
		await expect(fireWarm(uncensored, fire, 'stand-1')).rejects.toThrow();
		await settle();
		clearBackgroundForOtherVersions('show-1', 'uncensored');
		expect(fireWarm(uncensored, fire, 'stand-1')).toBeNull();
		expect(fireWarm(standard, fire, 'stand-1')).not.toBeNull();
	});

	it("keeps another show's failures when one show is swept", async () => {
		const other = makeKey('show-10', 2, 'sub');
		const fire = failing();
		await expect(fireWarm(other, fire, 'stand-1')).rejects.toThrow();
		await settle();
		clearForShow('show-1');
		expect(fireWarm(other, fire, 'stand-1')).toBeNull();
	});

	it('walks a warm that failed again once a click has played it since', async () => {
		// The click's session is kept: the warm takes it, walking nothing.
		const fire = failing();
		await expect(fireWarm(key, fire, 'stand-1')).rejects.toThrow();
		await settle();
		await getOrFire(
			key,
			() => Promise.resolve(answer('clicked')),
			() => {}
		);
		await expect(fireWarm(key, fire, 'stand-1')).resolves.toEqual(answer('clicked'));
		expect(fire).toHaveBeenCalledTimes(1);
	});
});
