// A tracker save whose try falls due while the account is being changed:
// every way the change can end, driven through the real sign-in
// (`connectProvider`, `cancelConnect`) and the real disconnect
// (`handleChipDisconnect` over `disconnectAccount`) with their bridge
// stubbed, for a save whose connection dropped and one AniList held
// back. The save waits for the change, and then goes on for the same
// user or is let go of without a word; its notice never stays up for
// good. The ledger's own rules are in busy-save.test.ts and
// busy-save-drop.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { saveWhenTrackerAllows, UnreachedError, type DropWords } from './busy-save';
import { SupersededError } from './save-when-allowed';
import { DROP_RETRY_GAPS_S } from './connection-drop';
import { SETTLE_CAP_MS, StillChangingError } from './account-settle';
import { cancelConnect, connectProvider, type ConnectActionDeps } from './connect-action';
import { disconnectAccount, type ConnectFlowDeps } from './connect-flow';
import { handleChipDisconnect } from './chip-disconnect';
import { accountStore } from './store.svelte';
import { toastStore } from '$lib/toasts/store.svelte';
import { m } from '$lib/paraglide/messages';
import type { PersistedAccount, Provider } from './types';

// Resolve the locale once while no window is stubbed (see
// connect-action.test.ts).
m.account_connect_error_unknown();

const as = (user_id: string): PersistedAccount => ({
	access_token: `tok-${user_id}`,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id,
	username: 'u',
	avatar_url: null
});

/** The backend could not reach the tracker. */
const dropped = () =>
	Object.assign(new Error('unreachable'), {
		status: 503,
		detail: JSON.stringify({ kind: 'network', key: 'error.network.unreachable' })
	});

/** AniList holding the write back for `secs`. */
const busy = (secs: number) =>
	Object.assign(new Error('rate limited'), {
		status: 429,
		detail: JSON.stringify({ retry_after_secs: secs, refused_by: 'anilist' })
	});

const words: DropWords = { retrying: 'retrying 5', failed: 'not saved 5' };

/** The tracker's notices of the save: the sign-in's own go elsewhere. */
const notices = () => toastStore.items.map((t) => t.message);

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** What the keyring holds; a re-read after a sign-in that cannot say
 *  whether it landed reads it. */
let disk: Partial<Record<Provider, PersistedAccount>> = {};
/** The sign-in's and the disconnect's own notices. */
let told: string[] = [];

function installKeyring() {
	(globalThis as { window?: { aniGui?: unknown } }).window = {
		aniGui: {
			account: {
				getToken: async (p: Provider) =>
					disk[p] ? { ok: true, payload: disk[p] } : { ok: false, kind: 'not_found' }
			}
		}
	};
}

const pushToast = (t: { message: string }) => {
	told.push(t.message);
	return String(told.length);
};

/** A browser sign-in left open until the case answers it, as `user`. */
function signIn(user: string, overrides: Partial<ConnectFlowDeps> = {}) {
	const oauth = deferred<{ ok: true; code: string; state: string } | { ok: false; kind: string }>();
	const flow: ConnectFlowDeps = {
		generateState: () => 'st',
		generatePkce: () => ({ verifier: 'v', challenge: 'c', method: 'plain' }),
		buildAuthUrl: async () => ({ url: 'https://auth.example/' }),
		openOAuth: () => oauth.promise,
		exchangeCode: async () => ({
			access_token: `tok-${user}`,
			refresh_token: null,
			expires_at_epoch_s: 4e9
		}),
		fetchMe: async () => ({ user_id: user, username: 'u', avatar_url: null }),
		persistAccount: async () => ({ ok: true }),
		...overrides
	};
	const deps: ConnectActionDeps = {
		store: accountStore,
		flow,
		seedConnectedList: async () => {},
		pushToast,
		dismissToast: () => {}
	};
	const running = connectProvider('anilist', deps);
	return { oauth, running };
}

/** A disconnect from the chip whose token clear answers when the case
 *  says; `setDisconnected` stands in for the store's, to make it throw. */
