// The hydrate's refresh, and the one the renewal toast's Try again
// starts, are started without anyone holding them. A step that throws
// while a provider renews (noting the save as its own, applying the
// renewed sign-in) is logged once, costs only that provider, and
// nothing rejects. A renewal that threw before it came to anything is
// a renewal that failed, and is said as one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { refreshExpiredAccounts, type RefreshExpiredDeps } from './refresh-expired';
import type { Provider, ProviderState } from './types';
import type { RenewalFailure } from './renewal-failure';

afterEach(() => vi.restoreAllMocks());

const expired = (p: Provider): ProviderState => ({
	kind: 'expired',
	account: {
		access_token: `${p}-old`,
		refresh_token: `${p}-refresh`,
		expires_at_epoch_s: 1,
		user_id: p,
		username: p,
		avatar_url: null
	}
});

function deps(over: Partial<RefreshExpiredDeps> = {}) {
	const refreshed: Provider[] = [];
	const failed: [Provider, RenewalFailure][] = [];
	const d: RefreshExpiredDeps = {
		byProvider: () => ({
			anilist: expired('anilist'),
			mal: expired('mal'),
			inhouse: expired('inhouse')
		}),
		onRefreshed: (p: Provider) => refreshed.push(p),
		onRenewalFailed: (p, f) => failed.push([p, f]),
		refreshTokens: async (p) => ({
			access_token: `${p}-new`,
			refresh_token: null,
			expires_at_epoch_s: 4e9
		}),
		persistAccount: async () => ({ ok: true }),
		generation: () => 0,
		changing: () => false,
		...over
	};
	return { d, refreshed, failed };
}

describe('a renewal whose step throws', () => {
	it('logs a throw applying the renewed sign-in once, and renews the others', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('applying threw');
		const { d, refreshed } = deps();
		const apply = d.onRefreshed;
		d.onRefreshed = (p, a) => {
			if (p === 'mal') throw thrown;
			apply(p, a);
		};
		await expect(refreshExpiredAccounts(d)).resolves.toBeUndefined();
		expect(refreshed.sort()).toEqual(['anilist', 'inhouse']);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('says a renewal that threw before it came to anything failed', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('noting the save threw');
		const { d, refreshed, failed } = deps({
			ownWrite: (p) => {
				if (p === 'mal') throw thrown;
				return () => {};
			}
		});
		await expect(refreshExpiredAccounts(d)).resolves.toBeUndefined();
		expect(refreshed.sort()).toEqual(['anilist', 'inhouse']);
		expect(failed).toEqual([['mal', 'unknown']]);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('tells no failure of a newer sign-in when a renewal that throws was overtaken', async () => {
		// The save's end throws after a disconnect or a new sign-in landed
		// while the save was out: the failure is the old sign-in's, and
		// refreshAccount keeps such a failure from the new one.
		vi.spyOn(console, 'error').mockImplementation(() => {});
		let generation = 0;
		const { d, failed } = deps({
			generation: () => generation,
			persistAccount: async (p) => {
				if (p === 'mal') generation += 1;
				return { ok: true };
			},
			ownWrite: (p) => () => {
				if (p === 'mal') throw new Error('ending the save threw');
			}
		});
		await expect(refreshExpiredAccounts(d)).resolves.toBeUndefined();
		expect(failed).toEqual([]);
	});

	it('never rejects, and a throw costs only its own provider (property)', async () => {
		const providers: Provider[] = ['anilist', 'mal', 'inhouse'];
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom(...providers),
				fc.constantFrom<'ownWrite' | 'onRefreshed' | 'refreshTokens'>(
					'ownWrite',
					'onRefreshed',
					'refreshTokens'
				),
				async (which, step) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const { d, refreshed } = deps();
						const real = { ...d };
						const boom = () => {
							throw new Error(`${step} threw`);
						};
						if (step === 'ownWrite') d.ownWrite = (p) => (p === which ? boom() : () => {});
						if (step === 'onRefreshed')
							d.onRefreshed = (p, a) => (p === which ? boom() : real.onRefreshed(p, a));
						if (step === 'refreshTokens')
							d.refreshTokens = (p, t) => (p === which ? boom() : real.refreshTokens(p, t));
						await expect(refreshExpiredAccounts(d)).resolves.toBeUndefined();
						expect(refreshed.sort()).toEqual(providers.filter((p) => p !== which).sort());
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
