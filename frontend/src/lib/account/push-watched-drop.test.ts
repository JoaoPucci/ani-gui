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
import { DROP_RETRY_GAPS_S } from './connection-drop';
import { toastStore } from '$lib/toasts/store.svelte';
import { m } from '$lib/paraglide/messages';

import type * as AccountApi from './api';
import { AccountApiError } from './api';

// What happens to a progress save whose connection dropped — a VPN
// switched off and on while the save was on its way — as the play
// surfaces call it: the viewer is told at once which save is being
// tried again, it is tried again, the gaps adding up to a minute, and they are told
// in the same notice if it could not be made. A save the tracker
// answered is reported as it always was.

/** The backend could not reach the tracker, by shape. */
const dropped = () =>
	Object.assign(new Error('unreachable'), {
		status: 503,
		detail: JSON.stringify({ kind: 'network', key: 'error.network.unreachable' })
	});

const frieren = { title: 'Frieren', single: false };
const anilist = () => m.account_provider_anilist();
const mal = () => m.account_provider_mal();
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;
const rows = () => toastStore.items.map((t) => ({ kind: t.kind, message: t.message }));

let warned: string[];

beforeEach(() => {
	vi.useFakeTimers();
	updateProgress.mockReset();
	updateProgress.mockResolvedValue(null);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	for (const k of Object.keys(byProvider)) delete byProvider[k];
	warned = [];
	vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
		warned.push(args.map(String).join(' '));
	});
});
afterEach(() => {
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('a progress save whose connection dropped', () => {
	it('says at once which save is tried again, and nothing more once a try lands', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValueOnce(dropped()).mockResolvedValue(null);
		const write = syncWatchedToTrackers('kitsu-12', 5, null, false, frieren);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([
			{
				kind: 'warning',
				message: m.account_unreached_retrying({ provider: anilist(), episode: 5, title: 'Frieren' })
			}
		]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		await write;
		expect(updateProgress).toHaveBeenCalledTimes(2);
		expect(rows()).toEqual([]);
		expect(warned).toEqual([]);
	});

	it('says in the same notice that it was not saved once every try dropped', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValue(dropped());
		const write = syncWatchedToTrackers('kitsu-12', 5, null, false, frieren);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await write;
		expect(updateProgress).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		// One notice, the final words, and no second report beside it.
		expect(rows()).toEqual([
			{
				kind: 'error',
				message: m.account_unreached_failed({ provider: anilist(), episode: 5, title: 'Frieren' })
			}
		]);
		// The log names what the last try met.
		expect(warned).toEqual([
			'account: progress write on anilist failed: HTTP 503 error.network.unreachable'
		]);
	});

	it('names a film by its title alone', async () => {
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		updateProgress.mockRejectedValue(dropped());
		const write = syncWatchedToTrackers('kitsu-30', 1, 1, true, {
			title: 'Your Name',
			single: true
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(rows().map((r) => r.message)).toEqual([
			m.account_unreached_retrying_single({ provider: mal(), title: 'Your Name' })
		]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await write;
		expect(rows().map((r) => r.message)).toEqual([
			m.account_unreached_failed_single({ provider: mal(), title: 'Your Name' })
		]);
	});

	it('gives each tracker its own notice', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		byProvider.mal = { kind: 'connected', account: { access_token: 'tok-m', user_id: 'u-m' } };
		updateProgress.mockRejectedValue(dropped());
		const write = syncWatchedToTrackers('kitsu-12', 5, null, false, frieren);
		await vi.advanceTimersByTimeAsync(0);
		expect(
			rows()
				.map((r) => r.message)
				.sort()
		).toEqual(
			[
				m.account_unreached_retrying({ provider: anilist(), episode: 5, title: 'Frieren' }),
				m.account_unreached_retrying({ provider: mal(), episode: 5, title: 'Frieren' })
			].sort()
		);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await write;
		expect(rows().every((r) => r.kind === 'error')).toBe(true);
		expect(rows()).toHaveLength(2);
	});

	it('is reported at once, as before, when the caller names no show', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValue(dropped());
		await syncWatchedToTrackers('kitsu-12', 5);
		expect(updateProgress).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([
			{ kind: 'error', message: m.account_progress_save_failed({ provider: anilist() }) }
		]);
	});
});

describe('a progress save the tracker answered', () => {
	it('is reported at once when it was refused, and not tried again', async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValue(
			Object.assign(new Error('rejected'), {
				status: 422,
				detail: JSON.stringify({ kind: 'tracker_rejected', key: 'error.account.tracker_rejected' })
			})
		);
		await syncWatchedToTrackers('kitsu-12', 5, null, false, frieren);
		expect(updateProgress).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([
			{ kind: 'error', message: m.account_progress_save_failed({ provider: anilist() }) }
		]);
	});

	it("is not tried again when its bearer was refused: that is the sign-in's to renew", async () => {
		byProvider.anilist = { kind: 'connected', account: { access_token: 'tok-a', user_id: 'u-a' } };
		updateProgress.mockRejectedValue(
			new AccountApiError(
				401,
				JSON.stringify({ kind: 'invalid_token', key: 'error.stream.invalid_token' })
			)
		);
		await syncWatchedToTrackers('kitsu-12', 5, null, false, frieren);
		expect(updateProgress).toHaveBeenCalledTimes(1);
		expect(rows().map((r) => r.kind)).toEqual(['error']);
	});
});
