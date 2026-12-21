// The hydrate's reads are started without anyone holding them: the
// layout and the account page `void accountStore.hydrate()`, and a read
// a change got in the way of goes on in the background. A step that
// throws while applying a read (here, working out the provider's state
// from it) is logged once, costs only that provider its read, and
// nothing rejects: the other providers are applied, the reads count as
// settled, and the hydrate's refresh still runs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { PersistedAccount, Provider, ProviderState } from './types';
import type { HydrateTarget } from './account-read';

const broken = vi.hoisted(() => ({
	provider: null as string | null,
	thrown: null as Error | null
}));
vi.mock('./hydrated-state', async (importOriginal) => {
	const real = await importOriginal<typeof import('./hydrated-state')>();
	return {
		...real,
		hydratedState: (...args: Parameters<typeof real.hydratedState>) => {
			const [prev] = args;
			void prev;
			const read = args[1] as { ok: boolean; account?: PersistedAccount };
			if (broken.thrown && read.ok && read.account?.user_id === broken.provider) {
				throw broken.thrown;
			}
			return real.hydratedState(...args);
		}
	};
});

import { hydrateAccounts } from './hydrate-flow';

const PROVIDERS: Provider[] = ['anilist', 'mal', 'inhouse'];
const account = (p: Provider): PersistedAccount => ({
	access_token: `${p}-bearer`,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: p,
	username: p,
	avatar_url: null
});

function installKeyring() {
	(globalThis as { window?: unknown }).window = {
		aniGui: {
			account: {
				getToken: async (p: Provider) => ({ ok: true, payload: account(p) })
			}
		}
	};
}

function target(): HydrateTarget & { waiters: Map<Provider, () => void>; refreshes: number } {
	const waiters = new Map<Provider, () => void>();
	const t = {
		byProvider: Object.fromEntries(PROVIDERS.map((p) => [p, { kind: 'disconnected' }])) as Record<
			Provider,
			ProviderState
		>,
		renewalFailure: {},
		accountGeneration: Object.fromEntries(PROVIDERS.map((p) => [p, 0])) as Record<Provider, number>,
		accountChanging: Object.fromEntries(PROVIDERS.map((p) => [p, false])) as Record<
			Provider,
			boolean
		>,
		keyringWaiting: false,
		readsSettled: false,
		refreshes: 0,
		waiters,
		bumpGeneration(p: Provider) {
			t.accountGeneration[p] += 1;
		},
		nextChange(p: Provider) {
			return new Promise<void>((resolve) => waiters.set(p, resolve));
		},
		async refreshExpired() {
			t.refreshes += 1;
		}
	};
	return t as unknown as HydrateTarget & { waiters: Map<Provider, () => void>; refreshes: number };
}

let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	installKeyring();
	broken.provider = null;
	broken.thrown = null;
	escaped = [];
	process.on('unhandledRejection', note);
});
afterEach(() => {
	process.off('unhandledRejection', note);
	delete (globalThis as { window?: unknown }).window;
	vi.restoreAllMocks();
});

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
};

describe('a hydrate whose read of one provider throws as it applies', () => {
	it('applies the others, settles the reads, runs its refresh, and logs the throw once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('applying the read threw');
		broken.provider = 'mal';
		broken.thrown = thrown;
		const t = target();
		await expect(hydrateAccounts(t)).resolves.toBeUndefined();
		expect(t.byProvider.anilist.kind).toBe('connected');
		expect(t.byProvider.inhouse.kind).toBe('connected');
		expect(t.byProvider.mal.kind).toBe('disconnected');
		expect(t.readsSettled).toBe(true);
		expect(t.refreshes).toBe(1);
		await settle();
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('logs once and escapes nowhere when the read waited on a change, in the background', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('applying the read threw');
		const t = target();
		// A sign-in under way for MAL: its read waits for it to land, and
		// the change leaves it signed out, so it is read again.
		t.accountChanging.mal = true;
		await hydrateAccounts(t);
		broken.provider = 'mal';
		broken.thrown = thrown;
		t.accountChanging.mal = false;
		t.waiters.get('mal')!();
		await settle();
		expect(t.byProvider.mal.kind).toBe('disconnected');
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('never rejects, whichever provider throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(fc.constantFrom<Provider | null>(null, ...PROVIDERS), async (which) => {
				const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
				try {
					broken.provider = which;
					broken.thrown = which ? new Error('applying the read threw') : null;
					const t = target();
					await expect(hydrateAccounts(t)).resolves.toBeUndefined();
					expect(t.readsSettled).toBe(true);
					for (const p of PROVIDERS) {
						expect(t.byProvider[p].kind).toBe(p === which ? 'disconnected' : 'connected');
					}
					expect(logged).toHaveBeenCalledTimes(which ? 1 : 0);
				} finally {
					logged.mockRestore();
				}
			})
		);
	});
});
