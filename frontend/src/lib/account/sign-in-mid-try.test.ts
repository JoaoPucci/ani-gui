// A tracker save whose try is already under way when a sign-in starts:
// the try is between the decision that it may go and the write itself —
// reading the bearer, or the editor's re-read of the tracker's row — and
// the viewer presses "Sign in again" on an expired sign-in. The try waits
// for the sign-in to settle, as one about to start does
// (busy-save-sign-in.test.ts), and decides then. Driven through the
// fan-outs with the real ledger and the real account store; the network
// calls are the case's.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { saveWhenTrackerAllows } from './busy-save';
import { pushWatchedToTrackers } from './push-watched';
import { accountStore } from './store.svelte';
import { toastStore } from '$lib/toasts/store.svelte';
import type { HeldWrite, WriteField } from './save-when-allowed';
import type { PersistedAccount, Provider } from './types';

const as = (user_id: string): PersistedAccount => ({
	access_token: `tok-${user_id}`,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id,
	username: 'u',
	avatar_url: null
});

function deferred<T>() {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

/** Each provider's write, run through the ledger under the user the
 *  tracker was listed under as the fan-out started. */
const runUnder =
	(user: string) =>
	<T>(
		provider: Provider,
		kitsuId: string,
		attempt: (held: HeldWrite) => Promise<T>,
		fields?: readonly WriteField[]
	) =>
		saveWhenTrackerAllows(provider, kitsuId, attempt, fields, { user });

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	accountStore.setExpired('anilist', as('u1'));
});
afterEach(() => {
	accountStore.setDisconnected('anilist');
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.useRealTimers();
});

describe('a progress save whose bearer is being read when a sign-in starts', () => {
	it('waits for the sign-in, and is sent with the bearer it ends on when it ends on the same user', async () => {
		const bearer = deferred<string | null>();
		let reads = 0;
		const updateProgress = vi.fn(async () => null);
		const done = pushWatchedToTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => (++reads === 2 ? bearer.promise : `tok-${reads}`),
				updateProgress,
				runWrite: runUnder('u1')
			},
			'700',
			5
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(reads, 'the try is reading its bearer').toBe(2);
		accountStore.setConnecting('anilist');
		bearer.resolve('tok-before');
		await vi.advanceTimersByTimeAsync(30_000);
		expect(updateProgress, 'nothing is sent while the sign-in is under way').not.toHaveBeenCalled();
		accountStore.setConnected('anilist', { ...as('u1'), access_token: 'tok-after' });
		await vi.advanceTimersByTimeAsync(0);
		await done;
		expect(updateProgress).toHaveBeenCalledTimes(1);
		expect(updateProgress).toHaveBeenCalledWith(
			'anilist',
			`tok-${reads}`,
			expect.objectContaining({ kitsu_id: '700', progress: 5 })
		);
		expect(reads, 'the bearer is read again after the sign-in').toBeGreaterThan(2);
	});
});
