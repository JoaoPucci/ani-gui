import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the live-store collaborators so the glue under test is the only
// real code: syncWatchedToTrackers must read the connected providers
// off the store, resolve each bearer via fresh-bearer, and delegate to
// the (already-tested) pure fan-out with the api updateProgress.
// `vi.hoisted` so the shared handles exist before the hoisted vi.mock
// factories run. The accounts here carry no refresh_token + a far-future
// expiry, so fresh-bearer's proactive-refresh branch never fires — it
// just returns the connected bearer. (refreshTokens/persistAccount are
// stubbed only because fresh-bearer imports them; the coalescing +
// refresh branches are unit-tested in fresh-bearer.test.ts.)
const { updateProgress, byProvider } = vi.hoisted(() => ({
	updateProgress: vi.fn<typeof AccountApi.updateProgress>(async () => null),
	byProvider: {} as Record<
		string,
		{
			kind: string;
			account?: {
				access_token: string;
				refresh_token?: string | null;
				expires_at_epoch_s?: number;
				user_id?: string;
			};
		}
	>
}));
vi.mock('./api', () => ({
	updateProgress,
	// What a refused bearer is an instance of (`renewal-failure.ts`).
	AccountApiError: class AccountApiError extends Error {
		constructor(
			public readonly status: number,
			public readonly detail: string
		) {
			super(`account api ${status}`);
		}
	},
	refreshTokens: vi.fn<typeof AccountApi.refreshTokens>(),
	persistAccount: vi.fn<typeof AccountApi.persistAccount>(async () => ({ ok: true }))
}));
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
		setConnected: vi.fn(),
		setExpired: vi.fn(),
		noteRenewalFailed: vi.fn()
	}
}));

import { syncWatchedToTrackers } from './push-watched';
import { saveWhenTrackerAllows, trackedWriteKeys } from './busy-save';
import { recordPlayed } from '$lib/play/owned-play';
import { toastStore } from '$lib/toasts/store.svelte';
import { accountStore } from './store.svelte';
import { m } from '$lib/paraglide/messages';
import { listChanges, type ListChange } from './list-changes';

import type * as AccountApi from './api';
import { wire } from '$lib/testing/wire-answers';
import type { AniErrorPayload } from '../api';
/** AniList holding a write back: 429 with the wait and the tracker
 *  that refused, by shape (the api module is mocked here). */
const refused = (secs: number) =>
	Object.assign(new Error('rate limited'), {
		status: 429,
		detail: wire<AniErrorPayload>({
			kind: 'rate_limited',
			retry_after_secs: secs,
			refused_by: 'anilist'
		})
	});

beforeEach(() => {
	updateProgress.mockReset();
	updateProgress.mockResolvedValue(null);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	for (const k of Object.keys(byProvider)) delete byProvider[k];
});

