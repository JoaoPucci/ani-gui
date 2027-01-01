// A tracker save made while the tracker's account is in the middle of a
// change: the viewer watches the next episode, or saves the list
// editor, while "Sign in again" is under way, or while a disconnect is.
// The save waits for the change to settle, as one already waiting does
// (busy-save-sign-in.test.ts), and is sent only when the account ends
// as the user the tracker had when the change began.
//
// Driven through the live fan-outs with the real account store and the
// real ledger; only the backend calls are the case's.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { updateProgress, getEntry, setEntry, removeEntry } = vi.hoisted(() => ({
	removeEntry: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
	updateProgress: vi.fn<(...args: unknown[]) => Promise<null>>(async () => null),
	getEntry: vi.fn<(...args: unknown[]) => Promise<{ status: string; progress: number }>>(
		async () => ({ status: 'watching', progress: 3 })
	),
	setEntry: vi.fn<(...args: unknown[]) => Promise<ListEntry>>(async () => ({
		provider: 'anilist',
		media_id: 1,
		mal_id: null,
		status: 'paused',
		progress_episodes: 3,
		score_0_to_100: null,
		updated_at_epoch_s: 0,
		title: 'Title'
	}))
}));
vi.mock('./api', async (original) => ({
	...(await original<typeof import('./api')>()),
	updateProgress
}));
vi.mock('./entry-api', async (original) => ({
	...(await original<typeof import('./entry-api')>()),
	getEntry,
	setEntry,
	removeEntry
}));

import { syncWatchedToTrackers } from './push-watched';
import { syncRemoveEntry, syncSetEntry } from './set-entry';
import { accountStore } from './store.svelte';
import { SETTLE_CAP_MS } from './account-settle';
import { DROP_RETRY_GAPS_S } from './connection-drop';
import { __resetInFlightRefreshes } from './fresh-bearer';
import { toastStore } from '$lib/toasts/store.svelte';
import { m } from '$lib/paraglide/messages';
import type { ListEntry, PersistedAccount } from './types';

const as = (user_id: string, provider = 'anilist'): PersistedAccount => ({
	access_token: `${provider}-tok-${user_id}`,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id,
	username: 'u',
	avatar_url: null
});

const FRIEREN = { title: 'Frieren', single: false };
const anilist = () => m.account_provider_anilist();
const dropped = () =>
	Object.assign(new Error('unreachable'), {
		status: 503,
		detail: JSON.stringify({ kind: 'network', key: 'error.network.unreachable' })
	});
const said = () => toastStore.items.map((t) => t.message);
const retrying = (episode: number) =>
	m.account_unreached_retrying({ provider: anilist(), episode, title: 'Frieren' });
const failedWords = (episode: number): string[] => [
	m.account_unreached_failed({ provider: anilist(), episode, title: 'Frieren' }),
	m.account_progress_save_failed({ provider: anilist() })
];
/** The progress each AniList save carried, in the order they were sent. */
const progressSent = () =>
	updateProgress.mock.calls
		.filter((c) => c[0] === 'anilist')
		.map((c) => (c[2] as { progress: number }).progress);

