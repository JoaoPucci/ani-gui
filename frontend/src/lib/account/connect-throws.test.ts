// The Accounts page starts a sign-in, a cancel and a disconnect from a
// click and holds no promise of them. A step that throws (the store
// taking the outcome, a notice, the list seeded after a sign-in) is
// logged once and nothing rejects. A sign-in that had not settled the
// provider leaves `connecting`, put back where the click found it, and
// says it failed unless the disk shows it landed; one that settled says
// nothing more. A disconnect
// that had not settled leaves its account change, in the error state a
// failed clear sets, and says the clear failed unless the disk shows it
// landed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { m } from '$lib/paraglide/messages';
import { accountStore } from './store.svelte';
import { connectProvider, type ConnectActionDeps, type ConnectActionStore } from './connect-action';
import { handleChipDisconnect, type ChipDisconnectDeps } from './chip-disconnect';
import { noticeUnlessLanded } from './landed-notice';
import { KEYRING_WAIT_MS } from './keyring-wait';
import type { ConnectFlowDeps } from './connect-flow';
import type { PersistedAccount, Provider, ProviderState } from './types';

m.account_connect_error_unknown();

const NEW_TOKENS = { access_token: 'new-bearer', refresh_token: null, expires_at_epoch_s: 4e9 };
const PROFILE = { user_id: '7', username: 'shiro', avatar_url: null };

function flow(overrides: Partial<ConnectFlowDeps> = {}): ConnectFlowDeps {
	return {
		generateState: () => 'st',
		generatePkce: () => ({ verifier: 'v', challenge: 'c', method: 'plain' }),
		buildAuthUrl: async () => ({ url: 'https://auth.example/' }),
		openOAuth: async () => ({ ok: true, code: 'code', state: 'st' }),
		exchangeCode: async () => NEW_TOKENS,
		fetchMe: async () => PROFILE,
		persistAccount: async () => ({ ok: true }),
		...overrides
	};
}

let toasts: string[];
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

/** The real store, with `broken` steps throwing `thrown`. */
function store(broken: Partial<Record<keyof ConnectActionStore, Error>>): ConnectActionStore {
	return new Proxy(accountStore as unknown as ConnectActionStore, {
		get(target, key, receiver) {
			const thrown = broken[key as keyof ConnectActionStore];
			if (thrown) {
				return () => {
					throw thrown;
				};
			}
			const value = Reflect.get(target, key, receiver);
			return typeof value === 'function' ? value.bind(accountStore) : value;
		}
	});
}

function deps(
	f: ConnectFlowDeps,
	over: Partial<ConnectActionDeps> = {},
	broken: Partial<Record<keyof ConnectActionStore, Error>> = {}
): ConnectActionDeps {
	return {
		store: store(broken),
		flow: f,
		seedConnectedList: async () => {},
		pushToast: (t) => {
			toasts.push(t.message);
			return String(toasts.length);
		},
		dismissToast: () => {},
		...over
	};
}

beforeEach(() => {
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	toasts = [];
	escaped = [];
	process.on('unhandledRejection', note);
	(globalThis as { window?: unknown }).window = {
		aniGui: { account: { getToken: async () => ({ ok: false, kind: 'not_found' }) } }
	};
});
afterEach(() => {
	process.off('unhandledRejection', note);
	(globalThis as { window?: unknown }).window = undefined;
	vi.restoreAllMocks();
});

