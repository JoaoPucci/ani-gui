import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the live-store collaborators so syncSetEntry / syncRemoveEntry are
// the only real code under test: read connected providers off the store,
// resolve each bearer via fresh-bearer, delegate to the (already-tested)
// pure fan-out, then invalidate the Watch Later snapshot per provider.
/** The row a tracker answers a write with: the show at `progress`. */
function written(progress: number): ListEntry {
	return {
		provider: 'anilist',
		media_id: 1,
		mal_id: null,
		status: 'watching',
		progress_episodes: progress,
		score_0_to_100: null,
		updated_at_epoch_s: 0,
		title: 'Title'
	};
}

const { getEntry, setEntry, removeEntry, invalidateWatchLater, byProvider, trackerCallFailed } =
	vi.hoisted(() => ({
		trackerCallFailed: vi.fn(async () => {}),
		// Default getEntry → an existing entry, so the remove path (which only
		// counts trackers that had the row) and the set path both have a row to
		// act on. Individual tests override the resolved value as needed.
		getEntry: vi.fn<typeof EntryApi.getEntry>(async () => ({
			status: 'watching',
			progress: 3
		})),
		setEntry: vi.fn<typeof EntryApi.setEntry>(async () => written(3)),
		removeEntry: vi.fn<typeof EntryApi.removeEntry>(async () => undefined),
		invalidateWatchLater: vi.fn(),
		byProvider: {} as Record<
			string,
			{ kind: string; account?: { access_token: string; user_id?: string } }
		>
	}));
// Who waits on the store's next account change (`nextChange`).
const changeWaiters = vi.hoisted(() => [] as (() => void)[]);
vi.mock('./entry-api', () => ({ getEntry, setEntry, removeEntry }));
vi.mock('./api', () => ({
	refreshTokens: vi.fn<typeof AccountApi.refreshTokens>(),
	persistAccount: vi.fn<typeof AccountApi.persistAccount>(async () => ({ ok: true }))
}));
vi.mock('./watch-later-refresh', () => ({ invalidateWatchLater }));
vi.mock('./tracker-failure', () => ({ trackerCallFailed }));
vi.mock('./store.svelte', () => ({
	accountStore: {
		get connected() {
			return Object.keys(byProvider).filter((p) => byProvider[p].kind === 'connected');
		},
		get byProvider() {
			return byProvider;
		},
		accountGeneration: { anilist: 0, mal: 0, inhouse: 0 } as Record<string, number>,
		accountChanging: { anilist: false, mal: false, inhouse: false } as Record<string, boolean>,
		// The account a change under way began from, as `beginAccountChange`
		// records it; set by the cases that start one.
		changeOrigin: { anilist: null, mal: null, inhouse: null } as Record<
			string,
			{ access_token: string; user_id: string } | null
		>,
		nextChange: () => new Promise<void>((resolve) => changeWaiters.push(resolve)),
		setConnected: vi.fn()
	}
}));

import { syncRemoveEntry, syncSetEntry } from './set-entry';
import { saveWhenTrackerAllows } from './busy-save';
import { toastStore } from '$lib/toasts/store.svelte';
import { accountStore } from './store.svelte';
import { m } from '$lib/paraglide/messages';
import { listChanges, type ListChange } from './list-changes';
import { SupersededError } from './save-when-allowed';

import type * as AccountApi from './api';
import type * as EntryApi from './entry-api';
import type { ListEntry } from './types';
import { wire } from '$lib/testing/wire-answers';
import type { AniErrorPayload } from '../api';
/** The backend holding a write back: 429 with the wait, by shape (the
 *  api module is mocked here). */
const refused = (secs: number) =>
	Object.assign(new Error('rate limited'), {
		status: 429,
		detail: wire<AniErrorPayload>({ kind: 'rate_limited', retry_after_secs: secs })
	});

/** A 0 s wait: the notice says the save is going now. */
const busyNotice = () => m.account_busy_saving_now({ provider: m.account_provider_anilist() });

/** The messages pushed to the toast stack while `run` goes. */
async function noticesDuring<T>(run: () => Promise<T>): Promise<{ out: T; pushed: string[] }> {
	const push = vi.spyOn(toastStore, 'push');
	try {
		const out = await run();
		return { out, pushed: push.mock.calls.map(([args]) => args.message) };
	} finally {
		push.mockRestore();
	}
}

