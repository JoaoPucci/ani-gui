// The account a tracker had as a change of it began
// (`change-origin.ts`), and how the store keeps it through the change:
// a save made meanwhile is listed under its user.

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { originOf, withOrigin, withoutOrigin, type ChangeOrigins } from './change-origin';
import { accountStore } from './store.svelte';
import type { PersistedAccount, Provider, ProviderState } from './types';

const as = (user_id: string): PersistedAccount => ({
	access_token: `tok-${user_id}`,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id,
	username: 'u',
	avatar_url: null
});

const account = fc.constantFrom(as('u1'), as('u2'));
const state: fc.Arbitrary<ProviderState> = fc.oneof(
	fc.constant<ProviderState>({ kind: 'disconnected' }),
	fc.constant<ProviderState>({ kind: 'connecting' }),
	account.map<ProviderState>((a) => ({ kind: 'connected', account: a, lastSyncedAt: 0 })),
	account.map<ProviderState>((a) => ({ kind: 'expired', account: a })),
	fc
		.option(account, { nil: null })
		.map<ProviderState>((a) => ({ kind: 'error', account: a, message: 'm' }))
);
const kept = fc.option(account, { nil: null });
const provider = fc.constantFrom<Provider>('anilist', 'mal', 'inhouse');
const origins: fc.Arbitrary<ChangeOrigins> = fc.record({ anilist: kept, mal: kept, inhouse: kept });

describe('originOf, by property', () => {
	it('is the account the state carries, or the one kept when it carries none', () => {
		fc.assert(
			fc.property(state, kept, (s, k) => {
				const carried = 'account' in s && s.account ? s.account : null;
				expect(originOf(s, k)).toBe(carried ?? k);
			})
		);
	});
});

describe('withOrigin and withoutOrigin, by property', () => {
	it('change only the provider named, and leave the record given untouched', () => {
		fc.assert(
			fc.property(origins, provider, state, (o, p, s) => {
				const before = { ...o };
				const noted = withOrigin(o, p, s);
				const cleared = withoutOrigin(o, p);
				expect(o).toEqual(before);
				expect(noted[p]).toBe(originOf(s, o[p]));
				expect(cleared[p]).toBeNull();
				for (const other of ['anilist', 'mal', 'inhouse'] as const) {
					if (other === p) continue;
					expect(noted[other]).toBe(o[other]);
					expect(cleared[other]).toBe(o[other]);
				}
			})
		);
	});
});

describe("the store's record of the account a change began from", () => {
	afterEach(() => {
		for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	});

	it('is the connected account through a disconnect, until it resolves', () => {
		accountStore.setConnected('anilist', as('u1'));
		expect(accountStore.changeOrigin.anilist).toBeNull();
		accountStore.beginAccountChange('anilist');
		expect(accountStore.changeOrigin.anilist?.user_id).toBe('u1');
		accountStore.setDisconnected('anilist');
		expect(accountStore.changeOrigin.anilist).toBeNull();
	});

	it('is the expired account through "Sign in again", and through a second change begun meanwhile, until it resolves', () => {
		accountStore.setExpired('anilist', as('u1'));
		accountStore.setConnecting('anilist');
		expect(accountStore.changeOrigin.anilist?.user_id).toBe('u1');
		// A second change begun while the sign-in is under way, on a state
		// that carries no account, keeps the account the first began from.
		accountStore.beginAccountChange('anilist');
		expect(accountStore.changeOrigin.anilist?.user_id).toBe('u1');
		accountStore.setConnected('anilist', as('u1'));
		expect(accountStore.changeOrigin.anilist).toBeNull();
	});

	it('is cleared by every setter that resolves the change', () => {
		const resolve: ((p: Provider) => void)[] = [
			(p) => accountStore.setConnected(p, as('u2')),
			(p) => accountStore.setExpired(p, as('u1')),
			(p) => accountStore.setError(p, 'failed'),
			(p) => accountStore.setDisconnected(p)
		];
		for (const end of resolve) {
			accountStore.setConnected('mal', as('u1'));
			accountStore.beginAccountChange('mal');
			expect(accountStore.changeOrigin.mal?.user_id).toBe('u1');
			end('mal');
			expect(accountStore.changeOrigin.mal).toBeNull();
		}
	});

	it('is none for a first Connect, from no account', () => {
		accountStore.setConnecting('anilist');
		expect(accountStore.changeOrigin.anilist).toBeNull();
	});

	it("is kept per provider: one tracker's change leaves the others' alone", () => {
		accountStore.setExpired('anilist', as('u1'));
		accountStore.setConnected('mal', as('m1'));
		accountStore.setConnecting('anilist');
		expect(accountStore.changeOrigin.mal).toBeNull();
		accountStore.beginAccountChange('mal');
		accountStore.setDisconnected('mal');
		expect(accountStore.changeOrigin.anilist?.user_id).toBe('u1');
	});
});