/** The keychain holds `saved` for every provider. */
function diskHolds(saved: PersistedAccount) {
	(globalThis as { window?: unknown }).window = {
		aniGui: { account: { getToken: async () => ({ ok: true, payload: saved }) } }
	};
}

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
};
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('a sign-in whose step throws', () => {
	it('stays signed in, says nothing, when seeding the list after it rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('seeding threw');
		await expect(
			connectProvider('anilist', deps(flow(), { seedConnectedList: () => Promise.reject(thrown) }))
		).resolves.toBeUndefined();
		expect(accountStore.byProvider.anilist.kind).toBe('connected');
		expect(toasts).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('leaves connecting and says it failed when taking the sign-in throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('taking the sign-in threw');
		await expect(
			connectProvider('anilist', deps(flow(), {}, { setConnected: thrown }))
		).resolves.toBeUndefined();
		expect(accountStore.byProvider.anilist.kind).toBe('disconnected');
		expect(accountStore.accountChanging.anilist).toBe(false);
		expect(toasts).toEqual([m.account_connect_error_unknown()]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('says nothing when taking the sign-in throws but the disk holds it', async () => {
		// The flow saved the sign-in before the store threw taking it: the
		// disk knows it landed, as it does for a bridge call that rejects.
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const saved: PersistedAccount = {
			...NEW_TOKENS,
			...PROFILE
		};
		(globalThis as { window?: unknown }).window = {
			aniGui: { account: { getToken: async () => ({ ok: true, payload: saved }) } }
		};
		await connectProvider('anilist', deps(flow(), {}, { setConnected: new Error('taking threw') }));
		expect(toasts).toEqual([]);
		expect(accountStore.byProvider.anilist.kind).toBe('connected');
	});

	it('leaves a newer sign-in alone, and says nothing, when an older one throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const gate = () => {
			let open!: () => void;
			const opened = new Promise<void>((r) => (open = r));
			return { open, opened };
		};
		const older = gate();
		const newer = gate();
		const olderToasts: string[] = [];
		const signingOlder = connectProvider(
			'anilist',
			deps(
				flow({
					openOAuth: async () => {
						await older.opened;
						return { ok: true, code: 'code', state: 'st' };
					}
				}),
				{ pushToast: (t) => String(olderToasts.push(t.message)) },
				{ setConnected: new Error('taking threw') }
			)
		);
		await settle();
		const signingNewer = connectProvider(
			'anilist',
			deps(
				flow({
					openOAuth: async () => {
						await newer.opened;
						return { ok: false, kind: 'denied' };
					}
				})
			)
		);
		await settle();
		older.open();
		await signingOlder;
		expect(olderToasts).toEqual([]);
		expect(accountStore.byProvider.anilist.kind).toBe('connecting');
		newer.open();
		await signingNewer;
		expect(accountStore.byProvider.anilist.kind).not.toBe('connecting');
	});

	it('is put back, logged once, when the notice of a refused sign-in throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the notice threw');
		await expect(
			connectProvider(
				'anilist',
				deps(flow({ openOAuth: async () => ({ ok: false, kind: 'denied' }) }), {
					pushToast: () => {
						throw thrown;
					}
				})
			)
		).resolves.toBeUndefined();
		expect(accountStore.byProvider.anilist.kind).toBe('disconnected');
		expect(logsOf(logged, thrown)).toHaveLength(1);
		await settle();
		expect(escaped).toEqual([]);
	});

	it('never rejects and never stays connecting, whichever step throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<keyof ConnectActionStore | 'seed' | 'toast'>(
					'setConnected',
					'setError',
					'reread',
					'seed',
					'toast'
				),
				fc.constantFrom<'ok' | 'refused' | 'rejected'>('ok', 'refused', 'rejected'),
				async (step, outcome) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
						const thrown = new Error(`${step} threw`);
						const f = flow(
							outcome === 'refused'
								? { openOAuth: async () => ({ ok: false, kind: 'denied' }) }
								: outcome === 'rejected'
									? { openOAuth: () => Promise.reject(new Error('ipc gone')) }
									: {}
						);
						const over: Partial<ConnectActionDeps> = {};
						if (step === 'seed') over.seedConnectedList = () => Promise.reject(thrown);
						if (step === 'toast')
							over.pushToast = () => {
								throw thrown;
							};
						const brokenStore =
							step === 'seed' || step === 'toast'
								? {}
								: ({ [step]: thrown } as Partial<Record<keyof ConnectActionStore, Error>>);
						await expect(
							connectProvider('anilist', deps(f, over, brokenStore))
						).resolves.toBeUndefined();
						await settle();
						expect(accountStore.byProvider.anilist.kind).not.toBe('connecting');
					} finally {
						logged.mockRestore();
					}
				}
			),
			{ numRuns: 40 }
		);
	});
});

function disconnectDeps(
	result: Promise<{ kind: 'ok' } | { kind: 'token_clear_failed' }>
): ChipDisconnectDeps {
	return {
		disconnectAccount: async () => {
			accountStore.beginAccountChange('anilist');
			return result;
		},
		beginAccountChange: () => {},
		clearPersistedAccount: async () => ({ ok: true }) as never,
		dropListCache: async () => {},
		dropProviderCache: async () => {}
	} as unknown as ChipDisconnectDeps;
}

