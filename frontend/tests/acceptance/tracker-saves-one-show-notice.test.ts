// Acceptance: two saves of one show held back by AniList at once, and
// the busy notice the viewer sees while they wait.
//
// The viewer saves a status and an episode in the list editor, and
// AniList answers that save with HTTP 429. Meanwhile the episode watched
// next sends its progress, which takes the episode over and leaves the
// status to the older save. Both saves are then under way for the same
// show, and the toast stack holds one notice for it: while any save of
// the show is waiting, it is the newest waiting save's countdown,
// whichever order the saves started and were held back in.
//
// Two orders are walked here, on the page: the layout boots the
// sign-in from the keychain and renders the toast stack, the
// editor is clicked, and the watched episode's progress goes through
// the call the play surfaces make. In the first, the editor's save is
// held for a minute, and the progress save lands at once: the older
// countdown stays up, with the time it has left, until the older save
// lands. A progress save that took the older countdown down left the
// viewer with a save waiting out its hold and nothing on screen to say
// so. In the second, the progress save is held for a minute, and the
// editor's save, still out when it started, is held for half a minute
// after it: the newer countdown stays up until the newer save lands. An
// older countdown put up in its place stood for the first half minute,
// and once the older save had gone, the newer save's last half minute
// had nothing on screen at all.
//
// The unit tests pin the stack's rule (busy-save-superseded.test.ts).
// What they cannot see is the page: that both saves reach the toast
// stack the layout renders, and that both reach the backend. The waits
// are the app's own timers, run second by second by the case on the
// clock the waits are read from. Nothing on this path reads the
// video-sources switch; every case runs in both its states to show the
// notice does not depend on it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, tick, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { errorAnswer } from '../answers';
import { animationsInFlight } from './stubs/element-animate';
import { watchPageFetches } from './page-fetches';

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

import type { EntryView, ListEntry, PersistedAccount, Provider } from '../../src/lib/account/types';

const SIGNED_IN: PersistedAccount = {
	access_token: 'anilist-bearer-5c21',
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: '7',
	username: 'shiro',
	avatar_url: null
};

/** The row AniList holds for the show before either save. */
const ON_LIST: EntryView = { status: 'watching', progress: 4 };

/** How the backend answers one save: held back by AniList for that
 *  many seconds, taken, or kept out until the case answers it. */
type Answer = { busy: number } | 'taken' | { out: Promise<Answer> };

let layoutTarget: HTMLElement;
let editorTarget: HTMLElement;
let layout: ReturnType<typeof mount> | null = null;
let editor: ReturnType<typeof mount> | null = null;
/** The bodies the backend received for the editor's saves. */
let editorSaves: Record<string, unknown>[];
/** The bodies the backend received for the progress saves. */
let progressSaves: Record<string, unknown>[];
/** A save kept out is answered once the case calls this. */
let answerOut: (answer: Answer) => void;
let fetches: ReturnType<typeof watchPageFetches>;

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

const taken = (): ListEntry => ({
	provider: 'anilist',
	media_id: 7,
	mal_id: 21,
	status: 'paused',
	progress_episodes: 6,
	score_0_to_100: null,
	updated_at_epoch_s: 0,
	title: 'x'
});

async function answer(a: Answer): Promise<Response> {
	if (a === 'taken') return HttpResponse.json<ListEntry | null>(taken());
	if ('out' in a) return answer(await a.out);
	return errorAnswer(429, {
		kind: 'rate_limited',
		key: 'error.network.rate_limited',
		retry_after_secs: a.busy,
		refused_by: 'anilist'
	});
}

/** The backend: each save of a route answered in turn as its list says,
 *  the last answer for every save after. */
