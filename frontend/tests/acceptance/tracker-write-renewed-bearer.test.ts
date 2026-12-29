// Acceptance: a write MyAnimeList refuses the bearer for renews the
// sign-in once, quietly, and the next write goes with the renewed one;
// the renewed bearer refused in turn within five minutes ends the
// sign-in, and the notice asks to sign in again.
//
// MyAnimeList's sign-in carries a refresh token, so a refused bearer
// is first renewed (`refused-bearer.ts`). A tracker that took the
// renewal but refuses what it issued would otherwise renew on every
// write: inside the loop window (`REFUSAL_LOOP_WINDOW_MS`) a refusal of
// the bearer a refusal renewed to ends the sign-in instead, and past
// it a refusal is renewed again. AniList, with no refresh token, ends
// on the first refusal (tracker-write-refused-bearer.test.ts).
//
// Each call the viewer makes, the progress write a watched episode
// sends and the list editor's save and removal, meets the refusal on
// the page as the app runs it: the layout boots the sign-in from the
// keychain and shows the sign-in notice, the editor or the progress
// sync makes the write, and the backend answers. Nothing on this path
// reads the video-sources switch (in the layout only the live-results
// filter does); every case runs in both its states to show the write
// path does not depend on it. The page logs which call failed and why,
// and no line it logs carries a bearer or a refresh token.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';
import { inspect } from 'node:util';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { errorAnswer } from '../answers';
import { afterRead, watchPageFetches } from './page-fetches';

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
import ListEntryEditor from '../../src/lib/components/ListEntryEditor.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { syncWatchedToTrackers } from '../../src/lib/account/push-watched';
import { __resetInFlightRefreshes } from '../../src/lib/account/fresh-bearer';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type {
	EntryView,
	ListEntry,
	PersistedAccount,
	Provider,
	Tokens
} from '../../src/lib/account/types';

const KITSU_ID = '42';
/** The bearer the keychain holds, and the ones each renewal issues. */
const FIRST = 'mal-bearer-first-5e2a';
const RENEWED = ['mal-bearer-renewed-71c0', 'mal-bearer-renewed-again-0b9d'];
const REFRESH = ['mal-refresh-first-c34f', 'mal-refresh-renewed-8d16', 'mal-refresh-again-4a07'];
const SECRETS = [FIRST, ...RENEWED, ...REFRESH];

const SIGNED_IN: PersistedAccount = {
	access_token: FIRST,
	refresh_token: REFRESH[0],
	expires_at_epoch_s: 4_000_000_000,
	user_id: '7',
	username: 'shiro',
	avatar_url: null
};

/** The calls a refused bearer is met on, each made as the viewer makes
 *  it, and the endpoint it is sent to. */
type Call = 'progress write' | 'list save' | 'list removal';
const CALLS: { call: Call; method: 'post' | 'delete'; path: string }[] = [
	{ call: 'progress write', method: 'post', path: '/api/account/update/mal' },
	{ call: 'list save', method: 'post', path: '/api/account/set/mal' },
	{ call: 'list removal', method: 'delete', path: '/api/account/entry/mal' }
];

const ENTRY: ListEntry = {
	provider: 'mal',
	media_id: 9,
	mal_id: 9,
	status: 'watching',
	progress_episodes: 4,
	score_0_to_100: null,
	updated_at_epoch_s: 1_700_000_000,
	title: 'A show'
};

let layoutTarget: HTMLElement;
let editorTarget: HTMLElement;
let layout: ReturnType<typeof mount> | null = null;
let editor: ReturnType<typeof mount> | null = null;
let logged: string[];
/** The bearers each write went with, in order. */
let sentWith: string[];
/** The refresh tokens each renewal exchanged, in order. */
let renewedFrom: string[];
/** The bearers the tracker refuses. */
let refusing: Set<string>;
let fetches: ReturnType<typeof watchPageFetches>;

/** The loop window, as the case states it: five minutes. */
const FIVE_MINUTES = 5 * 60_000;
/** The time the cases that step the clock start at. */
const T = 1_800_000_000_000;

type Bridge = { aniGui?: unknown };

function installBridge(on: boolean) {
	(window as unknown as Bridge).aniGui = {
		apiBase: API_BASE,
		flags: { video_sources: on },
		account: {
			getToken: async (provider: Provider) =>
				provider === 'mal' ? { ok: true, payload: SIGNED_IN } : { ok: false, kind: 'not_found' },
			setToken: async () => ({ ok: true }),
			clearToken: async () => ({ ok: true })
		}
	};
}