function disconnectCb(broken: Partial<Record<string, Error>> = {}) {
	const step =
		<A extends unknown[], R>(name: string, real: (...a: A) => R) =>
		(...a: A): R => {
			if (broken[name]) throw broken[name];
			return real(...a);
		};
	return {
		setError: step('setError', (p: Provider, msg: string) => accountStore.setError(p, msg)),
		setDisconnected: step('setDisconnected', (p: Provider) => accountStore.setDisconnected(p)),
		pushToast: step('pushToast', (t: { message: string }) => {
			toasts.push(t.message);
			return String(toasts.length);
		}),
		dismissToast: () => {},
		unknownErrorMessage: step('unknownErrorMessage', () => 'unknown'),
		tokenClearFailedMessage: step('tokenClearFailedMessage', () => 'clear failed'),
		reread: step('reread', (p: Provider) => accountStore.reread(p)),
		stateOf: (p: Provider): ProviderState => accountStore.byProvider[p]
	};
}

const CONNECTED: PersistedAccount = {
	access_token: 'a',
	refresh_token: null,
	expires_at_epoch_s: 4e9,
	user_id: '7',
	username: 'shiro',
	avatar_url: null
};

describe('a disconnect whose step throws', () => {
	it('ends signed out, with no notice, when taking the outcome throws after the clear landed', async () => {
		// The disk no longer holds the sign-in: the clear landed, and
		// saying it failed would be false.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('taking the outcome threw');
		accountStore.setConnected('anilist', CONNECTED);
		await expect(
			handleChipDisconnect(
				'anilist',
				accountStore.byProvider.anilist,
				disconnectDeps(Promise.resolve({ kind: 'ok' })),
				disconnectCb({ setDisconnected: thrown })
			)
		).resolves.toBeUndefined();
		expect(accountStore.accountChanging.anilist).toBe(false);
		expect(accountStore.byProvider.anilist.kind).toBe('disconnected');
		expect(toasts).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('says the clear failed when taking the outcome throws and the disk still holds the sign-in', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		diskHolds(CONNECTED);
		accountStore.setConnected('anilist', CONNECTED);
		await handleChipDisconnect(
			'anilist',
			accountStore.byProvider.anilist,
			disconnectDeps(Promise.resolve({ kind: 'ok' })),
			disconnectCb({ setDisconnected: new Error('taking the outcome threw') })
		);
		expect(accountStore.accountChanging.anilist).toBe(false);
		expect(toasts).toEqual([m.account_disconnect_error_token_clear()]);
	});

	it('says the clear failed once when its notice throws after it was shown', async () => {
		// The bridge call rejected; the disk is slow, so the notice shows
		// before the read lands; taking it down then throws.
		vi.useFakeTimers();
		try {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			accountStore.setConnected('anilist', CONNECTED);
			const cb = disconnectCb();
			cb.reread = () => new Promise<boolean>((r) => setTimeout(() => r(true), 3 * KEYRING_WAIT_MS));
			cb.stateOf = () => ({ kind: 'disconnected' }) as ProviderState;
			cb.dismissToast = () => {
				throw new Error('taking the notice down threw');
			};
			const done = handleChipDisconnect(
				'anilist',
				accountStore.byProvider.anilist,
				disconnectDeps(Promise.reject(new Error('ipc gone'))),
				cb
			);
			await vi.advanceTimersByTimeAsync(4 * KEYRING_WAIT_MS);
			await done;
			expect(toasts).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves its account change when wording a failed clear throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the wording threw');
		diskHolds(CONNECTED);
		accountStore.setConnected('anilist', CONNECTED);
		await expect(
			handleChipDisconnect(
				'anilist',
				accountStore.byProvider.anilist,
				disconnectDeps(Promise.resolve({ kind: 'token_clear_failed' })),
				disconnectCb({ unknownErrorMessage: thrown, tokenClearFailedMessage: thrown })
			)
		).resolves.toBeUndefined();
		expect(accountStore.accountChanging.anilist).toBe(false);
		// The disk still holds the sign-in, and the card shows it.
		expect(accountStore.byProvider.anilist.kind).toBe('connected');
		expect(toasts).toEqual([m.account_disconnect_error_token_clear()]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});

describe('the notice after a rejected account action, when reading the disk again throws', () => {
	it('says the action failed at once, and logs the throw once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the read threw');
		const pushed: string[] = [];
		const cleared: unknown[] = [];
		await expect(
			noticeUnlessLanded({
				reread: () => Promise.reject(thrown),
				landed: () => true,
				push: () => {
					pushed.push('notice');
					return 'n';
				},
				dismiss: () => {},
				waitMs: 10_000,
				setTimer: () => 'timer',
				clearTimer: (h) => cleared.push(h)
			})
		).resolves.toBeUndefined();
		expect(pushed).toEqual(['notice']);
		expect(cleared).toEqual(['timer']);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});