beforeEach(() => {
	trackerCallFailed.mockClear();
	getEntry.mockClear();
	getEntry.mockResolvedValue({ status: 'watching', progress: 3 });
	setEntry.mockReset();
	setEntry.mockResolvedValue(written(3));
	removeEntry.mockReset();
	removeEntry.mockResolvedValue(undefined);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	invalidateWatchLater.mockClear();
	for (const k of Object.keys(byProvider)) delete byProvider[k];
});

describe('syncSetEntry', () => {
	it('fans the edit to every connected tracker and invalidates Watch Later', async () => {
		// Adding (no row on either tracker) → status is written to each.
		getEntry.mockResolvedValue(null);
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		const out = await syncSetEntry('kitsu-12', {
			status: 'watching',
			statusChanged: false,
			progress: 3
		});
		expect(out).toEqual({ written: 2, failed: 0 });
		expect(setEntry).toHaveBeenCalledWith('anilist', 'tok-a', {
			kitsu_id: 'kitsu-12',
			status: 'watching',
			progress: 3
		});
		expect(invalidateWatchLater).toHaveBeenCalledTimes(2);
	});

	it('no-ops with no connected provider', async () => {
		expect(
			await syncSetEntry('kitsu-12', { status: 'planning', statusChanged: false, progress: 0 })
		).toEqual({ written: 0, failed: 0 });
		expect(setEntry).not.toHaveBeenCalled();
	});

	it('says a save a tracker did not take, with the bearer it was sent with', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const error = new Error('offline');
		setEntry.mockRejectedValue(error);
		await syncSetEntry('kitsu-12', { status: 'watching', statusChanged: false, progress: 4 });
		expect(trackerCallFailed).toHaveBeenCalledWith('anilist', 'list save', error, 'tok-a');
	});
});

describe('syncRemoveEntry', () => {
	it('says a removal a tracker did not take, with the bearer it was sent with', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const error = new Error('offline');
		removeEntry.mockRejectedValue(error);
		await syncRemoveEntry('kitsu-12');
		expect(trackerCallFailed).toHaveBeenCalledWith('anilist', 'list removal', error, 'tok-a');
	});

	it('removes from every connected tracker and invalidates Watch Later', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const out = await syncRemoveEntry('kitsu-12');
		expect(out).toEqual({ removed: 1, failed: 0 });
		expect(removeEntry).toHaveBeenCalledWith('anilist', 'tok-a', 'kitsu-12');
		expect(invalidateWatchLater).toHaveBeenCalledTimes(1);
	});
});

describe('a save the tracker holds back', () => {
	it('waits it out with a notice, re-reads, and lands', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(0));
		const { out, pushed } = await noticesDuring(() =>
			syncSetEntry('kitsu-12', { status: 'dropped', statusChanged: true, progress: 3 })
		);
		expect(out).toEqual({ written: 1, failed: 0 });
		expect(setEntry).toHaveBeenCalledTimes(2);
		// The retry decides off a fresh read of the tracker's row.
		expect(getEntry).toHaveBeenCalledTimes(2);
		expect(pushed).toContain(busyNotice());
		// Landed: the notice is down.
		expect(toastStore.items.map((t) => t.message)).not.toContain(busyNotice());
	});

	it('waits out a removal the same way', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		removeEntry.mockRejectedValueOnce(refused(0));
		const { out, pushed } = await noticesDuring(() => syncRemoveEntry('kitsu-12'));
		expect(out).toEqual({ removed: 1, failed: 0 });
		expect(removeEntry).toHaveBeenCalledTimes(2);
		expect(pushed).toContain(busyNotice());
		expect(toastStore.items.map((t) => t.message)).not.toContain(busyNotice());
	});
});

