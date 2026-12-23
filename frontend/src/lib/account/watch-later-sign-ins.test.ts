import { describe, expect, it } from 'vitest';
import { usableAccount, watchLaterSignIns } from './watch-later-sign-ins';
import type { PersistedAccount } from './types';

const account = (user: string, token: string): PersistedAccount => ({
	access_token: token,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: user,
	username: user,
	avatar_url: null
});

describe('usableAccount', () => {
	it('reads the account of a sign-in connected, expired, or in error with one', () => {
		const a = account('u', 't');
		expect(usableAccount({ kind: 'connected', account: a, lastSyncedAt: 0 })).toBe(a);
		expect(usableAccount({ kind: 'expired', account: a })).toBe(a);
		expect(usableAccount({ kind: 'error', account: a, message: 'x' })).toBe(a);
	});

	it('reads none for a tracker signed out, signing in, or in error with none', () => {
		expect(usableAccount({ kind: 'disconnected' })).toBeNull();
		expect(usableAccount({ kind: 'connecting' })).toBeNull();
		expect(usableAccount({ kind: 'error', account: null, message: 'x' })).toBeNull();
	});
});

describe('watchLaterSignIns', () => {
	it('is the same for a token rotated on the same sign-in', () => {
		const before = watchLaterSignIns({
			anilist: { kind: 'connected', account: account('u1', 'first'), lastSyncedAt: 1 }
		});
		const after = watchLaterSignIns({
			anilist: { kind: 'connected', account: account('u1', 'rotated'), lastSyncedAt: 2 }
		});
		expect(after).toBe(before);
	});

	it('moves for a tracker signed in to or out of, an account switched, or a state moved', () => {
		const one = watchLaterSignIns({
			anilist: { kind: 'connected', account: account('u1', 't'), lastSyncedAt: 0 },
			mal: { kind: 'disconnected' }
		});
		const values = [
			one,
			watchLaterSignIns({
				anilist: { kind: 'connected', account: account('u1', 't'), lastSyncedAt: 0 },
				mal: { kind: 'connected', account: account('m1', 't'), lastSyncedAt: 0 }
			}),
			watchLaterSignIns({
				anilist: { kind: 'disconnected' },
				mal: { kind: 'disconnected' }
			}),
			watchLaterSignIns({
				anilist: { kind: 'connected', account: account('u2', 't'), lastSyncedAt: 0 },
				mal: { kind: 'disconnected' }
			}),
			watchLaterSignIns({
				anilist: { kind: 'expired', account: account('u1', 't') },
				mal: { kind: 'disconnected' }
			})
		];
		expect(new Set(values).size).toBe(values.length);
	});

	it('names no token', () => {
		const value = watchLaterSignIns({
			anilist: { kind: 'connected', account: account('u1', 'secret-token'), lastSyncedAt: 0 }
		});
		expect(value).not.toContain('secret-token');
	});

	it('reads the trackers in one order, whatever order the store keeps them in', () => {
		const a = { kind: 'connected' as const, account: account('a', 't'), lastSyncedAt: 0 };
		const m = { kind: 'connected' as const, account: account('m', 't'), lastSyncedAt: 0 };
		expect(watchLaterSignIns({ anilist: a, mal: m })).toBe(
			watchLaterSignIns({ mal: m, anilist: a })
		);
	});
});