function backend(editorAnswers: Answer[], progressAnswers: Answer[]) {
	const nth = (list: Answer[], n: number) => list[Math.min(n, list.length) - 1];
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/account/entry/anilist`, () => HttpResponse.json<EntryView>(ON_LIST)),
		http.post(`${API_BASE}/api/account/set/anilist`, async ({ request }) => {
			editorSaves.push((await request.json()) as Record<string, unknown>);
			return answer(nth(editorAnswers, editorSaves.length));
		}),
		http.post(`${API_BASE}/api/account/update/anilist`, async ({ request }) => {
			progressSaves.push((await request.json()) as Record<string, unknown>);
			return answer(nth(progressAnswers, progressSaves.length));
		})
	);
}

/** A save kept out until `answerOut` is called. */
function keptOut(): Answer {
	return {
		out: new Promise<Answer>((resolve) => {
			answerOut = resolve;
		})
	};
}

/** Wait for `predicate`, running whatever timers are due and letting the
 *  network answer between looks. The fake clock moves `nudgeMs` a look,
 *  and by default not at all: `step` is what moves it. */
async function until(predicate: () => boolean, what: string, nudgeMs = 0) {
	const deadline = Date.now() + 8000;
	while (!predicate()) {
		if (Date.now() > deadline)
			throw new Error(
				`timed out waiting for ${what}\n--- page ---\n${layoutTarget.textContent}\n${editorTarget.textContent}`
			);
		await vi.advanceTimersByTimeAsync(nudgeMs);
		await new Promise((r) => setImmediate(r));
	}
}

/** The answers to the editor's saves the page has read. */
const editorAnswersRead = () =>
	fetches.read.filter((f) => f.path === '/api/account/set/anilist').length;

/** Let what an answer the page has read sets off run: its notice and
 *  the arming of its wait happen in the turns that follow the read,
 *  with no timer between. */
async function afterAnswer() {
	for (let turn = 0; turn < 3; turn++) {
		await vi.advanceTimersByTimeAsync(0);
		await new Promise((r) => setImmediate(r));
	}
	await tick();
}

/** Move the clock the waits are read from by `ms`, running what falls
 *  due, and let the page render what it set off. */
async function step(ms: number) {
	await vi.advanceTimersByTimeAsync(ms);
	await tick();
}

/** The notices on screen, by their words: every card the stack shows,
 *  once every card that is leaving has left. A card's motion ends on a
 *  timer the fake clock holds a millisecond out, so the clock is moved a
 *  millisecond a look until it has: a few in a case, well inside the
 *  second a countdown reads in. */
async function notices(): Promise<string[]> {
	await until(() => animationsInFlight() === 0, 'the toast stack to stand still', 1);
	return Array.from(layoutTarget.querySelectorAll('.toast .message')).map(
		(el) => el.textContent?.trim() ?? ''
	);
}

const counting = (seconds: number) =>
	m.account_busy_saving({ provider: m.account_provider_anilist(), seconds });
/** Every word a busy notice for AniList can say: a count, or that the
 *  save is going. */
const BUSY = () =>
	new Set<string>([
		...Array.from({ length: 120 }, (_, i) => counting(i + 1)),
		m.account_busy_saving_now({ provider: m.account_provider_anilist() })
	]);
/** The busy notices on screen. */
async function busyNotices(): Promise<string[]> {
	const busy = BUSY();
	return (await notices()).filter((n) => busy.has(n));
}

const buttonLabelled = (label: string) =>
	Array.from(editorTarget.querySelectorAll('button')).find(
		(b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label
	) ?? null;

async function boot(on: boolean) {
	installBridge(on);
	const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
	layout = mount(Layout, { target: layoutTarget, props: { children } });
	await until(() => accountStore.byProvider.anilist.kind === 'connected', 'the sign-in to load');
}

/** The viewer opens the list editor, moves the status to Paused and
 *  the episode on by one, and saves. */
async function saveInEditor(kitsuId: string) {
	editor = mount(ListEntryEditor, {
		target: editorTarget,
		props: { kitsuId, total: 12, current: ON_LIST }
	});
	(editorTarget.querySelector('button') as HTMLButtonElement).click();
	await until(() => editorTarget.querySelector('select') !== null, 'the status control');
	const select = editorTarget.querySelector('select') as HTMLSelectElement;
	select.value = 'paused';
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await until(
		() => buttonLabelled(m.detail_list_episode_increment()) !== null,
		'the episode control'
	);
	buttonLabelled(m.detail_list_episode_increment())!.click();
	await until(() => {
		const b = buttonLabelled(m.detail_list_save());
		return b !== null && !b.disabled;
	}, 'the Save control');
	buttonLabelled(m.detail_list_save())!.click();
}

/** The progress the episode watched next sends, as a play surface
 *  sends it; `done` reads true once it has settled. */
function watchNext(kitsuId: string) {
	const state = { done: false };
	void syncWatchedToTrackers(kitsuId, 6).then(() => {
		state.done = true;
	});
	return state;
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	editorSaves = [];
	progressSaves = [];
	answerOut = () => {};
	fetches = watchPageFetches();
	for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation(() => {});
	// The app's timers are the case's to run, on the clock its waits are
	// read from, and that clock moves only when the case moves it.
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	layoutTarget = document.createElement('div');
	editorTarget = document.createElement('div');
	document.body.appendChild(layoutTarget);
	document.body.appendChild(editorTarget);
});

afterEach(() => {
	answerOut('taken');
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

/** A show of its own per case: nothing one case leaves of a show's
 *  saves can reach the next. */
let show = 900;

for (const on of [false, true]) {
	describe(`two saves of one show held back by AniList, with the switch ${on ? 'on' : 'off'}`, () => {
		it("keeps the editor's countdown up while the progress save lands at once", async () => {
			const kitsuId = String((show += 1));
			backend([{ busy: 60 }, 'taken'], ['taken']);
			await boot(on);

			await saveInEditor(kitsuId);
			await until(() => editorSaves.length === 1, "the editor's save to be sent");
			await until(
				() => layoutTarget.textContent?.includes(counting(60)) ?? false,
				"the editor's countdown"
			);
			expect(await busyNotices(), "the editor's save is held for a minute").toEqual([counting(60)]);
			await step(5000);
			expect(await busyNotices(), "five seconds into the editor's wait").toEqual([counting(55)]);

			// The episode watched next saves, and AniList takes it at once.
			const next = watchNext(kitsuId);
			await until(() => next.done, 'the progress save to land');
			expect(progressSaves).toEqual([{ kitsu_id: kitsuId, progress: 6 }]);
			expect(
				await busyNotices(),
				"the editor's countdown stays up with the time it has left"
			).toEqual([counting(55)]);

			for (let second = 6; second < 60; second++) {
				await step(1000);
				expect(await busyNotices(), `${second} s into the editor's wait`).toEqual([
					counting(60 - second)
				]);
			}
			expect(editorSaves, 'the editor waits out its hold').toHaveLength(1);

			// The wait ends, and the editor's save goes again with the status
			// alone: the episode is the progress save's.
			await step(1000);
			await until(
				() => layoutTarget.textContent?.includes(m.detail_list_saved()) ?? false,
				"the editor's save to land"
			);
			expect(editorSaves).toHaveLength(2);
			expect(editorSaves[0]).toMatchObject({ kitsu_id: kitsuId, status: 'paused', progress: 5 });
			expect(editorSaves[1]).toEqual({ kitsu_id: kitsuId, status: 'paused' });
			expect(await busyNotices(), 'both saves landed').toEqual([]);
			expect(await notices()).not.toContain(m.detail_list_save_failed());
			expect(await notices()).not.toContain(m.detail_list_rate_limited());
		});

		it("keeps the progress save's countdown up when the editor's is held back after it", async () => {
			const kitsuId = String((show += 1));
			backend([keptOut(), 'taken'], [{ busy: 60 }, 'taken']);
			await boot(on);

			// The editor's save is out, unanswered, when the episode watched
			// next sends its progress, which AniList holds for a minute.
			await saveInEditor(kitsuId);
			await until(() => editorSaves.length === 1, "the editor's save to be sent");
			const next = watchNext(kitsuId);
			await until(() => progressSaves.length === 1, 'the progress save to be sent');
			await until(
				() => layoutTarget.textContent?.includes(counting(60)) ?? false,
				"the progress save's countdown"
			);
			expect(await busyNotices(), 'the progress save is held for a minute').toEqual([counting(60)]);

			// AniList answers the editor's save, still out, with half a minute.
			answerOut({ busy: 30 });
			await until(() => editorAnswersRead() === 1, "AniList's answer to the editor's save");
			await afterAnswer();
			expect(await busyNotices(), "still the progress save's countdown").toEqual([counting(60)]);

			for (let second = 1; second < 60; second++) {
				await step(1000);
				if (second === 30) {
					// The editor's save goes again, with the status alone, and lands.
					await until(
						() => layoutTarget.textContent?.includes(m.detail_list_saved()) ?? false,
						"the editor's save to land"
					);
					expect(editorSaves[1]).toEqual({ kitsu_id: kitsuId, status: 'paused' });
				}
				expect(await busyNotices(), `${second} s into the progress save's wait`).toEqual([
					counting(60 - second)
				]);
			}
			expect(progressSaves, 'the progress save waits out its hold').toHaveLength(1);

			await step(1000);
			await until(() => next.done, 'the progress save to land');
			expect(progressSaves).toEqual([
				{ kitsu_id: kitsuId, progress: 6 },
				{ kitsu_id: kitsuId, progress: 6 }
			]);
			expect(editorSaves).toHaveLength(2);
			expect(editorSaves[0]).toMatchObject({ kitsu_id: kitsuId, status: 'paused', progress: 5 });
			expect(await busyNotices(), 'both saves landed: nothing is left').toEqual([]);
			expect(await notices()).not.toContain(m.detail_list_save_failed());
			expect(await notices()).not.toContain(m.detail_list_rate_limited());
		});
	});
}