describe('a save the tracker keeps refusing', () => {
	it('fails rate-limited once every attempt was refused', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValue(refused(0));
		const out = await syncSetEntry('kitsu-12', {
			status: 'dropped',
			statusChanged: true,
			progress: 3
		});
		expect(out).toEqual({ written: 0, failed: 1, rateLimited: true });
		expect(setEntry).toHaveBeenCalledTimes(4);
	});

	it('fails without another attempt on a failure that is not a rate limit', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(0)).mockRejectedValueOnce(new Error('offline'));
		const out = await syncSetEntry('kitsu-12', {
			status: 'dropped',
			statusChanged: true,
			progress: 3
		});
		expect(out).toEqual({ written: 0, failed: 1 });
		expect(setEntry).toHaveBeenCalledTimes(2);
	});
});

describe('a held save a newer write replaces', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('is neither written nor failed, and says it was superseded', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-12', { status: 'dropped', statusChanged: true, progress: 5 });
		await vi.advanceTimersByTimeAsync(0);
		await syncSetEntry('kitsu-12', { status: 'watching', statusChanged: true, progress: 6 });
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(setEntry).toHaveBeenCalledTimes(2);
	});
});

describe('a held save a newer write covers in part', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('re-sends only the status when a progress-only write landed during the wait', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-30', { status: 'paused', statusChanged: true, progress: 5 });
		await vi.advanceTimersByTimeAsync(0);
		// The progress write-back of a watched episode, for the same show.
		await saveWhenTrackerAllows('anilist', 'kitsu-30', async () => null, ['progress']);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 1, failed: 0 });
		expect(setEntry).toHaveBeenLastCalledWith('anilist', 'tok-a', {
			kitsu_id: 'kitsu-30',
			status: 'paused'
		});
	});

	it('re-sends only the status when a later save left the status alone', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-31', { status: 'dropped', statusChanged: true, progress: 5 });
		await vi.advanceTimersByTimeAsync(0);
		await syncSetEntry('kitsu-31', { status: 'watching', statusChanged: false, progress: 6 });
		await vi.advanceTimersByTimeAsync(1000);
		await held;
		expect(setEntry).toHaveBeenLastCalledWith('anilist', 'tok-a', {
			kitsu_id: 'kitsu-31',
			status: 'dropped'
		});
	});

	it('is not sent when a newer write starts between its re-read and its write', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		let reads = 0;
		getEntry.mockImplementation(async () => {
			reads += 1;
			// The re-sent attempt's read: a newer save of the whole entry
			// starts while it is out.
			if (reads === 2) {
				void saveWhenTrackerAllows('anilist', 'kitsu-32', async () => null, ['status', 'progress']);
			}
			return { status: 'watching', progress: 3 };
		});
		const held = syncSetEntry('kitsu-32', { status: 'dropped', statusChanged: true, progress: 5 });
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(setEntry).toHaveBeenCalledTimes(1);
	});
});

describe('a held removal a newer write covers in part', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('is superseded rather than sent, since it cannot go in part', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		removeEntry.mockRejectedValueOnce(refused(1));
		const held = syncRemoveEntry('kitsu-40');
		await vi.advanceTimersByTimeAsync(0);
		await saveWhenTrackerAllows('anilist', 'kitsu-40', async () => null, ['progress']);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ removed: 0, failed: 0, superseded: true });
		expect(removeEntry).toHaveBeenCalledTimes(1);
	});
});

describe('a held completion a newer write covers the episode of', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('is dropped whole rather than re-sent without its episode', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-70', {
			status: 'completed',
			statusChanged: true,
			progress: 12,
			total: 12
		});
		await vi.advanceTimersByTimeAsync(0);
		await saveWhenTrackerAllows('anilist', 'kitsu-70', async () => null, ['progress']);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(setEntry).toHaveBeenCalledTimes(1);
	});
});