function disconnect(setDisconnected = (p: Provider) => accountStore.setDisconnected(p)) {
	const clear = deferred<boolean>();
	const prev = accountStore.byProvider.anilist;
	const running = handleChipDisconnect(
		'anilist',
		prev,
		{
			disconnectAccount,
			beginAccountChange: () => accountStore.beginAccountChange('anilist'),
			clearPersistedAccount: () => clear.promise,
			dropListCache: async () => {},
			dropProviderCache: async () => {}
		},
		{
			setError: (p, message) => accountStore.setError(p, message),
			setDisconnected,
			pushToast,
			dismissToast: () => {},
			unknownErrorMessage: () => m.account_connect_error_unknown(),
			tokenClearFailedMessage: () => m.account_disconnect_error_token_clear(),
			reread: (p) => accountStore.reread(p),
			stateOf: (p) => accountStore.byProvider[p]
		}
	);
	return { clear, running };
}

/** The two kinds of save that wait between tries: one whose connection
 *  dropped, under the notice that it is being tried again, and one
 *  AniList held back, under its countdown and then "saving now". */
const PATHS = [
	{
		name: 'a save whose connection dropped',
		failOnce: dropped,
		words,
		due: DROP_RETRY_GAPS_S[0] * 1000,
		waiting: () => [words.retrying]
	},
	{
		name: 'a save AniList held back',
		failOnce: () => busy(5),
		words: undefined,
		due: 5000,
		waiting: () => [m.account_busy_saving_now({ provider: m.account_provider_anilist() })]
	}
] as const;

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	disk = {};
	told = [];
	installKeyring();
	// Marked expired, the same user behind it: the viewer presses "Sign
	// in again", or disconnects.
	accountStore.setExpired('anilist', as('u1'));
});
afterEach(() => {
	accountStore.setDisconnected('anilist');
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	(globalThis as { window?: unknown }).window = undefined;
	vi.useRealTimers();
});

