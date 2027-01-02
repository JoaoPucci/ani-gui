// Waiting for a provider's account to move, and giving the wait up.

import { describe, expect, it } from 'vitest';

import { AccountChanges } from './account-changes';

/** Whether `p` has settled after the microtasks so far. */
async function settled(p: Promise<void>): Promise<boolean> {
	let done = false;
	void p.then(() => (done = true));
	for (let i = 0; i < 5; i++) await Promise.resolve();
	return done;
}

describe('AccountChanges', () => {
	it("wakes a provider's waiters at its next change, and no other provider's", async () => {
		const changes = new AccountChanges();
		const anilist = changes.next('anilist');
		const mal = changes.next('mal');
		changes.notify('anilist');
		expect(await settled(anilist)).toBe(true);
		expect(await settled(mal)).toBe(false);
	});

	it('lets a waiter whose signal aborts go at once, before any change', async () => {
		const changes = new AccountChanges();
		const listen = new AbortController();
		const given = changes.next('anilist', listen.signal);
		const kept = changes.next('anilist');
		expect(await settled(given)).toBe(false);
		listen.abort();
		expect(await settled(given)).toBe(true);
		expect(await settled(kept), 'another waiter stays').toBe(false);
		changes.notify('anilist');
		expect(await settled(kept)).toBe(true);
	});

	it('lets a waiter go at once when its signal has already aborted', async () => {
		const changes = new AccountChanges();
		const listen = new AbortController();
		listen.abort();
		expect(await settled(changes.next('anilist', listen.signal))).toBe(true);
	});
});
