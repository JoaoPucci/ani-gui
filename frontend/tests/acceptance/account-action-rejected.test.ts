// Acceptance: an account action whose bridge call fails never leaves
// the account stuck.
//
// Signing in, cancelling a sign-in and disconnecting each ask the
// Electron main process for something over IPC: open the browser and
// wait for the callback, stop that wait, delete the saved token. The
// main process catches its own failures and answers with a reason, but
// the IPC call itself can still fail, and then the app learns nothing
// about whether the request was carried out. The app has no reload, so
// a card left on "Signing in…", or an account left mid-change, stayed
// that way until it was restarted.
//
// Each scenario fails one of those calls on the Accounts page and
// checks that the card comes back to something the user can act on,
// that it shows what the disk really holds, and that a notice says what
// went wrong.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import Layout from '../../src/routes/+layout.svelte';
import AccountPage from '../../src/routes/account/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { updateStore } from '../../src/lib/update/store.svelte';
import type { PersistedAccount, Provider } from '../../src/lib/account/types';

import type { AuthUrlResponse } from '../../src/lib/account/api';
import type { ListEntry, Tokens, UserProfile } from '../../src/lib/account/types';
import type { AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';
import { errorAnswer } from '../answers';
const SIGN_IN_FAILED = 'Sign-in failed. Try again.';
const SIGN_IN_CANCELLED = 'Sign-in was cancelled.';
const CLEAR_FAILED = "Couldn't remove your sign-in from this computer. Try again.";

const SAVED: PersistedAccount = {
	access_token: 'al-bearer',
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: '7',
	username: 'shiro',
	avatar_url: null
};

let layoutTarget: HTMLElement;
let pageTarget: HTMLElement;
let layout: ReturnType<typeof mount> | null = null;
let accountPage: ReturnType<typeof mount> | null = null;

/** What the keychain holds per provider. */
let disk: Partial<Record<Provider, PersistedAccount>> = {};

interface BridgeCalls {
	openOAuth?: () => Promise<unknown>;
	cancelOAuth?: () => Promise<unknown>;
	clearToken?: (provider: Provider) => Promise<unknown>;
}

function installBridge(calls: BridgeCalls) {
	(window as unknown as { aniGui: unknown }).aniGui = {
		apiBase: API_BASE,
		account: {
			getToken: async (provider: Provider) =>
				disk[provider] ? { ok: true, payload: disk[provider] } : { ok: false, kind: 'not_found' },
			setToken: async () => ({ ok: true }),
			clearToken: calls.clearToken ?? (async () => ({ ok: true })),
			openOAuth: calls.openOAuth ?? (() => new Promise(() => {})),
			cancelOAuth: calls.cancelOAuth ?? (async () => true)
		}
	};
}

const ipcFailure = () => Promise.reject(new Error('An object could not be cloned.'));

const toastTexts = () =>
	Array.from(layoutTarget.querySelectorAll('.toast .message')).map(
		(el) => el.textContent?.trim() ?? ''
	);

function card(provider: Provider): HTMLElement {
	const name = provider === 'anilist' ? 'AniList' : 'MyAnimeList';
	const found = Array.from(pageTarget.querySelectorAll<HTMLElement>('.provider-card')).find(
		(el) => el.querySelector('.provider-name')?.textContent?.trim() === name
	);
	if (!found) throw new Error(`no ${name} card`);
	return found;
}

function button(provider: Provider, label: string): HTMLButtonElement {
	const found = Array.from(card(provider).querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === label
	);
	if (!found) throw new Error(`no "${label}" button on the ${provider} card`);
	return found;
}

const buttonLabels = (provider: Provider) =>
	Array.from(card(provider).querySelectorAll('button')).map((b) => b.textContent?.trim());

async function settle(steps = 40) {
	for (let i = 0; i < steps; i++) await new Promise((r) => setTimeout(r, 5));
}

async function open() {
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		...homeHandlers({}, [
			http.post(`${API_BASE}/api/account/auth-url/:provider`, () =>
				HttpResponse.json<AuthUrlResponse>({ url: 'https://anilist.co/api/v2/oauth/authorize?x=1' })
			),
			http.post(`${API_BASE}/api/account/list/:provider`, () => HttpResponse.json<ListEntry[]>([])),
			http.get(`${API_BASE}/api/account/list/:provider/cached`, () =>
				HttpResponse.json<ListEntry[]>([])
			),
			http.delete(
				`${API_BASE}/api/account/list/:provider/cache`,
				() => new HttpResponse(null, { status: 204 })
			),
			http.post(`${API_BASE}/api/kitsu/by-mal-ids`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			)
		])
	);
	const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
	layout = mount(Layout, { target: layoutTarget, props: { children } });
	accountPage = mount(AccountPage, { target: pageTarget });
	await settle();
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	disk = {};
	layoutTarget = document.createElement('div');
	pageTarget = document.createElement('div');
	document.body.append(layoutTarget, pageTarget);
});

