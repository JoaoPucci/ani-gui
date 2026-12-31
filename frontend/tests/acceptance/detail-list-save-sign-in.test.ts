// Acceptance: a list save AniList holds back keeps its show's editor
// locked through a "Sign in again" begun while it waits, and the editor
// frees once the save lands as the same user.
//
// The viewer saves a show's list entry, and AniList holds it back for
// a few seconds. Its sign-in is then found expired, and the viewer
// presses "Sign in again" on the Accounts page. The browser sign-in
// takes longer than the save's wait. While it is under way the tracker
// names no user, and the save waits for it, since it may end on the
// same user and the save still go. The editor used to read the same
// moment as the account being gone and offer a fresh form, from which
// a second save could be made over the one still out. Now it stays
// locked on the save until the sign-in ends, and frees when the save
// lands.
//
// The editor shows only while some tracker is connected, and AniList is
// not connected through its sign-in, so the viewer has MAL connected as
// well. MAL is connected after the save was made, so the save is
// AniList's alone and only AniList's account decides the lock.
//
// Driven on the page: the detail page with its editor, the toast stack,
// and the Accounts page whose own "Sign in again" runs the real sign-in
// over a stubbed bridge, whose browser answers when the case says. The
// waits are the app's own timers, run by the case. Nothing on this path
// reads the video-sources switch; every case runs in both its states to
// show the lock does not depend on it.
//
// A save made while the sign-in is under way waits for it too, and
// locks the editor the same way: the lock is AniList's while its save
// waits, so MAL being signed in as someone else meanwhile does not lift
// it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { availabilityAnswer, errorAnswer } from '../answers';
import { m } from '../../src/lib/paraglide/messages';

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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import AccountPage from '../../src/routes/account/+page.svelte';
import ToastHost from '../../src/lib/components/ToastHost.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { __resetInFlightRefreshes } from '../../src/lib/account/fresh-bearer';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	AvailabilityBatchResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { AuthUrlResponse } from '../../src/lib/account/api';
import type {
	EntryView,
	ListEntry,
	PersistedAccount,
	Provider,
	Tokens,
	UserProfile
} from '../../src/lib/account/types';

const SHOW = '50497';
/** Shorter than the sign-in the case holds open. */
const RETRY_AFTER_S = 2;

const ANILIST: PersistedAccount = {
	access_token: 'anilist-bearer',
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: 'user-1',
	username: 'tester',
	avatar_url: null
};
const MAL: PersistedAccount = { ...ANILIST, access_token: 'mal-bearer', user_id: 'mal-1' };

let detailTarget: HTMLElement;
let pageTarget: HTMLElement;
let stack: HTMLElement;
let detail: ReturnType<typeof mount> | null = null;
let accountPage: ReturnType<typeof mount> | null = null;
let toasts: ReturnType<typeof mount> | null = null;
/** The list saves AniList received. */
let saves: number;
/** The reads of MAL's entry the page made. */
let malReads: number;
/** The state the sign-in asked the browser to carry back. */
let asked: string;
/** The browser's answer to the sign-in, given when the case says. */
let answerBrowser: (answer: { ok: true; code: string; state: string }) => void;

type Bridge = { aniGui?: unknown };

/** The bridge; the keychain holds AniList's sign-in, and MAL's too when
 *  `malSaved`. */
