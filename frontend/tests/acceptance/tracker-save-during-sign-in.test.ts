// Acceptance: a progress save tried again after its connection dropped
// waits out a sign-in the viewer starts meanwhile, and is saved when the
// sign-in ends on the same user.
//
// A watched episode's progress could not reach AniList, and the notice
// says it is being tried again. The sign-in is marked expired, and the
// viewer presses "Sign in again" on the Accounts page; the browser
// sign-in takes longer than the gap to the next try. While it is under
// way the tracker names no user, and the save used to be let go of at
// the try that fell due then: its notice went, nothing was sent, and
// when the sign-in ended on the same user the episode was not saved and
// nothing said so. Now the save waits for the sign-in, its notice up,
// and goes once it ends on the same user.
//
// The viewer may also watch the next episode while the browser is
// open. That save waits for the sign-in too, and is the one AniList
// gets once it ends on the same user; the older save, which it covers,
// is not sent again.
//
// Driven on the page: the layout boots the sign-in from the keychain
// and renders the toast stack, the progress goes through the call the
// play surfaces make, and "Sign in again" is the Accounts page's own
// button, running the real sign-in over a stubbed bridge whose browser
// answers when the case says. The waits are the app's own timers, run
// by the case. Nothing on this path reads the video-sources switch;
// every case runs in both its states to show the save does not depend
// on it. The ways a sign-in can end are walked in the unit tests
// (busy-save-sign-in.test.ts).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers } from './home-handlers';
import { errorAnswer } from '../answers';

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
import { syncWatchedToTrackers } from '../../src/lib/account/push-watched';
import { DROP_RETRY_GAPS_S } from '../../src/lib/account/connection-drop';
import { __resetInFlightRefreshes } from '../../src/lib/account/fresh-bearer';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type { AuthUrlResponse } from '../../src/lib/account/api';
import type {
	ListEntry,
	PersistedAccount,
	Provider,
	Tokens,
	UserProfile
} from '../../src/lib/account/types';
import type { AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';

const KITSU_ID = '42';
const FRIEREN = { title: 'Frieren', single: false };

const SIGNED_IN: PersistedAccount = {
	access_token: 'anilist-bearer-9d04',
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
/** The progress saves the backend received. */
let sent: Record<string, unknown>[];
/** The state the sign-in asked the browser to carry back. */
let asked: string;
/** The browser's answer to the sign-in, given when the case says. */
let answerBrowser: (answer: { ok: true; code: string; state: string }) => void;

type Bridge = { aniGui?: unknown };

function installBridge(on: boolean) {
	(window as unknown as Bridge).aniGui = {
		apiBase: API_BASE,
		flags: { video_sources: on },
		account: {
			getToken: async (provider: Provider) =>
				provider === 'anilist'
					? { ok: true, payload: SIGNED_IN }
					: { ok: false, kind: 'not_found' },
			setToken: async () => ({ ok: true }),
			clearToken: async () => ({ ok: true }),
			openOAuth: () =>
				new Promise((resolve) => {
					answerBrowser = resolve;
				}),
			cancelOAuth: async () => true
		}
	};
}

/** The backend: the first progress save could not reach AniList, every
 *  later one is taken; the sign-in's exchange and profile name the same
 *  user. */
function backend() {
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		...homeHandlers({}, [
			http.post(`${API_BASE}/api/account/update/anilist`, async ({ request }) => {
				sent.push((await request.json()) as Record<string, unknown>);
				if (sent.length === 1) {
					return errorAnswer(503, { kind: 'network', key: 'error.network.unreachable' });
				}
				return HttpResponse.json<ListEntry | null>(null);
			}),
			http.post(`${API_BASE}/api/account/auth-url/:provider`, async ({ request }) => {
				asked = ((await request.json()) as { state: string }).state;
				return HttpResponse.json<AuthUrlResponse>({
					url: 'https://anilist.co/api/v2/oauth/authorize'
				});
			}),
			http.post(`${API_BASE}/api/account/exchange-code/:provider`, () =>
				HttpResponse.json<Tokens>({
					access_token: SIGNED_IN.access_token,
					refresh_token: null,
					expires_at_epoch_s: SIGNED_IN.expires_at_epoch_s
				})
			),
			http.post(`${API_BASE}/api/account/me/:provider`, () =>
				HttpResponse.json<UserProfile>({
					provider: 'anilist',
					stats: null,
					user_id: SIGNED_IN.user_id,
					username: SIGNED_IN.username,
					avatar_url: null
				})
			),
			http.post(`${API_BASE}/api/account/list/:provider`, () => HttpResponse.json<ListEntry[]>([])),
			http.get(`${API_BASE}/api/account/list/:provider/cached`, () =>
				HttpResponse.json<ListEntry[]>([])
			),
			http.post(`${API_BASE}/api/kitsu/by-mal-ids`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			)
		])
	);
}

/** Wait for `predicate`, running the app's timers 10 ms a look. */
async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await vi.advanceTimersByTimeAsync(10);
	}
	throw new Error(
		`timed out waiting for ${what}\n--- page ---\n${layoutTarget.textContent}\n${pageTarget.textContent}`
	);
}