describe('syncWatchedToTrackers', () => {
	it('fans the just-watched episode out to every connected tracker', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		byProvider.inhouse = { kind: 'disconnected' };
		await syncWatchedToTrackers('kitsu-12', 7);
		expect(updateProgress).toHaveBeenCalledTimes(2);
		// Progress-only: a normal advance never sends a status override.
		expect(updateProgress).toHaveBeenCalledWith('anilist', 'tok-a', {
			kitsu_id: 'kitsu-12',
			progress: 7
		});
		expect(updateProgress).toHaveBeenCalledWith('mal', 'tok-m', {
			kitsu_id: 'kitsu-12',
			progress: 7
		});
	});

	it('no-ops when no provider is connected', async () => {
		await syncWatchedToTrackers('kitsu-12', 1);
		expect(updateProgress).not.toHaveBeenCalled();
	});

	it('holds a progress write AniList refuses, says so, and sends it when the wait ends', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(0)).mockResolvedValueOnce(null);
		const push = vi.spyOn(toastStore, 'push');
		await syncWatchedToTrackers('kitsu-12', 7);
		const pushed = push.mock.calls.map(([args]) => args.message);
		push.mockRestore();
		expect(updateProgress).toHaveBeenCalledTimes(2);
		// A 0 s wait says the save is going now, and the notice is down once
		// it landed.
		const now = m.account_busy_saving_now({ provider: m.account_provider_anilist() });
		expect(pushed).toContain(now);
		expect(toastStore.items.map((t) => t.message)).not.toContain(now);
	});

	it('tells the user a progress write that could not be saved', async () => {
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		updateProgress.mockRejectedValue(new Error('offline'));
		await syncWatchedToTrackers('kitsu-12', 7);
		const errors = toastStore.items.filter((t) => t.kind === 'error').map((t) => t.message);
		expect(errors).toEqual([
			m.account_progress_save_failed({ provider: m.account_provider_mal() })
		]);
	});

	it('says in the log why a progress write could not be saved, naming the tracker and never the bearer', async () => {
		// The toast is all the viewer gets; the log is all anyone gets
		// afterwards. A backend refusal names its status and error key.
		byProvider.anilist = {
			kind: 'connected',
			account: { access_token: 'tok-secret-a', user_id: 'u-a' }
		};
		updateProgress.mockRejectedValue(
			Object.assign(new Error('account api 422'), {
				status: 422,
				detail: wire<AniErrorPayload>({
					kind: 'tracker_rejected',
					key: 'error.account.tracker_rejected',
					status: 400
				} as unknown as AniErrorPayload)
			})
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await syncWatchedToTrackers('kitsu-12', 7);
		const lines = warn.mock.calls.map((args) => args.map(String).join(' '));
		warn.mockRestore();
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('anilist');
		expect(lines[0]).toContain('422');
		expect(lines[0]).toContain('error.account.tracker_rejected');
		expect(lines[0]).not.toContain('tok-secret-a');
	});

	it('says in the log a progress write that failed before the backend answered', async () => {
		// Nothing reached the backend, so its log has nothing: the
		// renderer's line is the only record of what went wrong.
		byProvider.mal = {
			kind: 'connected',
			account: { access_token: 'tok-secret-m', user_id: 'u-m' }
		};
		updateProgress.mockRejectedValue(new TypeError('Failed to fetch'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await syncWatchedToTrackers('kitsu-12', 7);
		const lines = warn.mock.calls.map((args) => args.map(String).join(' '));
		warn.mockRestore();
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('mal');
		expect(lines[0]).toContain('TypeError: Failed to fetch');
		expect(lines[0]).not.toContain('tok-secret-m');
	});

	it('ends an AniList sign-in whose bearer the progress write was refused for', async () => {
		// AniList carries no refresh token: a refused bearer is a sign-in
		// that ended, which the expired-session notice says.
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const { AccountApiError } = await import('./api');
		updateProgress.mockRejectedValue(
			new AccountApiError(401, '{"kind":"invalid_token","key":"error.stream.invalid_token"}')
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			await syncWatchedToTrackers('kitsu-12', 7);
			await vi.waitFor(() =>
				expect(accountStore.setExpired).toHaveBeenCalledWith(
					'anilist',
					expect.objectContaining({ access_token: 'tok-a' })
				)
			);
		} finally {
			warn.mockRestore();
		}
	});

	it('says nothing in the log of a write that landed', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await syncWatchedToTrackers('kitsu-12', 7);
		const calls = warn.mock.calls.length;
		warn.mockRestore();
		expect(calls).toBe(0);
	});
});

describe('a held progress write a newer one replaces', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('is not re-sent and is not reported as a failure', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const six = syncWatchedToTrackers('kitsu-12', 6);
		await vi.advanceTimersByTimeAsync(0);
		await syncWatchedToTrackers('kitsu-12', 4);
		await vi.advanceTimersByTimeAsync(1000);
		await six;
		const sent = updateProgress.mock.calls.map((c) => (c as unknown[])[2]);
		expect(sent).toEqual([
			{ kitsu_id: 'kitsu-12', progress: 6 },
			{ kitsu_id: 'kitsu-12', progress: 4 }
		]);
		expect(toastStore.items.filter((t) => t.kind === 'error')).toEqual([]);
	});
});