describe('a held write whose tracker account changes during the wait', () => {
	afterEach(() => {
		vi.useRealTimers();
		accountStore.accountGeneration.anilist = 0;
		accountStore.accountChanging.anilist = false;
	});

	const save = { status: 'dropped' as const, statusChanged: true, progress: 5 };

	it('is neither read nor sent again when the account is disconnected or switched', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-40', save);
		await vi.advanceTimersByTimeAsync(0);
		// The user disconnects AniList and signs in as someone else.
		accountStore.accountGeneration.anilist += 1;
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-b', user_id: 'u-b' } };
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(getEntry).toHaveBeenCalledTimes(1);
		expect(setEntry).toHaveBeenCalledTimes(1);
		expect(toastStore.items.filter((t) => t.kind === 'info')).toEqual([]);
	});

	it('is not sent while the account is being changed, and is once the change ends on the same user', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-41', save);
		let outcome: unknown = undefined;
		void held.then((o) => (outcome = o));
		await vi.advanceTimersByTimeAsync(0);
		accountStore.accountChanging.anilist = true;
		await vi.advanceTimersByTimeAsync(1000 + 30_000);
		expect(setEntry, 'nothing is sent while the change is under way').toHaveBeenCalledTimes(1);
		expect(outcome, 'the save waits for the change').toBeUndefined();
		accountStore.accountChanging.anilist = false;
		for (const wake of changeWaiters.splice(0)) wake();
		await vi.advanceTimersByTimeAsync(0);
		expect(await held).toEqual({ written: 1, failed: 0 });
		expect(setEntry).toHaveBeenCalledTimes(2);
	});

	it('is not written when the account changes while its re-sent read is out', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		let reads = 0;
		getEntry.mockImplementation(async () => {
			reads += 1;
			if (reads === 2) byProvider.anilist = { kind: 'disconnected' };
			return { status: 'watching', progress: 3 };
		});
		const held = syncSetEntry('kitsu-42', save);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(setEntry).toHaveBeenCalledTimes(1);
	});

	it('re-sends with the bearer the same account holds by then', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-43', save);
		await vi.advanceTimersByTimeAsync(0);
		// A refresh of the same account's token. The store's setConnected
		// moves the generation on for it, though the account is the same.
		accountStore.accountGeneration.anilist += 1;
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a2', user_id: 'u-a' } };
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 1, failed: 0 });
		expect(setEntry).toHaveBeenLastCalledWith('anilist', 'tok-a2', expect.anything());
	});

	it('removes nothing once the account has changed', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		removeEntry.mockRejectedValueOnce(refused(1));
		const held = syncRemoveEntry('kitsu-44');
		await vi.advanceTimersByTimeAsync(0);
		byProvider.anilist = { kind: 'disconnected' };
		await vi.advanceTimersByTimeAsync(1000);
		await held;
		expect(removeEntry).toHaveBeenCalledTimes(1);
	});
});

/** The mocked store's record of the account a change began from. */
const origin = (accountStore as unknown as { changeOrigin: Record<string, unknown> }).changeOrigin;

/** A disconnect of AniList begins, from the account `byProvider` holds. */
function beginDisconnect() {
	accountStore.accountChanging.anilist = true;
	const account = byProvider.anilist?.account;
	origin.anilist = account
		? { access_token: account.access_token, user_id: account.user_id ?? '' }
		: null;
}

/** The change of AniList resolves: `beginDisconnect` undone. */
function changeResolved() {
	accountStore.accountChanging.anilist = false;
	origin.anilist = null;
	for (const wake of changeWaiters.splice(0)) wake();
}

describe('a held write and the account around it, further', () => {
	afterEach(() => {
		vi.useRealTimers();
		changeResolved();
	});

	const save = { status: 'dropped' as const, statusChanged: true, progress: 5 };

	it('is not sent when it starts while a disconnect is under way that then completes', async () => {
		// The save fires while a disconnect is under way: the tracker is
		// still listed, and the save waits for the disconnect, which takes
		// the account it was made for.
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		beginDisconnect();
		const held = syncSetEntry('kitsu-60', save);
		await vi.advanceTimersByTimeAsync(0);
		byProvider.anilist = { kind: 'disconnected' };
		changeResolved();
		await vi.advanceTimersByTimeAsync(1000);
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(getEntry).not.toHaveBeenCalled();
		expect(setEntry).not.toHaveBeenCalled();
	});

	it('is still sent after the account is marked expired, the same user behind it', async () => {
		// The account page's hydrate marks a past-expiry token expired
		// before its refresh restores it: the account has not changed.
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const held = syncSetEntry('kitsu-61', save);
		await vi.advanceTimersByTimeAsync(0);
		byProvider.anilist = { kind: 'expired', account: { access_token: 'tok-a', user_id: 'u-a' } };
		await vi.advanceTimersByTimeAsync(1000);
		await held;
		expect(setEntry).toHaveBeenCalledTimes(2);
	});
});

