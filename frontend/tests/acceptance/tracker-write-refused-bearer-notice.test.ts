// Acceptance: a write AniList refuses the bearer for ends the sign-in,
// and the layout's notice asks to sign in again: once, and it stays.
//
// AniList's sign-in carries no refresh token, so a refused bearer ends
// it (tracker-write-refused-bearer.test.ts pins the end and the log
// line). What the viewer sees of that end is the layout's sign-in
// notice, which is otherwise pinned only for a sign-in that ran out
// before launch and for MyAnimeList's reads and renewals. Each call
// meets the refusal on the page as the app runs it — the progress write
// through the call a watched episode makes (`syncWatchedToTrackers`),
// the list editor's save and removal through the editor's controls:
// the layout boots the sign-in from the keychain and shows the sign-in
// notice, and the backend answers the write.
//
// "Once" is asked at three points. Right after the refusal, the notice
// is on the stack. A burst of later toasts does not push it off. And a
// second write, sent before it with the same bearer, its answer held
// until the sign-in had ended, does not put up a second one. Nothing
// on this path reads the video-sources switch (in the layout only the
// live-results filter does); every case runs in both its states to
// show the notice does not depend on it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { errorAnswer } from '../answers';
import { afterRead, watchPageFetches } from './page-fetches';
import { animationsInFlight } from './stubs/element-animate';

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

import type { EntryView, PersistedAccount, Provider } from '../../src/lib/account/types';

const KITSU_ID = '42';
const BEARER = 'anilist-bearer-3f7e';

const SIGNED_IN: PersistedAccount = {
	access_token: BEARER,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: '7',
	username: 'shiro',
	avatar_url: null
};

/** The calls a refused bearer is met on: the progress write a watched
 *  episode sends, and the list editor's save and removal. */
type Call = 'progress write' | 'list save' | 'list removal';
const CALLS: Call[] = ['progress write', 'list save', 'list removal'];

const PROGRESS = '/api/account/update/anilist';

let layoutTarget: HTMLElement;
let editorTarget: HTMLElement;
let layout: ReturnType<typeof mount> | null = null;
let editor: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
/** The progress writes the backend received, by episode. */
let progressSent: number[];
/** Holds the answer to the progress write of this episode until
 *  `release` is called. */
let heldEpisode: number | null;
let release: () => void;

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
			clearToken: async () => ({ ok: true })
		}
	};
}

const refusedBearer = () =>
	errorAnswer(401, { kind: 'invalid_token', key: 'error.stream.invalid_token' });

/** The backend: every write AniList receives is refused for its bearer;
 *  the held progress write is answered so once it is released. */
function backend() {
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/account/entry/anilist`, () =>
			HttpResponse.json<EntryView>({ status: 'watching', progress: 4 })
		),
		http.post(`${API_BASE}${PROGRESS}`, async ({ request }) => {
			const { progress } = (await request.json()) as { progress: number };
			progressSent.push(progress);
			if (progress === heldEpisode) await held;
			return refusedBearer();
		}),
		http.post(`${API_BASE}/api/account/set/anilist`, refusedBearer),
		http.delete(`${API_BASE}/api/account/entry/anilist`, refusedBearer)
	);
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = performance.now() + timeoutMs;
	while (!predicate()) {
		if (performance.now() > deadline)
			throw new Error(
				`timed out waiting for ${what}\n--- page ---\n${layoutTarget.textContent}\n${editorTarget.textContent}`
			);
		await new Promise((r) => setTimeout(r, 5));
	}
}

const anilist = () => accountStore.byProvider.anilist;

/** The notices on screen, by their words. */
const notices = () =>
	Array.from(layoutTarget.querySelectorAll('.toast .message')).map(
		(el) => el.textContent?.trim() ?? ''
	);
const EXPIRED = () => m.account_expiry_toast_message({ provider: 'AniList' });
/** Every sign-in notice the layout can show for AniList. */
const SIGN_IN_COPY = () => [
	EXPIRED(),
	m.account_signin_refused_message({ provider: 'AniList' }),
	m.account_signin_unreachable_message({ provider: 'AniList' }),
	m.account_signin_unknown_message({ provider: 'AniList' })
];
const signInNotices = () => notices().filter((n) => SIGN_IN_COPY().some((c) => c === n));

/** What the viewer is told when `call` fails. */
const failed = (call: Call) =>
	call === 'progress write'
		? m.account_progress_save_failed({ provider: m.account_provider_anilist() })
		: m.detail_list_save_failed();
const count = (text: string) => notices().filter((n) => n === text).length;

const buttonNamed = (label: string) =>
	Array.from(editorTarget.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === label
	) ?? null;

async function boot(on: boolean) {
	installBridge(on);
	backend();
	const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
	layout = mount(Layout, { target: layoutTarget, props: { children } });
	await until(
		() => anilist().kind === 'connected' && signInNotices().length === 0,
		'the sign-in to load'
	);
}

/** Make `call` once — the progress write through the call a watched
 *  episode makes, the editor's through its controls — and wait until
 *  the page has told the viewer it failed. */
async function make(call: Call) {
	const already = count(failed(call));
	if (call === 'progress write') {
		await syncWatchedToTrackers(KITSU_ID, 5);
	} else {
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
		const label = call === 'list save' ? m.detail_list_save() : m.detail_list_remove();
		await until(() => {
			const b = buttonNamed(label);
			return b !== null && !b.disabled;
		}, `the ${label} control`);
		buttonNamed(label)!.click();
	}
	await until(() => count(failed(call)) > already, `"${failed(call)}" on screen`);
	await afterRead();
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	progressSent = [];
	heldEpisode = null;
	release = () => {};
	for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation(() => {});
	fetches = watchPageFetches();
	layoutTarget = document.createElement('div');
	editorTarget = document.createElement('div');
	document.body.appendChild(layoutTarget);
	document.body.appendChild(editorTarget);
});

afterEach(() => {
	release();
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
	vi.restoreAllMocks();
});

for (const on of [false, true]) {
	for (const call of CALLS) {
		describe(`a ${call} AniList refuses the bearer for, with the switch ${on ? 'on' : 'off'}`, () => {
			it('asks to sign in again once, through later toasts and a later refusal', async () => {
				await boot(on);
				// A progress write sent with the same bearer, its answer held
				// until the sign-in has ended.
				heldEpisode = 4;
				const later = syncWatchedToTrackers(KITSU_ID, 4);
				await until(() => progressSent.includes(4), 'the later write to be sent');

				await make(call);
				await until(() => anilist().kind === 'expired', 'the ended sign-in');
				await until(() => signInNotices().length > 0, 'the sign-in notice');
				expect(signInNotices(), 'one notice, asking to sign in again').toEqual([EXPIRED()]);

				for (let i = 0; i < 4; i++) toastStore.push({ kind: 'info', message: `passing ${i}` });
				// The burst is on screen and every enter and leave it started
				// has run: a notice it pushed off has left the page by now.
				await until(
					() => count('passing 3') === 1 && animationsInFlight() === 0,
					'the burst to show and stand still'
				);
				expect(signInNotices(), 'the burst leaves the notice').toEqual([EXPIRED()]);

				const told = count(failed('progress write'));
				release();
				await later;
				// The later refusal is in and read, and the viewer told of it:
				// a second notice would be on screen by now.
				await until(
					() => count(failed('progress write')) > told,
					'the later write to be told failed'
				);
				await fetches.settled('the later refusal to land');
				await afterRead();
				expect(anilist().kind, 'the sign-in stays ended').toBe('expired');
				expect(signInNotices(), 'still the one notice').toEqual([EXPIRED()]);
			});
		});
	}
}