afterEach(async () => {
	await settle(4);
	if (accountPage) unmount(accountPage);
	if (layout) unmount(layout);
	accountPage = null;
	layout = null;
	layoutTarget.remove();
	pageTarget.remove();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	(window as unknown as { aniGui?: unknown }).aniGui = undefined;
});

describe('an account action whose bridge call fails', () => {
	it('a sign-in that cannot reach the browser comes back to Sign in and says it failed', async () => {
		installBridge({ openOAuth: ipcFailure });
		await open();
		expect(card('anilist').dataset.state).toBe('disconnected');

		button('anilist', 'Sign in').click();
		await settle();

		expect(card('anilist').dataset.state).toBe('disconnected');
		expect(buttonLabels('anilist')).toEqual(['Sign in']);
		expect(toastTexts()).toEqual([SIGN_IN_FAILED]);
	});

	it('a cancel that cannot reach the browser wait still cancels the sign-in', async () => {
		installBridge({ cancelOAuth: ipcFailure });
		await open();

		button('anilist', 'Sign in').click();
		await settle();
		expect(card('anilist').dataset.state).toBe('connecting');

		button('anilist', 'Cancel').click();
		await settle();

		expect(card('anilist').dataset.state).toBe('disconnected');
		expect(buttonLabels('anilist')).toEqual(['Sign in']);
		expect(toastTexts()).toEqual([SIGN_IN_CANCELLED]);
	});

	it('a disconnect whose clear cannot be confirmed shows the sign-in still saved and says the clear failed', async () => {
		disk.anilist = SAVED;
		installBridge({ clearToken: ipcFailure });
		await open();
		expect(card('anilist').dataset.state).toBe('connected');

		button('anilist', 'Disconnect').click();
		await settle();

		expect(card('anilist').dataset.state).toBe('connected');
		expect(button('anilist', 'Disconnect').disabled).toBe(false);
		expect(accountStore.accountChanging.anilist).toBe(false);
		expect(toastTexts()).toEqual([CLEAR_FAILED]);
	});

	it('a disconnect whose clear landed before its answer was lost ends signed out, with no failure notice', async () => {
		disk.anilist = SAVED;
		installBridge({
			clearToken: (provider) => {
				delete disk[provider];
				return ipcFailure();
			}
		});
		await open();

		button('anilist', 'Disconnect').click();
		await settle();

		expect(card('anilist').dataset.state).toBe('disconnected');
		expect(buttonLabels('anilist')).toEqual(['Sign in']);
		expect(toastTexts()).toEqual([]);
	});

	it('a disconnect from the topbar chip whose clear cannot be confirmed settles the same way', async () => {
		disk.anilist = SAVED;
		installBridge({ clearToken: ipcFailure });
		await open();

		const trigger = layoutTarget.querySelector<HTMLButtonElement>('.account-chip-trigger');
		if (!trigger) throw new Error('no account chip');
		trigger.click();
		await settle(4);
		const disconnect = Array.from(
			layoutTarget.querySelectorAll<HTMLButtonElement>('.account-chip-pop-action')
		).find((b) => b.textContent?.trim() === 'Disconnect');
		if (!disconnect) throw new Error('no Disconnect in the chip');
		disconnect.click();
		await settle();

		expect(accountStore.byProvider.anilist.kind).toBe('connected');
		expect(accountStore.accountChanging.anilist).toBe(false);
		expect(card('anilist').dataset.state).toBe('connected');
		expect(toastTexts()).toEqual([CLEAR_FAILED]);
	});
});

