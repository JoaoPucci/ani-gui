import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistedAccount, Tokens } from './types';

// Mock the store + api collaborators so the unit under test is the
// fresh-bearer wiring (+ the real refresh-flow.freshBearer it delegates
// to). The store mock exposes just the surface fresh-bearer touches.
const { refreshTokens, persistAccount, store } = vi.hoisted(() => ({
	refreshTokens: vi.fn<typeof AccountApi.refreshTokens>(),
	persistAccount: vi.fn<typeof AccountApi.persistAccount>(
		async () => ({ ok: true }) as { ok: true }
	),
	store: {
		byProvider: {} as Record<string, { kind: string; account?: PersistedAccount }>,
		accountGeneration: { anilist: 0, mal: 0, inhouse: 0 } as Record<string, number>,
		accountChanging: { anilist: false, mal: false, inhouse: false } as Record<string, boolean>,
		// Each bumps the account generation, as the real store's does: a
		// guard keyed to the generation is only tested against that.
		setConnected: vi.fn((p: string, account: PersistedAccount) => {
			store.accountGeneration[p] += 1;
			store.byProvider[p] = { kind: 'connected', account };
		}),
		setExpired: vi.fn((p: string, account: PersistedAccount) => {
			store.accountGeneration[p] += 1;
			store.byProvider[p] = { kind: 'expired', account };
		}),
		noteRenewalFailed: vi.fn()
	}
}));
vi.mock('./api', async (importOriginal) => ({
	// The real AccountApiError: renewal-failure reads failures by it.
	...(await importOriginal<typeof import('./api')>()),
	refreshTokens,
	persistAccount
}));
vi.mock('./store.svelte', () => ({ accountStore: store }));

import { __resetInFlightRefreshes, bearerRefusedFor, freshBearerFor } from './fresh-bearer';
import { AccountApiError } from './api';

import type * as AccountApi from './api';
import { wire } from '$lib/testing/wire-answers';
import type { AniErrorPayload } from '../api';
function account(over: Partial<PersistedAccount> = {}): PersistedAccount {
	return {
		access_token: 'old',
		refresh_token: 'rt',
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'u',
		username: 'name',
		avatar_url: null,
		...over
	};
}

const nowSec = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
	refreshTokens.mockReset();
	persistAccount.mockClear();
	store.setConnected.mockClear();
	store.setExpired.mockClear();
	store.noteRenewalFailed.mockClear();
	for (const k of Object.keys(store.byProvider)) delete store.byProvider[k];
	store.accountGeneration = { anilist: 0, mal: 0, inhouse: 0 };
	store.accountChanging = { anilist: false, mal: false, inhouse: false };
	__resetInFlightRefreshes();
});

afterEach(() => vi.useRealTimers());