describe('a held finale a newer progress write covers', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('is dropped whole: its completion does not travel without its episode', async () => {
		// The backend only lets `completed` through beside the episode it
		// checks against the tracker's own total; a completion re-sent alone
		// would skip that check.
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const finale = syncWatchedToTrackers('kitsu-50', 12, 12, true);
		await vi.advanceTimersByTimeAsync(0);
		await syncWatchedToTrackers('kitsu-50', 11);
		await vi.advanceTimersByTimeAsync(1000);
		await finale;
		const sent = updateProgress.mock.calls.map((c) => (c as unknown[])[2]);
		expect(sent).toEqual([
			{ kitsu_id: 'kitsu-50', progress: 12, status: 'completed' },
			{ kitsu_id: 'kitsu-50', progress: 11 }
		]);
		expect(toastStore.items.filter((t) => t.kind === 'error')).toEqual([]);
	});

	it('keeps its episode when a newer write covered only the status', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const finale = syncWatchedToTrackers('kitsu-51', 12, 12, true);
		await vi.advanceTimersByTimeAsync(0);
		await saveWhenTrackerAllows('anilist', 'kitsu-51', async () => null, ['status']);
		await vi.advanceTimersByTimeAsync(1000);
		await finale;
		expect(updateProgress).toHaveBeenLastCalledWith('anilist', 'tok-a', {
			kitsu_id: 'kitsu-51',
			progress: 12
		});
	});
});

describe('a held progress write whose tracker account changes during the wait', () => {
	afterEach(() => {
		vi.useRealTimers();
		accountStore.accountGeneration.anilist = 0;
	});

	it('is not sent to the account now connected, and is not reported', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const write = syncWatchedToTrackers('kitsu-50', 6);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.accountGeneration.anilist += 1;
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-b', user_id: 'u-b' } };
		await vi.advanceTimersByTimeAsync(1000);
		await write;
		expect(updateProgress).toHaveBeenCalledTimes(1);
		expect(toastStore.items.filter((t) => t.kind === 'error')).toEqual([]);
	});

	it('re-sends with the bearer the same account holds by then', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const write = syncWatchedToTrackers('kitsu-51', 6);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.accountGeneration.anilist += 1;
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a2', user_id: 'u-a' } };
		await vi.advanceTimersByTimeAsync(1000);
		await write;
		expect(updateProgress).toHaveBeenLastCalledWith('anilist', 'tok-a2', expect.anything());
	});
});

describe('a progress write whose account goes before it starts', () => {
	it('is not sent when the disconnect completes while its bearer is resolved', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const write = syncWatchedToTrackers('kitsu-73', 6);
		byProvider.anilist = { kind: 'disconnected' };
		await write;
		expect(updateProgress).not.toHaveBeenCalled();
		expect(toastStore.items.filter((t) => t.kind === 'error')).toEqual([]);
	});
});

describe('a play the session could not verify, beside the held-write machinery', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const play = (unverified: boolean) =>
		recordPlayed(
			{
				args: { kitsu_id: 'kitsu-90', episode: 13 } as unknown as Parameters<
					typeof recordPlayed
				>[0]['args'],
				showId: 'kitsu-90',
				episode: 13,
				show: null,
				mirror: true,
				unverified
			},
			{ markWatched: async () => {}, syncTrackers: syncWatchedToTrackers }
		);

	it.each([
		['refusing', () => updateProgress.mockRejectedValue(refused(1))],
		['answering', () => updateProgress.mockResolvedValue(null)]
	])('holds no write and shows no busy notice, AniList %s', async (_how, answer) => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		answer();
		// Timers advanced before the play is awaited: a regression that let
		// the write out would be held by the wait, and fail on what it sent
		// rather than on a timeout.
		const p = play(true);
		// Past every wait a held write could take (four attempts, a
		// second apart).
		await vi.advanceTimersByTimeAsync(10_000);
		await p;
		expect(updateProgress).not.toHaveBeenCalled();
		expect(trackedWriteKeys()).toBe(0);
		expect(toastStore.items).toEqual([]);
	});

	it('is the only difference: the same play verified is held and noticed', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const write = play(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(trackedWriteKeys()).toBe(1);
		expect(toastStore.items.map((t) => t.message)).toContain(
			m.account_busy_saving({ provider: m.account_provider_anilist(), seconds: 1 })
		);
		await vi.advanceTimersByTimeAsync(1000);
		await write;
		expect(updateProgress).toHaveBeenCalledTimes(2);
	});
});