const bearerOf = (request: Request) =>
	(request.headers.get('authorization') ?? '').replace(/^Bearer /, '');

/** The backend: the write answers the tracker's refusal for a bearer it
 *  refuses, and each renewal issues the next bearer. */
function backend(write: (typeof CALLS)[number]) {
	const answer = ({ request }: { request: Request }) => {
		const bearer = bearerOf(request);
		sentWith.push(bearer);
		if (refusing.has(bearer))
			return errorAnswer(401, { kind: 'invalid_token', key: 'error.stream.invalid_token' });
		return write.method === 'delete'
			? new HttpResponse(null, { status: 204 })
			: HttpResponse.json<ListEntry>(ENTRY);
	};
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/account/entry/mal`, () =>
			HttpResponse.json<EntryView>({ status: 'watching', progress: 4 })
		),
		http.post(`${API_BASE}/api/account/refresh/mal`, async ({ request }) => {
			const { refresh_token } = (await request.json()) as { refresh_token: string };
			renewedFrom.push(refresh_token);
			const n = renewedFrom.length;
			return HttpResponse.json<Tokens>({
				access_token: RENEWED[n - 1] ?? `mal-bearer-${n}`,
				refresh_token: REFRESH[n] ?? `mal-refresh-${n}`,
				expires_at_epoch_s: 4_000_000_000
			});
		}),
		write.method === 'delete'
			? http.delete(`${API_BASE}${write.path}`, answer)
			: http.post(`${API_BASE}${write.path}`, answer)
	);
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = performance.now() + timeoutMs;
	while (!predicate()) {
		if (performance.now() > deadline)
			throw new Error(
				`timed out waiting for ${what}\n--- page ---\n${layoutTarget.textContent}\n${editorTarget.textContent}\n--- log ---\n${logged.join('\n')}`
			);
		await new Promise((r) => setTimeout(r, 5));
	}
}

const mal = () => accountStore.byProvider.mal;
const holding = (bearer: string) => {
	const state = mal();
	return state.kind === 'connected' && state.account.access_token === bearer;
};

/** The notices on screen, by their words. */
const notices = () =>
	Array.from(layoutTarget.querySelectorAll('.toast .message')).map(
		(el) => el.textContent?.trim() ?? ''
	);
const REFUSED = () => m.account_signin_refused_message({ provider: 'MAL' });
/** Every sign-in notice the layout can show for MyAnimeList: a quiet
 *  renewal shows none of them. */
const SIGN_IN_COPY = () => [
	m.account_expiry_toast_message({ provider: 'MAL' }),
	REFUSED(),
	m.account_signin_unreachable_message({ provider: 'MAL' }),
	m.account_signin_unknown_message({ provider: 'MAL' })
];
const signInNotices = () => notices().filter((n) => SIGN_IN_COPY().some((c) => c === n));

/** What the viewer is told when `call` fails, and when it goes through
 *  (a progress write that goes through says nothing). */
function told(call: Call): { failed: string; done: string | null } {
	if (call === 'progress write')
		return {
			failed: m.account_progress_save_failed({ provider: m.account_provider_mal() }),
			done: null
		};
	return {
		failed: m.detail_list_save_failed(),
		done: call === 'list save' ? m.detail_list_saved() : m.detail_list_removed()
	};
}
const count = (text: string) => notices().filter((n) => n === text).length;

const buttonNamed = (label: string) =>
	Array.from(editorTarget.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === label
	) ?? null;

async function boot(on: boolean, write: (typeof CALLS)[number]) {
	installBridge(on);
	backend(write);
	const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
	layout = mount(Layout, { target: layoutTarget, props: { children } });
	await until(() => holding(FIRST), 'the sign-in to load');
}

/** Make `call` once, as the viewer does, and wait until the page has
 *  read its answer: the progress sync has settled, or the editor has
 *  told the viewer how its write ended. A failed editor write leaves the
 *  popover open, and the viewer tries again from it. */
async function make(call: Call, ends: 'failed' | 'done') {
	const before = sentWith.length;
	const said = told(call)[ends];
	const already = said === null ? 0 : count(said);
	if (call === 'progress write') {
		await syncWatchedToTrackers(KITSU_ID, 5);
	} else {
		if (!editor) {
			editor = mount(ListEntryEditor, {
				target: editorTarget,
				props: { kitsuId: KITSU_ID, total: 12, current: { status: 'watching', progress: 4 } }
			});
			(editorTarget.querySelector('button') as HTMLButtonElement).click();
			if (call === 'list save') {
				await until(() => editorTarget.querySelector('select') !== null, 'the status control');
				const select = editorTarget.querySelector('select') as HTMLSelectElement;
				select.value = 'on_hold';
				select.dispatchEvent(new Event('change', { bubbles: true }));
			}
		}
		const label = call === 'list save' ? m.detail_list_save() : m.detail_list_remove();
		await until(() => {
			const b = buttonNamed(label);
			return b !== null && !b.disabled;
		}, `the ${label} control`);
		buttonNamed(label)!.click();
	}
	await until(() => sentWith.length > before, `the ${call} to be sent`);
	if (said !== null) await until(() => count(said) > already, `"${said}" on screen`);
	await afterRead();
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	logged = [];
	sentWith = [];
	renewedFrom = [];
	refusing = new Set();
	for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
			logged.push(
				args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 8 }))).join(' ')
			);
		});
	fetches = watchPageFetches();
	layoutTarget = document.createElement('div');
	editorTarget = document.createElement('div');
	document.body.appendChild(layoutTarget);
	document.body.appendChild(editorTarget);
});

afterEach(() => {
	if (editor) unmount(editor);
	if (layout) unmount(layout);
	editor = null;
	layout = null;
	layoutTarget.remove();
	editorTarget.remove();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	(window as unknown as Bridge).aniGui = undefined;
	__resetInFlightRefreshes();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** The page said which call failed and why, and no line carries a
 *  token. */
function expectLogged(call: Call) {
	expect(logged).toContain(`account: ${call} on mal failed: HTTP 401 error.stream.invalid_token`);
	const all = logged.join('\n');
	for (const secret of SECRETS) expect(all, 'a logged line carries a token').not.toContain(secret);
}

for (const on of [false, true]) {
	for (const write of CALLS) {
		const { call } = write;
		describe(`a ${call} MyAnimeList refuses the bearer for, with the switch ${on ? 'on' : 'off'}`, () => {
			it('renews the sign-in once, quietly, and the next one goes with the renewed bearer', async () => {
				await boot(on, write);
				refusing.add(FIRST);
				await make(call, 'failed');
				await until(() => holding(RENEWED[0]), 'the renewed sign-in');
				await fetches.settled('the renewal to land');
				expect(count(told(call).failed), 'the viewer is told once').toBe(1);
				expect(sentWith, 'the refused write is not sent again').toEqual([FIRST]);
				expect(renewedFrom, 'one renewal, of the keychain refresh token').toEqual([REFRESH[0]]);
				expect(signInNotices(), 'the renewal is quiet').toEqual([]);

				await make(call, 'done');
				await fetches.settled('the write to land');
				expect(sentWith).toEqual([FIRST, RENEWED[0]]);
				expect(renewedFrom, 'the write that went through renewed nothing').toEqual([REFRESH[0]]);
				expect(holding(RENEWED[0]), 'the sign-in stands').toBe(true);
				expect(signInNotices(), 'no sign-in notice').toEqual([]);
				expectLogged(call);
			});

			it('ends the sign-in when the renewed bearer is refused within five minutes, and asks to sign in again', async () => {
				vi.useFakeTimers({ toFake: ['Date'] });
				vi.setSystemTime(T);
				await boot(on, write);
				refusing.add(FIRST).add(RENEWED[0]);
				await make(call, 'failed');
				await until(() => holding(RENEWED[0]), 'the renewed sign-in');

				vi.setSystemTime(T + FIVE_MINUTES - 1);
				await make(call, 'failed');
				await until(() => mal().kind === 'expired', 'the ended sign-in');
				await until(() => notices().includes(REFUSED()), 'the sign-in notice');
				expect(sentWith, 'neither refused write is sent again').toEqual([FIRST, RENEWED[0]]);
				expect(renewedFrom, 'no second renewal').toEqual([REFRESH[0]]);
				expect(signInNotices(), 'one notice, asking to sign in again').toEqual([REFUSED()]);
				expectLogged(call);
			});

			it('renews again when the renewed bearer is refused five minutes on', async () => {
				vi.useFakeTimers({ toFake: ['Date'] });
				vi.setSystemTime(T);
				await boot(on, write);
				refusing.add(FIRST).add(RENEWED[0]);
				await make(call, 'failed');
				await until(() => holding(RENEWED[0]), 'the renewed sign-in');

				vi.setSystemTime(T + FIVE_MINUTES);
				await make(call, 'failed');
				await until(() => holding(RENEWED[1]), 'the sign-in renewed again');
				expect(renewedFrom).toEqual([REFRESH[0], REFRESH[1]]);
				expect(signInNotices(), 'no sign-in notice').toEqual([]);
				expectLogged(call);
			});
		});
	}
}