describe('freshBearerFor', () => {
	it('returns null for a disconnected provider without refreshing', async () => {
		store.byProvider.mal = { kind: 'disconnected' };
		expect(await freshBearerFor('mal')).toBeNull();
		expect(refreshTokens).not.toHaveBeenCalled();
	});

	it('returns the current bearer untouched when the token is far from expiry', async () => {
		store.byProvider.mal = { kind: 'connected', account: account({ access_token: 'current' }) };
		expect(await freshBearerFor('mal')).toBe('current');
		expect(refreshTokens).not.toHaveBeenCalled();
	});

	it('refreshes a near-expiry connected token, commits it, returns the fresh bearer', async () => {
		refreshTokens.mockResolvedValue({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 3600
		});
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'old', expires_at_epoch_s: nowSec() + 30 })
		};
		const bearer = await freshBearerFor('mal');
		expect(bearer).toBe('fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(1);
		expect(store.setConnected).toHaveBeenCalledTimes(1);
	});

	it('coalesces concurrent refreshes for the same provider into one exchange', async () => {
		// Two call sites (Watch Later refresh + a
		// watched-progress sync) hitting the same near-expiry provider must
		// share ONE refresh-token exchange, not start two independent
		// rotations whose writes race.
		let release!: (v: Tokens) => void;
		refreshTokens.mockImplementation(
			() =>
				new Promise((r) => {
					release = r;
				})
		);
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'old', expires_at_epoch_s: nowSec() + 30 })
		};

		const p1 = freshBearerFor('mal');
		const p2 = freshBearerFor('mal');
		await Promise.resolve(); // let both reach the in-flight check
		release({ access_token: 'fresh', refresh_token: 'rt2', expires_at_epoch_s: nowSec() + 3600 });
		const [b1, b2] = await Promise.all([p1, p2]);

		expect(b1).toBe('fresh');
		expect(b2).toBe('fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(1);
		expect(store.setConnected).toHaveBeenCalledTimes(1);
	});

	it('does not coalesce across different providers', async () => {
		refreshTokens.mockResolvedValue({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 3600
		});
		for (const p of ['mal', 'anilist'] as const) {
			store.byProvider[p] = {
				kind: 'connected',
				account: account({ access_token: 'old', expires_at_epoch_s: nowSec() + 30 })
			};
		}
		await Promise.all([freshBearerFor('mal'), freshBearerFor('anilist')]);
		expect(refreshTokens).toHaveBeenCalledTimes(2);
	});

	it('does not start a refresh while an account change (disconnect) is in progress', async () => {
		// disconnectAccount calls beginAccountChange()
		// (generation bumped, accountChanging set) but leaves byProvider as
		// `connected` until the async clear finishes. A refresh entering that
		// window sees a stable already-bumped generation, so its checks pass
		// and it could enqueue a setToken that the FIFO writes after the
		// disconnect's clearToken — resurrecting the removed token. Treat an
		// in-progress change as non-refreshable: return the current bearer,
		// start no refresh.
		refreshTokens.mockResolvedValue({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 3600
		});
		store.accountChanging.mal = true;
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'old', expires_at_epoch_s: nowSec() + 30 })
		};
		const bearer = await freshBearerFor('mal');
		expect(bearer).toBe('old');
		expect(refreshTokens).not.toHaveBeenCalled();
	});

	it('does not coalesce onto a pending refresh after the generation changes mid-flight', async () => {
		// A refresh is in flight for the current
		// connection; the user reconnects the same provider (generation
		// bumps, new account). A subsequent caller must NOT reuse the old
		// promise — when that resolves `superseded`, freshBearer falls back
		// to the PREVIOUS account's bearer, which would be sent for the new
		// session (wrong user). The later caller starts its own refresh.
		let release!: (v: Tokens) => void;
		refreshTokens.mockImplementationOnce(
			() =>
				new Promise((r) => {
					release = r;
				})
		);
		store.accountGeneration.mal = 0;
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'old', expires_at_epoch_s: nowSec() + 30 })
		};
		const p1 = freshBearerFor('mal'); // starts refresh at generation 0
		await Promise.resolve();

		// User reconnects mid-flight: generation advances, new session account.
		store.accountGeneration.mal = 1;
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'new-session', expires_at_epoch_s: nowSec() + 30 })
		};
		refreshTokens.mockResolvedValue({
			access_token: 'new-fresh',
			refresh_token: 'rt3',
			expires_at_epoch_s: nowSec() + 3600
		});

		const bearer2 = await freshBearerFor('mal'); // generation 1 → own refresh
		expect(bearer2).toBe('new-fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(2);

		release({ access_token: 'stale', refresh_token: 'rtX', expires_at_epoch_s: nowSec() + 3600 });
		await p1;
	});

	it('refreshes again on a later call once the in-flight refresh has settled', async () => {
		refreshTokens.mockResolvedValue({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 30 // still near expiry → next call refreshes again
		});
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'old', expires_at_epoch_s: nowSec() + 30 })
		};
		await freshBearerFor('mal');
		await freshBearerFor('mal');
		expect(refreshTokens).toHaveBeenCalledTimes(2);
	});
});

const refused = () =>
	new AccountApiError(
		401,
		wire<AniErrorPayload>({ kind: 'refresh_rejected', key: 'error.account.refresh_rejected' })
	);

describe('freshBearerFor and a failed renewal', () => {
	it('tells the store what the renewal found, and hands back the current bearer', async () => {
		refreshTokens.mockRejectedValue(refused());
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'current', expires_at_epoch_s: nowSec() + 30 })
		};
		expect(await freshBearerFor('mal')).toBe('current');
		expect(store.noteRenewalFailed).toHaveBeenCalledWith('mal', 'rejected');
	});
});