function installBridge(on: boolean, malSaved = false) {
	const saved: Partial<Record<Provider, PersistedAccount>> = malSaved
		? { anilist: ANILIST, mal: MAL }
		: { anilist: ANILIST };
	(window as unknown as Bridge).aniGui = {
		apiBase: API_BASE,
		flags: { video_sources: on },
		account: {
			getToken: async (provider: Provider) => {
				const payload = saved[provider];
				return payload ? { ok: true, payload } : { ok: false, kind: 'not_found' };
			},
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

const entry = (status: EntryView['status']) =>
	HttpResponse.json<EntryView | null>({ status, progress: 3 });

/** The backend: the show, AniList's entry (Dropped once a save has
 *  landed), MAL's, and the sign-in naming the same AniList user. The
 *  first list save AniList holds back; later ones it takes. */
function backend() {
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(String(params.id), `Show ${params.id}`, 12),
				status: 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 3,
				next_episode: 4,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 3,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/play`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/account/entry/anilist`, () =>
			entry(saves >= 2 ? 'dropped' : 'watching')
		),
		http.get(`${API_BASE}/api/account/entry/mal`, () => {
			malReads += 1;
			return entry('watching');
		}),
		http.post(`${API_BASE}/api/account/set/mal`, () =>
			HttpResponse.json<ListEntry | null>({
				provider: 'mal',
				media_id: 7,
				mal_id: 21,
				status: 'dropped',
				progress_episodes: 3,
				score_0_to_100: null,
				updated_at_epoch_s: 0,
				title: 'x'
			})
		),
		http.post(`${API_BASE}/api/account/set/anilist`, () => {
			saves += 1;
			if (saves === 1) {
				return errorAnswer(429, {
					kind: 'rate_limited',
					key: 'error.network.rate_limited',
					retry_after_secs: RETRY_AFTER_S,
					refused_by: 'anilist'
				});
			}
			return HttpResponse.json<ListEntry | null>({
				provider: 'anilist',
				media_id: 7,
				mal_id: 21,
				status: 'dropped',
				progress_episodes: 3,
				score_0_to_100: null,
				updated_at_epoch_s: 0,
				title: 'x'
			});
		}),
		http.post(`${API_BASE}/api/account/auth-url/:provider`, async ({ request }) => {
			asked = ((await request.json()) as { state: string }).state;
			return HttpResponse.json<AuthUrlResponse>({
				url: 'https://anilist.co/api/v2/oauth/authorize'
			});
		}),
		http.post(`${API_BASE}/api/account/exchange-code/:provider`, () =>
			HttpResponse.json<Tokens>({
				access_token: ANILIST.access_token,
				refresh_token: null,
				expires_at_epoch_s: ANILIST.expires_at_epoch_s
			})
		),
		http.post(`${API_BASE}/api/account/me/:provider`, () =>
			HttpResponse.json<UserProfile>({
				provider: 'anilist',
				stats: null,
				user_id: ANILIST.user_id,
				username: ANILIST.username,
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
		`timed out waiting for ${what}\n--- detail ---\n${detailTarget.textContent}\n--- toasts ---\n${stack.textContent}`
	);
}

const trigger = () => detailTarget.querySelector('.le-trigger') as HTMLButtonElement | null;
const statusSelect = () => detailTarget.querySelector('.le-select') as HTMLSelectElement | null;
const saveButton = () =>
	Array.from(detailTarget.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === m.detail_list_save()
	) ?? null;
const signInAgain = () =>
	Array.from(pageTarget.querySelectorAll<HTMLButtonElement>('button')).find(
		(b) => b.textContent?.trim() === m.account_card_action_reconnect()
	) ?? null;

/** The editor, opened: locked on the save still out, or free. */
async function openEditor(): Promise<'locked' | 'free'> {
	if (statusSelect() === null) {
		await until(() => trigger() !== null && !trigger()!.disabled, 'the list control');
		trigger()!.click();
		await until(() => statusSelect() !== null, 'the popover');
	}
	return statusSelect()!.disabled ? 'locked' : 'free';
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	saves = 0;
	malReads = 0;
	asked = '';
	answerBrowser = () => {};
	for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation(() => {});
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	setParams({ id: SHOW });
	accountStore.setConnected('anilist', ANILIST);
	// The app's timers are the case's to run, on the clock its waits are
	// read from; the clock still moves with real time, so requests answer
	// as they would.
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ['setTimeout', 'clearTimeout', 'performance']
	});
	detailTarget = document.createElement('div');
	pageTarget = document.createElement('div');
	stack = document.createElement('div');
	document.body.append(detailTarget, pageTarget, stack);
	toasts = mount(ToastHost, { target: stack });
});

afterEach(() => {
	if (detail) unmount(detail);
	if (accountPage) unmount(accountPage);
	if (toasts) unmount(toasts);
	detail = accountPage = toasts = null;
	detailTarget.remove();
	pageTarget.remove();
	stack.remove();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	(window as unknown as Bridge).aniGui = undefined;
	__resetInFlightRefreshes();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

for (const on of [false, true]) {
	describe(`a list save AniList holds back and a "Sign in again" begun while it waits, with the switch ${on ? 'on' : 'off'}`, () => {
		it('keeps the editor locked through the sign-in, and frees it once the save lands as the same user', async () => {
			installBridge(on);
			backend();
			detail = mount(DetailPage, { target: detailTarget });
			accountPage = mount(AccountPage, { target: pageTarget });

			// Dropped, saved, and held back by AniList.
			expect(await openEditor()).toBe('free');
			const select = statusSelect()!;
			select.value = 'dropped';
			select.dispatchEvent(new Event('change', { bubbles: true }));
			await until(() => saveButton() !== null, 'the Save control');
			saveButton()!.click();
			const busy = m.account_busy_saving({
				provider: m.account_provider_anilist(),
				seconds: RETRY_AFTER_S
			});
			await until(() => (stack.textContent ?? '').includes(busy), `the notice "${busy}"`);
			expect(saves).toBe(1);

			// MAL is connected too; AniList's sign-in is found expired, and the
			// viewer signs in again; the browser is slow to answer.
			accountStore.setConnected('mal', MAL);
			accountStore.setExpired('anilist', ANILIST);
			await until(() => signInAgain() !== null, 'the Sign in again control');
			signInAgain()!.click();
			await until(() => asked !== '', 'the browser sign-in to open');
			expect(accountStore.byProvider.anilist.kind).toBe('connecting');

			// The save's wait ends while the sign-in is under way.
			await vi.advanceTimersByTimeAsync(RETRY_AFTER_S * 1000 + 10_000);
			expect(saves, 'nothing is sent while the sign-in is under way').toBe(1);
			expect(await openEditor(), 'the editor stays locked on the save').toBe('locked');
			expect(statusSelect()!.value).toBe('dropped');
			expect(detailTarget.textContent ?? '').toContain(m.detail_list_saving());

			answerBrowser({ ok: true, code: 'code', state: asked });
			await until(
				() => (stack.textContent ?? '').includes(m.detail_list_saved()),
				'the saved toast'
			);
			expect(saves, 'the save went once the sign-in ended on the same user').toBe(2);
			await until(() => statusSelect() === null, 'the popover on the sent form to close');
			expect(await openEditor(), 'the editor is free once the save landed').toBe('free');
		});

		it('keeps the editor locked on a save made during the sign-in, though MAL then changes user', async () => {
			installBridge(on, true);
			backend();
			detail = mount(DetailPage, { target: detailTarget });
			accountPage = mount(AccountPage, { target: pageTarget });
			await until(() => accountStore.byProvider.mal.kind === 'connected', "MAL's sign-in to load");

			// AniList's sign-in is found expired, and the viewer signs in
			// again; the browser is slow to answer.
			accountStore.setExpired('anilist', ANILIST);
			await until(() => signInAgain() !== null, 'the Sign in again control');
			signInAgain()!.click();
			await until(() => asked !== '', 'the browser sign-in to open');

			// Saved meanwhile: MAL takes it, AniList's waits for the sign-in.
			expect(await openEditor()).toBe('free');
			const select = statusSelect()!;
			select.value = 'dropped';
			select.dispatchEvent(new Event('change', { bubbles: true }));
			await until(() => saveButton() !== null, 'the Save control');
			saveButton()!.click();
			await until(() => statusSelect()?.disabled === true, 'the editor locked on the save');

			// MAL is signed in as someone else, and the page reads the entry
			// for the new account; AniList's save is still out.
			const readsBefore = malReads;
			accountStore.setConnected('mal', { ...MAL, user_id: 'mal-2', access_token: 'mal-bearer-2' });
			await until(() => malReads > readsBefore, "the new account's read");
			await vi.advanceTimersByTimeAsync(10_000);
			expect(saves, 'nothing is sent to AniList during its sign-in').toBe(0);
			expect(await openEditor(), "the editor stays locked on AniList's save").toBe('locked');

			answerBrowser({ ok: true, code: 'code', state: asked });
			await until(() => saves >= 2, "AniList's save, once the sign-in ended on the same user");
			await until(() => statusSelect() === null, 'the popover on the sent form to close');
			expect(await openEditor(), 'the editor is free once the save landed').toBe('free');
		});
	});
}