describe('a progress write whose episode map could not be read', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('waits out the read’s rate limit with the notice, then sends again', async () => {
		// The backend fails a mapped write whose evidence read AniList
		// refused, with that read's wait: the renderer sees the same 429
		// as any other and holds the write for it.
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(30)).mockResolvedValue(null);
		const write = syncWatchedToTrackers('kitsu-186', 19);
		await vi.advanceTimersByTimeAsync(0);
		expect(toastStore.items.map((t) => t.message)).toContain(
			m.account_busy_saving({ provider: m.account_provider_anilist(), seconds: 30 })
		);
		await vi.advanceTimersByTimeAsync(29_000);
		expect(updateProgress).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1_000);
		await write;
		expect(updateProgress).toHaveBeenCalledTimes(2);
		expect(toastStore.items.filter((t) => t.kind === 'error')).toEqual([]);
	});
});

describe('the views a settled progress write tells', () => {
	it('are told when same-account supersession drops a retry after an attempted progress write', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1));
		const heard: ListChange[] = [];
		const stop = listChanges.subscribe((c) => heard.push(c));
		try {
			const write = syncWatchedToTrackers('kitsu-75', 19);
			await vi.advanceTimersByTimeAsync(0);
			expect(updateProgress).toHaveBeenCalledTimes(1);
			// A newer editor write covers the old progress, but fails.
			await expect(
				saveWhenTrackerAllows('anilist', 'kitsu-75', async () => {
					throw new Error('offline');
				})
			).rejects.toThrow('offline');
			await vi.advanceTimersByTimeAsync(1000);
			await write;
			expect(updateProgress).toHaveBeenCalledTimes(1);
			expect(heard).toEqual([
				{ kitsuId: 'kitsu-75', providers: ['anilist'], landed: [], source: 'progress' }
			]);
			expect(toastStore.items.filter((t) => t.kind === 'error')).toEqual([]);
		} finally {
			stop();
		}
	});

	/** The changes announced while `run` goes. */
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
	afterEach(() => {
		vi.useRealTimers();
		accountStore.accountGeneration.anilist = 0;
	});

	it('are told once, after the fan-out, which trackers the write reached', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		updateProgress.mockImplementation(async (...args: unknown[]) => {
			if (args[0] === 'mal') throw new Error('offline');
			return null;
		});
		expect(await announcedDuring(() => syncWatchedToTrackers('kitsu-12', 7))).toEqual([
			{
				kitsuId: 'kitsu-12',
				providers: ['anilist', 'mal'],
				landed: ['anilist'],
				source: 'progress'
			}
		]);
	});

	it('are told once a held write lands, after its wait', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(2)).mockResolvedValue(null);
		const heard: ListChange[] = [];
		const stop = listChanges.subscribe((c) => heard.push(c));
		const write = syncWatchedToTrackers('kitsu-52', 6);
		await vi.advanceTimersByTimeAsync(1000);
		expect(heard).toEqual([]);
		await vi.advanceTimersByTimeAsync(1000);
		await write;
		stop();
		expect(heard).toEqual([
			{ kitsuId: 'kitsu-52', providers: ['anilist'], landed: ['anilist'], source: 'progress' }
		]);
	});

	it('are told nothing when the held write was dropped for an account change', async () => {
		vi.useFakeTimers();
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(refused(1)).mockResolvedValue(null);
		const heard: ListChange[] = [];
		const stop = listChanges.subscribe((c) => heard.push(c));
		const write = syncWatchedToTrackers('kitsu-53', 6);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.accountGeneration.anilist += 1;
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-b', user_id: 'u-b' } };
		await vi.advanceTimersByTimeAsync(1000);
		await write;
		stop();
		expect(heard).toEqual([]);
	});

	it('are told nothing when no write went out', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		const heard = await announcedDuring(() => {
			const write = syncWatchedToTrackers('kitsu-74', 6);
			byProvider.anilist = { kind: 'disconnected' };
			return write;
		});
		expect(heard).toEqual([]);
	});
});