beforeEach(() => {
	vi.useFakeTimers();
	updateProgress.mockReset().mockResolvedValue(null);
	getEntry.mockClear();
	setEntry.mockClear();
	removeEntry.mockClear();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	__resetInFlightRefreshes();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** AniList's sign-in found expired, and "Sign in again" under way. */
function signingInAgain() {
	accountStore.setExpired('anilist', as('u1'));
	accountStore.setConnecting('anilist');
}

describe('a progress save made while "Sign in again" is under way', () => {
	it('waits for the sign-in, and is sent once it ends on the same user', async () => {
		signingInAgain();
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(progressSent(), 'nothing is sent while the sign-in is under way').toEqual([]);
		accountStore.setConnected('anilist', as('u1'));
		await write;
		expect(progressSent()).toEqual([6]);
		expect(updateProgress.mock.calls[0][1]).toBe('anilist-tok-u1');
		expect(said()).toEqual([]);
	});

	it('is the one that lands when an older save waits on the same sign-in', async () => {
		accountStore.setConnected('anilist', as('u1'));
		updateProgress.mockRejectedValueOnce(dropped());
		const older = syncWatchedToTrackers('42', 5, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(0);
		expect(said()).toEqual([retrying(5)]);

		signingInAgain();
		const newer = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + 10_000);
		expect(progressSent(), 'nothing more is sent during the sign-in').toEqual([5]);

		accountStore.setConnected('anilist', as('u1'));
		await Promise.all([older, newer]);
		expect(progressSent(), 'the newest episode reaches AniList, and only it').toEqual([5, 6]);
		expect(said(), "the older save's notice is gone, and nothing says a save failed").toEqual([]);
	});

	it('is not saved, and said so, when the sign-in is still open at the cap', async () => {
		signingInAgain();
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS + 1000);
		await write;
		expect(progressSent()).toEqual([]);
		expect(said()).toEqual([m.account_progress_save_failed({ provider: anilist() })]);
	});
});

describe('a progress save made while "Sign in again" is under way, ending another way', () => {
	it('is let go of without a word when the sign-in ends on another user', async () => {
		signingInAgain();
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setConnected('anilist', as('u2'));
		await write;
		expect(progressSent()).toEqual([]);
		expect(said()).toEqual([]);
	});

	it('is sent once a cancelled sign-in puts the expired one back, the same user behind it', async () => {
		signingInAgain();
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setExpired('anilist', as('u1'));
		await write;
		expect(progressSent()).toEqual([6]);
	});

	it('lets the older save go too when the sign-in ends on another user, and says nothing', async () => {
		accountStore.setConnected('anilist', as('u1'));
		updateProgress.mockRejectedValueOnce(dropped());
		const older = syncWatchedToTrackers('42', 5, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(0);
		signingInAgain();
		const newer = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + 1000);
		accountStore.setConnected('anilist', as('u2'));
		await Promise.all([older, newer]);
		expect(progressSent()).toEqual([5]);
		expect(said()).toEqual([]);
	});

	it('is not sent to a tracker on its first Connect, which had no account to begin from', async () => {
		accountStore.setConnecting('anilist');
		await syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		accountStore.setConnected('anilist', as('u1'));
		await vi.advanceTimersByTimeAsync(1000);
		expect(progressSent()).toEqual([]);
	});
});

describe('a progress save made while a disconnect is under way', () => {
	it('is let go of without a word once the disconnect completes', async () => {
		accountStore.setConnected('anilist', as('u1'));
		accountStore.beginAccountChange('anilist');
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setDisconnected('anilist');
		await write;
		expect(progressSent()).toEqual([]);
		expect(said()).toEqual([]);
	});

	it('is sent once the disconnect fails with the account kept', async () => {
		accountStore.setConnected('anilist', as('u1'));
		accountStore.beginAccountChange('anilist');
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(progressSent()).toEqual([]);
		accountStore.setError('anilist', m.account_disconnect_error_token_clear());
		await write;
		expect(progressSent()).toEqual([6]);
		const failed = failedWords(6);
		expect(said().filter((s) => failed.includes(s))).toEqual([]);
	});
});

describe('a list-editor save made while "Sign in again" is under way for one of its trackers', () => {
	it('waits for the sign-in and is written to that tracker once it ends on the same user', async () => {
		accountStore.setConnected('mal', as('m1', 'mal'));
		signingInAgain();
		const save = syncSetEntry('42', { status: 'paused', statusChanged: true, progress: 3 });
		await vi.advanceTimersByTimeAsync(30_000);
		const toAniList = () => setEntry.mock.calls.filter((c) => c[0] === 'anilist');
		expect(toAniList(), 'nothing is written to AniList during the sign-in').toEqual([]);
		accountStore.setConnected('anilist', as('u1'));
		const outcome = await save;
		expect(toAniList()).toHaveLength(1);
		expect(toAniList()[0][1]).toBe('anilist-tok-u1');
		expect(outcome).toMatchObject({ written: 2, failed: 0 });
	});
});

describe('a list-editor save made while "Sign in again" is under way, ending another way', () => {
	const save = { status: 'paused' as const, statusChanged: true, progress: 3 };
	const toAniList = () => setEntry.mock.calls.filter((c) => c[0] === 'anilist');

	it('is not saved, and counted failed, when the sign-in is still open at the cap', async () => {
		signingInAgain();
		const saving = syncSetEntry('42', save);
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS + 1000);
		expect(await saving).toEqual({ written: 0, failed: 1 });
		expect(toAniList()).toEqual([]);
	});

	it('is let go of, counted neither written nor failed, when the sign-in ends on another user', async () => {
		signingInAgain();
		const saving = syncSetEntry('42', save);
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setConnected('anilist', as('u2'));
		expect(await saving).toEqual({ written: 0, failed: 0, superseded: true });
		expect(toAniList()).toEqual([]);
		expect(getEntry, "the new account's row is not read for it").not.toHaveBeenCalled();
	});

	it('is written once a cancelled sign-in puts the expired one back, the same user behind it', async () => {
		signingInAgain();
		const saving = syncSetEntry('42', save);
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setExpired('anilist', as('u1'));
		expect(await saving).toMatchObject({ written: 1, failed: 0 });
		expect(toAniList()).toHaveLength(1);
		expect(toAniList()[0][1]).toBe('anilist-tok-u1');
	});
});