describe.each(PATHS)('$name, its next try due during an account change', (path) => {
	let id = 0;
	/** The save, listed under u1, failing its first try as the path does
	 *  and taken after that; its try falls due during the change started
	 *  by `change`. */
	async function saveThrough<C>(change: () => C) {
		id += 1;
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(path.failOnce())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			`${path.name}-${id}`,
			write,
			['progress'],
			{ user: 'u1' },
			path.words
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		const changing = change();
		await vi.advanceTimersByTimeAsync(path.due + 10_000);
		expect(write, 'nothing is sent while the change is under way').toHaveBeenCalledTimes(1);
		expect(notices(), 'the notice stays up through the change').toEqual(path.waiting());
		return { write, pending, changing };
	}

	type Waiting = { write: Mock<() => Promise<string>>; pending: Promise<unknown> };

	/** It went on and landed, and its notice went with it. */
	async function sent(s: Waiting) {
		await vi.advanceTimersByTimeAsync(0);
		expect(await s.pending).toBe('saved');
		expect(s.write).toHaveBeenCalledTimes(2);
		expect(notices(), 'the notice goes once the save lands').toEqual([]);
	}

	/** It was let go of without a word: nothing more sent, no notice. */
	async function letGo(s: Waiting) {
		await vi.advanceTimersByTimeAsync(0);
		expect(await s.pending).toBeInstanceOf(SupersededError);
		expect(s.write).toHaveBeenCalledTimes(1);
		expect(notices(), 'nothing is said of it').toEqual([]);
	}

	it('goes once the sign-in succeeds as the same user', async () => {
		const s = await saveThrough(() => signIn('u1'));
		s.changing.oauth.resolve({ ok: true, code: 'code', state: 'st' });
		await s.changing.running;
		expect(accountStore.byProvider.anilist.kind).toBe('connected');
		await sent(s);
	});

	it('is let go of once the sign-in succeeds as another user', async () => {
		const s = await saveThrough(() => signIn('u2'));
		s.changing.oauth.resolve({ ok: true, code: 'code', state: 'st' });
		await s.changing.running;
		await letGo(s);
	});

	it('goes once the viewer cancels and the sign-in is put back where the click found it', async () => {
		const s = await saveThrough(() => signIn('u1'));
		await cancelConnect('anilist', {
			store: accountStore,
			cancelOAuth: async () => true,
			pushToast
		});
		s.changing.oauth.resolve({ ok: false, kind: 'cancelled' });
		await s.changing.running;
		expect(accountStore.byProvider.anilist.kind).toBe('expired');
		await sent(s);
	});

	it('goes once a cancel that could not reach the main process abandons the sign-in', async () => {
		const s = await saveThrough(() => signIn('u1'));
		await cancelConnect('anilist', {
			store: accountStore,
			cancelOAuth: () => Promise.reject(new Error('ipc gone')),
			pushToast
		});
		expect(accountStore.byProvider.anilist.kind).toBe('expired');
		await sent(s);
		s.changing.oauth.resolve({ ok: false, kind: 'cancelled' });
		await s.changing.running;
	});

	it.each(['oauth_error', 'timeout'])(
		'goes once the sign-in fails with %s and is put back',
		async (kind) => {
			const s = await saveThrough(() => signIn('u1'));
			s.changing.oauth.resolve({ ok: false, kind });
			await s.changing.running;
			expect(accountStore.byProvider.anilist.kind).toBe('expired');
			await sent(s);
		}
	);

	it('goes once a sign-in from an error state that still names the user fails and is put back', async () => {
		accountStore.setError('anilist', 'Keychain read failed');
		const s = await saveThrough(() => signIn('u1'));
		s.changing.oauth.resolve({ ok: false, kind: 'oauth_error' });
		await s.changing.running;
		expect(accountStore.byProvider.anilist.kind).toBe('error');
		await sent(s);
	});

	it('goes once a sign-in whose bridge call rejected is put back, and read again from the disk', async () => {
		// The disk still holds the user's sign-in: put back as it was, and
		// read back as the same user.
		disk.anilist = as('u1');
		const s = await saveThrough(() => signIn('u1'));
		s.changing.oauth.reject(new Error('ipc gone'));
		await vi.advanceTimersByTimeAsync(0);
		await s.changing.running;
		const now = accountStore.byProvider.anilist;
		expect('account' in now && now.account?.user_id).toBe('u1');
		await sent(s);
	});

	it('is let go of once a disconnect clears the sign-in', async () => {
		const s = await saveThrough(() => disconnect());
		s.changing.clear.resolve(true);
		await s.changing.running;
		expect(accountStore.byProvider.anilist.kind).toBe('disconnected');
		await letGo(s);
	});

	it('goes once a disconnect whose token clear failed keeps the account', async () => {
		const s = await saveThrough(() => disconnect());
		s.changing.clear.resolve(false);
		await s.changing.running;
		expect(accountStore.byProvider.anilist.kind).toBe('error');
		await sent(s);
		expect(told).toEqual([m.account_disconnect_error_token_clear()]);
	});

	it('goes once a sign-in whose save to the keychain failed is put back, still naming the user', async () => {
		const s = await saveThrough(() =>
			signIn('u1', { persistAccount: async () => ({ ok: false, kind: 'io_error' }) })
		);
		s.changing.oauth.resolve({ ok: true, code: 'code', state: 'st' });
		await s.changing.running;
		const now = accountStore.byProvider.anilist;
		expect(now.kind).toBe('error');
		expect('account' in now && now.account?.user_id).toBe('u1');
		await sent(s);
		expect(told).toEqual([m.account_connect_error_unknown()]);
	});

	it('goes once a sign-in whose step threw is put back and read again from the disk', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		disk.anilist = as('u1');
		const take = vi.spyOn(accountStore, 'setConnected').mockImplementationOnce(() => {
			throw new Error('taking the sign-in threw');
		});
		const s = await saveThrough(() => signIn('u1'));
		s.changing.oauth.resolve({ ok: true, code: 'code', state: 'st' });
		await vi.advanceTimersByTimeAsync(0);
		await s.changing.running;
		expect(take).toHaveBeenCalled();
		take.mockRestore();
		await sent(s);
		vi.mocked(console.error).mockRestore();
	});

	it('goes once a disconnect whose bridge call rejected is put in its error state, the account kept', async () => {
		disk.anilist = as('u1');
		const s = await saveThrough(() => disconnect());
		s.changing.clear.reject(new Error('ipc gone'));
		await vi.advanceTimersByTimeAsync(0);
		await s.changing.running;
		await sent(s);
		const now = accountStore.byProvider.anilist;
		expect('account' in now && now.account?.user_id).toBe('u1');
	});

	it('goes once a disconnect whose step threw is put in its error state, the account kept', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		disk.anilist = as('u1');
		const s = await saveThrough(() =>
			disconnect(() => {
				throw new Error('taking the disconnect threw');
			})
		);
		s.changing.clear.resolve(true);
		await vi.advanceTimersByTimeAsync(0);
		await s.changing.running;
		await sent(s);
		const now = accountStore.byProvider.anilist;
		expect('account' in now && now.account?.user_id).toBe('u1');
		vi.mocked(console.error).mockRestore();
	});

	it('is not saved, and its notice stops saying it waits, when the sign-in is still open at the cap', async () => {
		const s = await saveThrough(() => signIn('u1'));
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS);
		const ended = await s.pending;
		expect(ended).not.toBeInstanceOf(SupersededError);
		expect(ended).toBeInstanceOf(Error);
		expect(s.write).toHaveBeenCalledTimes(1);
		expect(
			notices(),
			'a dropped save says it was not saved; a held one leaves it to the caller'
		).toEqual(path.words ? [path.words.failed] : []);
		s.changing.oauth.resolve({ ok: false, kind: 'timeout' });
		await s.changing.running;
	});
});

