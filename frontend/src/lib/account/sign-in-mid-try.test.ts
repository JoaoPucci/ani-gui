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
import { SETTLE_CAP_MS, StillChangingError } from './account-settle';
import { pushWatchedToTrackers } from './push-watched';
import { removeEntryAcrossTrackers, setEntryAcrossTrackers } from './set-entry';
import { accountStore } from './store.svelte';
import { toastStore } from '$lib/toasts/store.svelte';
import type { HeldWrite, WriteField } from './save-when-allowed';
import type { EntryView, PersistedAccount, Provider } from './types';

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

describe('a progress save whose bearer is being read when a sign-in starts, ending another way', () => {
	/** The save, its bearer read held until the sign-in has started. */
	async function midTry() {
		const bearer = deferred<string | null>();
		let reads = 0;
		const updateProgress = vi.fn(async () => null);
		const reportFailure = vi.fn();
		const done = pushWatchedToTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => (++reads === 2 ? bearer.promise : `tok-${reads}`),
				updateProgress,
				reportFailure,
				runWrite: runUnder('u1')
			},
			'704',
			5
		);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnecting('anilist');
		bearer.resolve('tok-before');
		await vi.advanceTimersByTimeAsync(1000);
		return { done, updateProgress, reportFailure };
	}

	it('is let go of without a word when the sign-in ends on another user', async () => {
		const { done, updateProgress, reportFailure } = await midTry();
		accountStore.setConnected('anilist', as('u2'));
		await vi.advanceTimersByTimeAsync(0);
		await done;
		expect(updateProgress).not.toHaveBeenCalled();
		expect(reportFailure).not.toHaveBeenCalled();
	});

	it('is not saved, and said to have failed, when the sign-in is still open at the cap', async () => {
		const { done, updateProgress, reportFailure } = await midTry();
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS);
		await done;
		expect(updateProgress).not.toHaveBeenCalled();
		expect(reportFailure).toHaveBeenCalledTimes(1);
		expect(reportFailure.mock.calls[0][1]).toBeInstanceOf(StillChangingError);
	});
});

describe('a list-editor save whose tracker row is being read when a sign-in starts', () => {
	const save = { status: 'paused' as const, statusChanged: true, progress: 5 };

	it('waits for the sign-in, reads the row again, and is written when it ends on the same user', async () => {
		const row = deferred<EntryView | null>();
		let reads = 0;
		const getEntry = vi.fn(() =>
			++reads === 1
				? row.promise
				: Promise.resolve<EntryView | null>({ status: 'watching', progress: 3 })
		);
		const setEntry = vi.fn(async () => null);
		let bearers = 0;
		const done = setEntryAcrossTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => `tok-${++bearers}`,
				getEntry,
				setEntry,
				runWrite: runUnder('u1')
			},
			'701',
			save
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(reads, 'the try is reading the row').toBe(1);
		accountStore.setConnecting('anilist');
		row.resolve({ status: 'watching', progress: 3 });
		await vi.advanceTimersByTimeAsync(30_000);
		expect(setEntry, 'nothing is written while the sign-in is under way').not.toHaveBeenCalled();
		accountStore.setConnected('anilist', as('u1'));
		await vi.advanceTimersByTimeAsync(0);
		await done;
		expect(reads, 'the row is read again after the sign-in').toBe(2);
		expect(setEntry).toHaveBeenCalledTimes(1);
		expect(setEntry).toHaveBeenCalledWith(
			'anilist',
			`tok-${bearers}`,
			expect.objectContaining({ kitsu_id: '701', status: 'paused' })
		);
	});

	it('waits for a sign-in that starts while its bearer is read, and is written after it', async () => {
		const bearer = deferred<string | null>();
		let bearers = 0;
		const setEntry = vi.fn(async () => null);
		const done = setEntryAcrossTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => (++bearers === 2 ? bearer.promise : `tok-${bearers}`),
				getEntry: async () => ({ status: 'watching', progress: 3 }),
				setEntry,
				runWrite: runUnder('u1')
			},
			'702',
			save
		);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnecting('anilist');
		bearer.resolve('tok-before');
		await vi.advanceTimersByTimeAsync(30_000);
		expect(setEntry).not.toHaveBeenCalled();
		accountStore.setConnected('anilist', as('u1'));
		await vi.advanceTimersByTimeAsync(0);
		await done;
		expect(setEntry).toHaveBeenCalledTimes(1);
	});

	it('removes the row once a sign-in that started while it was read ends on the same user', async () => {
		const row = deferred<EntryView | null>();
		let reads = 0;
		const removeEntry = vi.fn(async () => {});
		const done = removeEntryAcrossTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => 'tok',
				getEntry: () =>
					++reads === 1
						? row.promise
						: Promise.resolve<EntryView | null>({ status: 'watching', progress: 3 }),
				removeEntry,
				runWrite: runUnder('u1')
			},
			'703'
		);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnecting('anilist');
		row.resolve({ status: 'watching', progress: 3 });
		await vi.advanceTimersByTimeAsync(30_000);
		expect(removeEntry).not.toHaveBeenCalled();
		accountStore.setConnected('anilist', as('u1'));
		await vi.advanceTimersByTimeAsync(0);
		await done;
		expect(reads, 'the row is read again after the sign-in').toBe(2);
		expect(removeEntry).toHaveBeenCalledTimes(1);
	});
});