describe('a removal from the list made while "Sign in again" is under way', () => {
	const fromAniList = () => removeEntry.mock.calls.filter((c) => c[0] === 'anilist');

	it('waits for the sign-in, and removes the row once it ends on the same user', async () => {
		signingInAgain();
		const removing = syncRemoveEntry('42');
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fromAniList(), 'nothing is removed during the sign-in').toEqual([]);
		accountStore.setConnected('anilist', as('u1'));
		expect(await removing).toMatchObject({ removed: 1, failed: 0 });
		expect(fromAniList()).toHaveLength(1);
		expect(fromAniList()[0][1]).toBe('anilist-tok-u1');
	});

	it('removes nothing when the sign-in ends on another user', async () => {
		signingInAgain();
		const removing = syncRemoveEntry('42');
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setConnected('anilist', as('u2'));
		expect(await removing).toEqual({ removed: 0, failed: 0, superseded: true });
		expect(fromAniList()).toEqual([]);
		expect(getEntry).not.toHaveBeenCalled();
	});

	it('removes nothing, and is counted failed, when the sign-in is still open at the cap', async () => {
		signingInAgain();
		const removing = syncRemoveEntry('42');
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS + 1000);
		expect(await removing).toEqual({ removed: 0, failed: 1 });
		expect(fromAniList()).toEqual([]);
	});
});

// A save's first look at its bearer answers for the sign-in as it stood:
// none. The sign-in can settle before that answer is read, and the save
// is then decided by how it ended, as one that waited is.
describe('a save made as "Sign in again" settles while its bearer is looked up', () => {
	const renewed = (user_id: string): PersistedAccount => ({
		...as(user_id),
		access_token: `anilist-tok-${user_id}-new`
	});
	const toAniList = () => setEntry.mock.calls.filter((c) => c[0] === 'anilist');

	it('sends the progress with the bearer the sign-in ended on, the same user', async () => {
		signingInAgain();
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		accountStore.setConnected('anilist', renewed('u1'));
		await write;
		expect(progressSent()).toEqual([6]);
		expect(updateProgress.mock.calls[0][1]).toBe('anilist-tok-u1-new');
		expect(said()).toEqual([]);
	});

	it('lets the progress go without a word when the sign-in ended on another user', async () => {
		signingInAgain();
		const write = syncWatchedToTrackers('42', 6, null, false, FRIEREN);
		accountStore.setConnected('anilist', renewed('u2'));
		await write;
		expect(progressSent()).toEqual([]);
		expect(said()).toEqual([]);
	});

	it('writes the list-editor save with the bearer the sign-in ended on, the same user', async () => {
		signingInAgain();
		const saving = syncSetEntry('42', { status: 'paused', statusChanged: true, progress: 3 });
		accountStore.setConnected('anilist', renewed('u1'));
		expect(await saving).toMatchObject({ written: 1, failed: 0 });
		expect(toAniList()[0][1]).toBe('anilist-tok-u1-new');
	});

	it('counts the list-editor save neither written nor failed when the sign-in ended on another user', async () => {
		signingInAgain();
		const saving = syncSetEntry('42', { status: 'paused', statusChanged: true, progress: 3 });
		accountStore.setConnected('anilist', renewed('u2'));
		expect(await saving).toEqual({ written: 0, failed: 0, superseded: true });
		expect(toAniList()).toEqual([]);
	});

	it('removes the row with the bearer the sign-in ended on, the same user', async () => {
		signingInAgain();
		const removing = syncRemoveEntry('42');
		accountStore.setConnected('anilist', renewed('u1'));
		expect(await removing).toMatchObject({ removed: 1, failed: 0 });
		expect(removeEntry.mock.calls.filter((c) => c[0] === 'anilist')[0][1]).toBe(
			'anilist-tok-u1-new'
		);
	});
});