describe('a save whose last try drops during a sign-in', () => {
	/** A save whose every try dropped, its last while a sign-in as
	 *  `user` was under way; returns the save and the sign-in. */
	async function lastDropDuring(user: string, id: string) {
		let answer: (e: unknown) => void = () => {};
		let tries = 0;
		const write = vi.fn<() => Promise<string>>(() =>
			++tries <= DROP_RETRY_GAPS_S.length
				? Promise.reject(dropped())
				: new Promise<string>((_, reject) => (answer = reject))
		);
		const pending = saveWhenTrackerAllows(
			'anilist',
			id,
			write,
			['progress'],
			{ user: 'u1' },
			words
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000);
		expect(write).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		const sign = signIn(user);
		await vi.advanceTimersByTimeAsync(0);
		answer(dropped());
		await vi.advanceTimersByTimeAsync(10_000);
		expect(notices(), 'the notice stays up through the sign-in').toEqual([words.retrying]);
		return { pending, sign };
	}

	it('says it was not saved when the sign-in is still open at the cap', async () => {
		const { pending, sign } = await lastDropDuring('u1', 'last-drop-cap');
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS);
		expect(await pending).toBeInstanceOf(UnreachedError);
		expect(notices()).toEqual([words.failed]);
		sign.oauth.resolve({ ok: false, kind: 'timeout' });
		await sign.running;
	});

	it('is let go of without a word once the sign-in succeeds as another user', async () => {
		const { pending, sign } = await lastDropDuring('u2', 'last-drop');
		sign.oauth.resolve({ ok: true, code: 'code', state: 'st' });
		await sign.running;
		await vi.advanceTimersByTimeAsync(0);
		expect(await pending).toBeInstanceOf(SupersededError);
		expect(notices()).toEqual([]);
	});
});

describe('a save whose first try is due during an account change', () => {
	it('goes once the change ends on the same user', async () => {
		const sign = signIn('u1');
		await vi.advanceTimersByTimeAsync(0);
		const write = vi.fn<() => Promise<string>>().mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows('anilist', 'first-1', write, ['progress'], {
			user: 'u1'
		});
		await vi.advanceTimersByTimeAsync(30_000);
		expect(write).not.toHaveBeenCalled();
		sign.oauth.resolve({ ok: true, code: 'code', state: 'st' });
		await sign.running;
		expect(await pending).toBe('saved');
	});

	it('is not saved when the change is still under way at the cap', async () => {
		const sign = signIn('u1');
		await vi.advanceTimersByTimeAsync(0);
		const write = vi.fn<() => Promise<string>>().mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			'first-2',
			write,
			['progress'],
			{ user: 'u1' },
			words
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS - 1000);
		expect(write).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		// Nothing tried, so nothing to say it dropped: the caller reports
		// it as a save that failed.
		expect(await pending).toBeInstanceOf(StillChangingError);
		expect(write).not.toHaveBeenCalled();
		expect(notices()).toEqual([]);
		sign.oauth.resolve({ ok: false, kind: 'timeout' });
		await sign.running;
	});
});