describe('bearerRefusedFor', () => {
	it('renews the refused sign-in through the store and keeps it connected', async () => {
		refreshTokens.mockResolvedValue({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 3600
		});
		store.byProvider.mal = { kind: 'connected', account: account() };
		await bearerRefusedFor('mal', 'old');
		expect(store.setConnected).toHaveBeenCalledWith(
			'mal',
			expect.objectContaining({ access_token: 'fresh' })
		);
	});

	it('marks it expired and records why when the renewal is refused too', async () => {
		refreshTokens.mockRejectedValue(refused());
		const a = account();
		store.byProvider.mal = { kind: 'connected', account: a };
		await bearerRefusedFor('mal', 'old');
		expect(store.setExpired).toHaveBeenCalledWith('mal', a);
		expect(store.noteRenewalFailed).toHaveBeenCalledWith('mal', 'rejected');
	});

	it('renews nothing while the account is being disconnected', async () => {
		store.byProvider.mal = { kind: 'connected', account: account() };
		store.accountChanging.mal = true;
		await bearerRefusedFor('mal', 'old');
		expect(refreshTokens).not.toHaveBeenCalled();
		expect(store.setExpired).not.toHaveBeenCalled();
	});

	it('renews once for refusals of the same bearer that arrive together', async () => {
		// A refused write and the re-read it announces can both meet the
		// bearer before the renewal lands; a second exchange of the same
		// refresh token could be refused and end a renewed sign-in.
		let land!: (t: Tokens) => void;
		refreshTokens.mockReturnValue(new Promise<Tokens>((r) => (land = r)));
		store.byProvider.mal = { kind: 'connected', account: account() };
		const first = bearerRefusedFor('mal', 'old');
		const second = bearerRefusedFor('mal', 'old');
		land({ access_token: 'fresh', refresh_token: 'rt2', expires_at_epoch_s: nowSec() + 3600 });
		await Promise.all([first, second]);
		expect(refreshTokens).toHaveBeenCalledTimes(1);
		expect(store.byProvider.mal.account?.access_token).toBe('fresh');
	});

	it('waits for a renewal already under way rather than starting another', async () => {
		let land!: (t: Tokens) => void;
		refreshTokens.mockReturnValue(new Promise<Tokens>((r) => (land = r)));
		// Near expiry, so the bearer's next reader renews it first.
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ expires_at_epoch_s: nowSec() + 10 })
		};
		const read = freshBearerFor('mal');
		const refused = bearerRefusedFor('mal', 'old');
		land({ access_token: 'fresh', refresh_token: 'rt2', expires_at_epoch_s: nowSec() + 3600 });
		expect(await read).toBe('fresh');
		await refused;
		expect(refreshTokens).toHaveBeenCalledTimes(1);
		expect(store.setExpired).not.toHaveBeenCalled();
	});

	it('ends the sign-in when the bearer a refusal renewed it to is refused too', async () => {
		// Renewing again would loop: every renewal reconnects the account,
		// the page reads again with the new bearer, and the tracker refuses
		// it again.
		refreshTokens.mockResolvedValue({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 3600
		});
		store.byProvider.mal = { kind: 'connected', account: account() };
		await bearerRefusedFor('mal', 'old');
		await bearerRefusedFor('mal', 'fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(1);
		expect(store.byProvider.mal.kind).toBe('expired');
		expect(store.noteRenewalFailed).toHaveBeenCalledWith('mal', 'rejected');
	});

	describe('the bearer a refusal renewed it to, refused again', () => {
		const issued = 1_900_000_000_000;
		async function refusedAgainAfter(ms: number): Promise<void> {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(issued);
			refreshTokens.mockResolvedValue({
				access_token: 'fresh',
				refresh_token: 'rt2',
				expires_at_epoch_s: nowSec() + 3600
			});
			store.byProvider.mal = { kind: 'connected', account: account() };
			await bearerRefusedFor('mal', 'old');
			vi.setSystemTime(issued + ms);
			await bearerRefusedFor('mal', 'fresh');
		}

		it('ends the sign-in after a re-read slowed by the longest read retry', async () => {
			// A rate-limited re-read can wait a minute and more before it is
			// refused: still the loop, not the bearer lapsing.
			await refusedAgainAfter(90_000);
			expect(refreshTokens).toHaveBeenCalledTimes(1);
			expect(store.byProvider.mal.kind).toBe('expired');
		});

		it('ends the sign-in just inside five minutes', async () => {
			await refusedAgainAfter(299_999);
			expect(refreshTokens).toHaveBeenCalledTimes(1);
			expect(store.byProvider.mal.kind).toBe('expired');
		});

		it('ends the sign-in when refused at once', async () => {
			await refusedAgainAfter(0);
			expect(refreshTokens).toHaveBeenCalledTimes(1);
			expect(store.byProvider.mal.kind).toBe('expired');
		});

		it('renews when the clock stepped back by a millisecond', async () => {
			await refusedAgainAfter(-1);
			expect(refreshTokens).toHaveBeenCalledTimes(2);
			expect(store.byProvider.mal.kind).toBe('connected');
		});

		it('renews at five minutes', async () => {
			await refusedAgainAfter(300_000);
			expect(refreshTokens).toHaveBeenCalledTimes(2);
			expect(store.byProvider.mal.kind).toBe('connected');
		});

		it('renews after the clock stepped back, not taking it for a quick repeat', async () => {
			await refusedAgainAfter(-3_600_000);
			expect(refreshTokens).toHaveBeenCalledTimes(2);
			expect(store.byProvider.mal.kind).toBe('connected');
		});
	});

	it('renews the bearer a refusal renewed it to when it is refused long after', async () => {
		// A refusal an hour on is the tracker letting the bearer lapse
		// (a failed proactive renewal between leaves the generation as it
		// was), not refusing what it has just issued.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(1_900_000_000_000);
		refreshTokens.mockResolvedValueOnce({
			access_token: 'fresh',
			refresh_token: 'rt2',
			expires_at_epoch_s: nowSec() + 3600
		});
		store.byProvider.mal = { kind: 'connected', account: account() };
		await bearerRefusedFor('mal', 'old');
		vi.setSystemTime(1_900_000_000_000 + 3590_000);
		refreshTokens.mockResolvedValueOnce({
			access_token: 'fresh2',
			refresh_token: 'rt3',
			expires_at_epoch_s: nowSec() + 3600
		});
		await bearerRefusedFor('mal', 'fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(2);
		expect(store.byProvider.mal.account?.access_token).toBe('fresh2');
		expect(store.setExpired).not.toHaveBeenCalled();
	});

	it('renews a bearer a proactive renewal issued, when it is refused after a late refusal of the old one', async () => {
		// Only a bearer a refusal itself renewed to can end the sign-in
		// when refused again.
		refreshTokens.mockResolvedValue({
			access_token: 'fresh2',
			refresh_token: 'rt3',
			expires_at_epoch_s: nowSec() + 3600
		});
		store.byProvider.mal = { kind: 'connected', account: account({ access_token: 'proactive' }) };
		await bearerRefusedFor('mal', 'old'); // an older call's refusal: nothing
		await bearerRefusedFor('mal', 'proactive');
		expect(refreshTokens).toHaveBeenCalledTimes(1);
		expect(store.byProvider.mal.account?.access_token).toBe('fresh2');
		expect(store.setExpired).not.toHaveBeenCalled();
	});

	it('renews a new sign-in whose first bearer is refused, after a renewal the reconnect superseded', async () => {
		let land!: (t: Tokens) => void;
		refreshTokens.mockReturnValueOnce(new Promise<Tokens>((r) => (land = r)));
		store.byProvider.mal = { kind: 'connected', account: account() };
		const renewal = bearerRefusedFor('mal', 'old');
		// The user signs in again while the renewal is out.
		store.accountGeneration.mal = 1;
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ access_token: 'new-signin', refresh_token: 'rt-new' })
		};
		land({ access_token: 'stale', refresh_token: 'rt2', expires_at_epoch_s: nowSec() + 3600 });
		await renewal;
		refreshTokens.mockResolvedValue({
			access_token: 'renewed',
			refresh_token: 'rt-new2',
			expires_at_epoch_s: nowSec() + 3600
		});
		await bearerRefusedFor('mal', 'new-signin');
		expect(refreshTokens).toHaveBeenCalledTimes(2);
		expect(store.byProvider.mal.account?.access_token).toBe('renewed');
		expect(store.setExpired).not.toHaveBeenCalled();
	});

	it('hands a bearer asked for during a renewal on refusal the renewed one, exchanging nothing again', async () => {
		let land!: (t: Tokens) => void;
		refreshTokens.mockReturnValue(new Promise<Tokens>((r) => (land = r)));
		// Inside the proactive-renewal window, so a reader would renew too.
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ expires_at_epoch_s: nowSec() + 10 })
		};
		const refused = bearerRefusedFor('mal', 'old');
		const read = freshBearerFor('mal');
		land({ access_token: 'fresh', refresh_token: 'rt2', expires_at_epoch_s: nowSec() + 3600 });
		await refused;
		expect(await read).toBe('fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(1);
	});

	it('keeps a renewal on refusal tracked when an older bearer is refused meanwhile', async () => {
		let land!: (t: Tokens) => void;
		refreshTokens.mockReturnValue(new Promise<Tokens>((r) => (land = r)));
		store.byProvider.mal = {
			kind: 'connected',
			account: account({ expires_at_epoch_s: nowSec() + 10 })
		};
		const refused = bearerRefusedFor('mal', 'old');
		await bearerRefusedFor('mal', 'older'); // an older call's refusal
		const read = freshBearerFor('mal');
		const again = bearerRefusedFor('mal', 'old');
		land({ access_token: 'fresh', refresh_token: 'rt2', expires_at_epoch_s: nowSec() + 3600 });
		await Promise.all([refused, again]);
		expect(await read).toBe('fresh');
		expect(refreshTokens).toHaveBeenCalledTimes(1);
	});

	it('leaves a sign-in alone whose bearer is not the one refused', async () => {
		store.byProvider.mal = { kind: 'connected', account: account({ access_token: 'new' }) };
		await bearerRefusedFor('mal', 'old');
		expect(refreshTokens).not.toHaveBeenCalled();
		expect(store.setExpired).not.toHaveBeenCalled();
	});
});