// A step of the action that throws (the store taking the sign-in, or
// the disconnect) is the same doubt as a call that fails: the app does
// not know what landed. The click holds no promise, so before the guard
// the throw escaped and the card stayed on "Signing in…", or the
// account stayed mid-change, until a restart.
describe('an account action whose step throws', () => {
	function signInAnswers() {
		let asked = '';
		server.use(
			http.post(`${API_BASE}/api/account/auth-url/:provider`, async ({ request }) => {
				asked = ((await request.json()) as { state: string }).state;
				return HttpResponse.json<AuthUrlResponse>({
					url: 'https://anilist.co/api/v2/oauth/authorize'
				});
			}),
			http.post(`${API_BASE}/api/account/exchange-code/:provider`, () =>
				HttpResponse.json<Tokens>({
					access_token: SAVED.access_token,
					refresh_token: null,
					expires_at_epoch_s: SAVED.expires_at_epoch_s
				})
			),
			http.post(`${API_BASE}/api/account/me/:provider`, () =>
				HttpResponse.json<UserProfile>({
					provider: 'anilist',
					stats: null,
					user_id: SAVED.user_id,
					username: SAVED.username,
					avatar_url: null
				})
			)
		);
		return async () => ({ ok: true, code: 'code', state: asked });
	}

	it('a sign-in the keychain refused, whose failure state throws as it is taken, comes back to Sign in and says it failed', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		installBridge({});
		await open();
		const openOAuth = signInAnswers();
		installBridge({ openOAuth });
		// The keychain refuses the save, so the disk does not hold it.
		(window as unknown as { aniGui: { account: { setToken: unknown } } }).aniGui.account.setToken =
			async () => ({ ok: false, kind: 'keyring_unavailable' });
		const take = vi.spyOn(accountStore, 'setError').mockImplementationOnce(() => {
			throw new Error('taking the failure threw');
		});

		button('anilist', 'Sign in').click();
		await settle();

		expect(take).toHaveBeenCalled();
		expect(card('anilist').dataset.state).toBe('disconnected');
		expect(buttonLabels('anilist')).toEqual(['Sign in']);
		expect(toastTexts()).toEqual([SIGN_IN_FAILED]);
		expect(logged).toHaveBeenCalled();
		take.mockRestore();
	});

	it('a sign-in whose taking throws after it saved ends signed in, with no failure notice', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		installBridge({});
		await open();
		const openOAuth = signInAnswers();
		installBridge({ openOAuth });
		(window as unknown as { aniGui: { account: { setToken: unknown } } }).aniGui.account.setToken =
			async (provider: Provider, payload: PersistedAccount) => {
				disk[provider] = payload;
				return { ok: true };
			};
		const take = vi.spyOn(accountStore, 'setConnected').mockImplementationOnce(() => {
			throw new Error('taking the sign-in threw');
		});

		button('anilist', 'Sign in').click();
		await settle();

		expect(take).toHaveBeenCalled();
		expect(card('anilist').dataset.state).toBe('connected');
		expect(toastTexts()).toEqual([]);
		take.mockRestore();
	});

	it('a disconnect whose last step throws after the clear landed ends signed out, with no notice', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		disk.anilist = SAVED;
		installBridge({
			clearToken: async (provider) => {
				delete disk[provider];
				return { ok: true };
			}
		});
		await open();
		expect(card('anilist').dataset.state).toBe('connected');
		const drop = vi.spyOn(accountStore, 'setDisconnected').mockImplementationOnce(() => {
			throw new Error('taking the disconnect threw');
		});

		button('anilist', 'Disconnect').click();
		await settle();

		expect(drop).toHaveBeenCalled();
		expect(accountStore.accountChanging.anilist).toBe(false);
		expect(card('anilist').dataset.state).toBe('disconnected');
		expect(buttonLabels('anilist')).toEqual(['Sign in']);
		expect(toastTexts()).toEqual([]);
		drop.mockRestore();
	});
});

// The layout and the Accounts page start the hydrate at launch, and the
// layout its update check, and none holds a promise of them. Before
// their guards, a step that threw rejected out of them, unlogged.
describe('what the layout and the Accounts page start at launch, with a step that throws', () => {
	let escaped: unknown[];
	const note = (e: unknown) => escaped.push(e);
	beforeEach(() => {
		escaped = [];
		process.on('unhandledRejection', note);
	});
	afterEach(() => {
		process.off('unhandledRejection', note);
		vi.restoreAllMocks();
	});

	it('a hydrate whose sign-in throws as it applies costs that provider its read, logged, and applies the others', async () => {
		// Applying the AniList sign-in throws in both hydrates (the
		// layout's and the page's): AniList stays signed out, each throw
		// is logged, and MyAnimeList is applied.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('applying the sign-in threw');
		const bump = accountStore.bumpGeneration.bind(accountStore);
		vi.spyOn(accountStore, 'bumpGeneration').mockImplementation((p: Provider) => {
			if (p === 'anilist') throw thrown;
			bump(p);
		});
		accountStore.readsSettled = false;
		disk.anilist = SAVED;
		disk.mal = { ...SAVED, username: 'mal-user' };
		installBridge({});
		await open();
		expect(card('mal').dataset.state).toBe('connected');
		expect(card('anilist').dataset.state).toBe('disconnected');
		expect(accountStore.readsSettled).toBe(true);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(2);
		expect(escaped).toEqual([]);
	});

	it('an update check whose badge throws taking the answer is logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the badge threw');
		const take = vi.spyOn(updateStore, 'setAvailable').mockImplementationOnce(() => {
			throw thrown;
		});
		installBridge({});
		await open();
		expect(take).toHaveBeenCalled();
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		expect(escaped).toEqual([]);
	});
});