describe('a write whose account goes before it starts', () => {
	it('is not sent when the disconnect completes while its bearer is resolved', async () => {
		// The fan-out has listed the tracker; the disconnect finishes in
		// the await for its bearer, which still hands back the old token.
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const held = syncSetEntry('kitsu-70', {
			status: 'dropped' as const,
			statusChanged: true,
			progress: 5
		});
		byProvider.anilist = { kind: 'disconnected' };
		expect(await held).toEqual({ written: 0, failed: 0, superseded: true });
		expect(getEntry).not.toHaveBeenCalled();
		expect(setEntry).not.toHaveBeenCalled();
	});

	it('removes nothing when the disconnect completes while its bearer is resolved', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const held = syncRemoveEntry('kitsu-71');
		byProvider.anilist = { kind: 'disconnected' };
		await held;
		expect(getEntry).not.toHaveBeenCalled();
		expect(removeEntry).not.toHaveBeenCalled();
	});

	it('is not sent for another user who signed in while its bearer is resolved', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const held = syncSetEntry('kitsu-72', {
			status: 'dropped' as const,
			statusChanged: true,
			progress: 5
		});
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-b', user_id: 'u-b' } };
		await held;
		expect(setEntry).not.toHaveBeenCalled();
	});
});

describe('a write made mid-change is the newer write', () => {
	afterEach(() => {
		vi.useRealTimers();
		changeResolved();
	});

	it('is the one sent once the change ends on the same user, and the older held write is not', async () => {
		// An older save waits; the user saves again while a disconnect is
		// under way, and that save waits for the disconnect. The disconnect
		// then fails and the account stays: the newer save goes, and the
		// older one must not put back what the user changed since.
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValueOnce(refused(1));
		const older = syncSetEntry('kitsu-80', {
			status: 'dropped' as const,
			statusChanged: true,
			progress: 5
		});
		await vi.advanceTimersByTimeAsync(0);
		beginDisconnect();
		const newer = syncSetEntry('kitsu-80', {
			status: 'watching' as const,
			statusChanged: true,
			progress: 6
		});
		await vi.advanceTimersByTimeAsync(5000);
		expect(
			setEntry,
			'nothing more is sent while the disconnect is under way'
		).toHaveBeenCalledTimes(1);
		changeResolved();
		await vi.advanceTimersByTimeAsync(1000);
		expect(await older).toEqual({ written: 0, failed: 0, superseded: true });
		expect(await newer).toMatchObject({ written: 1, failed: 0 });
		expect(setEntry).toHaveBeenCalledTimes(2);
		expect(setEntry.mock.calls[1][2]).toMatchObject({ kitsu_id: 'kitsu-80', progress: 6 });
	});
});

describe('the views a settled editor write tells', () => {
	async function announcedDuring(run: () => Promise<unknown>): Promise<ListChange[]> {
		const heard: ListChange[] = [];
		const stop = listChanges.subscribe((c) => heard.push(c));
		try {
			await run();
		} finally {
			stop();
		}
		return heard;
	}

	it('are told once a save settles, with every tracker it reached', async () => {
		getEntry.mockResolvedValue(null);
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		setEntry.mockImplementation(async (provider) => {
			if (provider === 'mal') throw new Error('offline');
			return written(0);
		});
		const heard = await announcedDuring(() =>
			syncSetEntry('kitsu-12', { status: 'planning', statusChanged: true, progress: 0 })
		);
		expect(heard).toEqual([
			{ kitsuId: 'kitsu-12', providers: ['anilist', 'mal'], landed: ['anilist'], source: 'editor' }
		]);
	});

	it('are told once a removal settles', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const heard = await announcedDuring(() => syncRemoveEntry('kitsu-12'));
		expect(heard).toEqual([
			{ kitsuId: 'kitsu-12', providers: ['anilist'], landed: ['anilist'], source: 'editor' }
		]);
	});

	it('are told nothing for a save every tracker dropped unsent', async () => {
		getEntry.mockResolvedValue(null);
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		setEntry.mockRejectedValue(new SupersededError());
		const heard = await announcedDuring(() =>
			syncSetEntry('kitsu-12', { status: 'planning', statusChanged: true, progress: 0 })
		);
		expect(heard).toEqual([]);
	});
});