/** The notices on screen, by their words. */
const notices = () =>
	Array.from(layoutTarget.querySelectorAll('.toast .message')).map(
		(el) => el.textContent?.trim() ?? ''
	);
const retrying = () =>
	m.account_unreached_retrying({
		provider: m.account_provider_anilist(),
		episode: 5,
		title: 'Frieren'
	});
/** What would say the save failed: in its notice, or as a toast. */
const FAILED = (): string[] => [
	m.account_unreached_failed({
		provider: m.account_provider_anilist(),
		episode: 5,
		title: 'Frieren'
	}),
	m.account_progress_save_failed({ provider: m.account_provider_anilist() })
];

function signInAgain(): HTMLButtonElement | null {
	return (
		Array.from(pageTarget.querySelectorAll<HTMLButtonElement>('button')).find(
			(b) => b.textContent?.trim() === m.account_card_action_reconnect()
		) ?? null
	);
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	sent = [];
	asked = '';
	answerBrowser = () => {};
	for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation(() => {});
	// The app's timers are the case's to run, on the clock its waits are
	// read from; the clock still moves with real time, so requests answer
	// as they would.
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ['setTimeout', 'clearTimeout', 'performance']
	});
	layoutTarget = document.createElement('div');
	pageTarget = document.createElement('div');
	document.body.append(layoutTarget, pageTarget);
});

afterEach(async () => {
	if (accountPage) unmount(accountPage);
	if (layout) unmount(layout);
	accountPage = null;
	layout = null;
	layoutTarget.remove();
	pageTarget.remove();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	(window as unknown as Bridge).aniGui = undefined;
	__resetInFlightRefreshes();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

for (const on of [false, true]) {
	describe(`a dropped progress save and a sign-in started while it is tried again, with the switch ${on ? 'on' : 'off'}`, () => {
		it('keeps its notice through the sign-in, and is saved once the sign-in ends on the same user', async () => {
			installBridge(on);
			backend();
			const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
			layout = mount(Layout, { target: layoutTarget, props: { children } });
			accountPage = mount(AccountPage, { target: pageTarget });
			await until(
				() => accountStore.byProvider.anilist.kind === 'connected',
				'the sign-in to load'
			);

			const write = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
			await until(() => notices().includes(retrying()), 'the notice that it is tried again');
			expect(sent).toHaveLength(1);

			// The sign-in is found expired, as a refused read marks it, and
			// the viewer signs in again; the browser is slow to answer.
			accountStore.setExpired('anilist', SIGNED_IN);
			await until(() => signInAgain() !== null, 'the Sign in again control');
			signInAgain()!.click();
			await until(() => accountStore.byProvider.anilist.kind === 'connecting', 'the sign-in');
			await until(() => asked !== '', 'the browser sign-in to open');

			// The next try falls due while the sign-in is under way.
			await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + 10_000);
			expect(sent, 'nothing is sent while the sign-in is under way').toHaveLength(1);
			expect(notices(), 'the notice stays up through the sign-in').toContain(retrying());

			answerBrowser({ ok: true, code: 'code', state: asked });
			await until(() => accountStore.byProvider.anilist.kind === 'connected', 'the sign-in to end');
			await write;
			expect(sent, 'the save went once the sign-in ended on the same user').toHaveLength(2);
			expect(sent[1]).toMatchObject({ kitsu_id: KITSU_ID, progress: 5 });
			await until(() => !notices().includes(retrying()), 'the notice gone');
			const failed = FAILED();
			expect(
				notices().filter((n) => failed.includes(n)),
				'nothing says it failed'
			).toEqual([]);
		});

		it('saves the next episode watched during the sign-in once it ends on the same user, in place of the older save', async () => {
			installBridge(on);
			backend();
			const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
			layout = mount(Layout, { target: layoutTarget, props: { children } });
			accountPage = mount(AccountPage, { target: pageTarget });
			await until(
				() => accountStore.byProvider.anilist.kind === 'connected',
				'the sign-in to load'
			);

			const older = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
			await until(() => notices().includes(retrying()), 'the notice that it is tried again');

			accountStore.setExpired('anilist', SIGNED_IN);
			await until(() => signInAgain() !== null, 'the Sign in again control');
			signInAgain()!.click();
			await until(() => asked !== '', 'the browser sign-in to open');

			// The viewer watches the next episode while the browser is open,
			// and the older save's next try falls due.
			const newer = syncWatchedToTrackers(KITSU_ID, 6, 28, false, FRIEREN);
			await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + 10_000);
			expect(sent, 'nothing more is sent while the sign-in is under way').toHaveLength(1);

			answerBrowser({ ok: true, code: 'code', state: asked });
			await until(() => accountStore.byProvider.anilist.kind === 'connected', 'the sign-in to end');
			await Promise.all([older, newer]);
			expect(
				sent.map((body) => body.progress),
				'the next episode reaches AniList, and the older save is not sent again'
			).toEqual([5, 6]);
			await until(() => !notices().includes(retrying()), 'the notice gone');
			const failed = [
				...FAILED(),
				m.account_unreached_failed({
					provider: m.account_provider_anilist(),
					episode: 6,
					title: 'Frieren'
				})
			];
			expect(
				notices().filter((n) => failed.includes(n)),
				'nothing says it failed'
			).toEqual([]);
		});
	});
}
