// Acceptance: a watch the history did not take is tried again, and the
// viewer is told which watch it is, at once.
//
// The player's open sends the one write of a watch (mark-watched), and
// finishing a file that holds several episodes another. One that failed
// was dropped in silence: the history stayed at the episode before, and
// Continue and Next went on from there. Now the notice goes up when the
// watch fails, naming the show and the episode, and the watch is tried
// again, quietly, its gaps adding up to a minute: gone when a try lands,
// saying in place that the episode could not be saved when none did,
// and at once when the backend has no record of the play to save from.
//
// What reaches the page is asserted here: the requests that left the
// app and the text in the toast stack. The wait is the app's own timer,
// run by the case.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { errorAnswer } from '../answers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));

import ToastHost from '../../src/lib/components/ToastHost.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import type { HandedOff, PlayArgs, PlayFinished } from '../../src/lib/api';
import { recordFinished, recordWatch } from '../../src/lib/history/watch-save';
import { handOff } from '../../src/lib/history/handoff-watch';
import { playExternal } from '../../src/lib/api';
import { DROP_RETRY_GAPS_S } from '../../src/lib/account/connection-drop';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

const KITSU_ID = '42';
const FRIEREN = { title: 'Frieren', single: false };
/** The whole minute of tries, and a second past it. */
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;

const play = (episode: number): PlayArgs => ({
	title: 'Frieren',
	episode: String(episode),
	mode: 'sub',
	kitsu_id: KITSU_ID
});
const named = (episode: number) => ({ key: KITSU_ID, show: FRIEREN, episode });

/** How each watch the backend was sent was answered: the connection cut
 *  before any answer, the history refusing the write, no record of the
 *  play, or saved. */
type Answer = 'cut' | 'refused' | 'unknown' | 'saved';

let stack: HTMLElement;
let toasts: ReturnType<typeof mount> | null = null;
/** The episode each watch sent named, by route. */
let sent: { route: string; episode: string }[];
/** The first try's moment each watch sent named, by request. */
let askedAt: (number | undefined)[];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	sent = [];
	askedAt = [];
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	// The app's timers are the case's to run, on the clock its waits are
	// read from; the clock still moves with real time, so requests answer
	// as they would.
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ['setTimeout', 'clearTimeout', 'performance']
	});
	stack = document.createElement('div');
	document.body.appendChild(stack);
	toasts = mount(ToastHost, { target: stack });
});

afterEach(() => {
	if (toasts) unmount(toasts);
	toasts = null;
	stack.remove();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** The answer for one watch. */
function answer(how: Answer, saved: () => Response): Response {
	if (how === 'cut') return HttpResponse.error();
	if (how === 'refused') return errorAnswer(500, { kind: 'io', key: 'error.io.generic' });
	if (how === 'unknown') {
		return errorAnswer(404, { kind: 'play_not_on_record', key: 'error.play.not_on_record' });
	}
	return saved();
}

/** The backend's watch routes, answering each watch in turn as
 *  `answers` says — the last answer for every watch after. */
function answerWatches(...answers: Answer[]) {
	const next = () => answers[Math.min(sent.length, answers.length) - 1];
	server.use(
		http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
			const body = (await request.json()) as PlayArgs & { asked_at?: number };
			sent.push({ route: 'mark-watched', episode: body.episode });
			askedAt.push(body.asked_at);
			return answer(next(), () => new HttpResponse(null, { status: 204 }));
		}),
		http.post(`${API_BASE}/api/play/finished`, async ({ request }) => {
			const body = (await request.json()) as PlayArgs & { covers?: number; asked_at?: number };
			sent.push({ route: 'finished', episode: body.episode });
			askedAt.push(body.asked_at);
			return answer(next(), () => HttpResponse.json<PlayFinished>({ marked: body.covers ?? null }));
		})
	);
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await vi.advanceTimersByTimeAsync(10);
	}
	throw new Error(`timed out waiting for ${what}\n--- toasts ---\n${stack.textContent}`);
}

const shown = () => stack.textContent ?? '';
const retrying = (episode: number) => m.play_watch_retrying({ episode, title: 'Frieren' });
const notSaved = (episode: number) => m.play_watch_failed({ episode, title: 'Frieren' });

describe('a watch the history did not take', () => {
	it('says at once which watch is tried again, and goes once a try gets through', async () => {
		answerWatches('refused', 'cut', 'saved');
		const watch = recordWatch(play(5), named(5));
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		expect(sent).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		await until(() => sent.length === 2, 'the second try');
		// Tried again quietly: still the one notice.
		expect(toastStore.items).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		await watch;
		expect(sent).toEqual([1, 2, 3].map(() => ({ route: 'mark-watched', episode: '5' })));
		await until(() => toastStore.items.length === 0, 'the notice gone');
	});

	it('says in place that the episode was not saved after a minute of failures, and that stays', async () => {
		answerWatches('refused');
		const watch = recordWatch(play(5), named(5)).catch(() => 'not saved');
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await watch).toBe('not saved');
		expect(sent).toHaveLength(DROP_RETRY_GAPS_S.length + 1);
		await until(() => shown().includes(notSaved(5)), 'the not-saved notice');
		expect(shown()).not.toContain(retrying(5));
		expect(toastStore.items).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(shown()).toContain(notSaved(5));
	});

	it('says at once that the episode was not saved when the backend has no record of the play', async () => {
		answerWatches('unknown');
		await recordWatch(play(5), named(5)).catch(() => {});
		await until(() => shown().includes(notSaved(5)), 'the not-saved notice');
		expect(sent).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(sent).toHaveLength(1);
	});

	it('hands over to a newer watch of the show, and the older one is never sent again', async () => {
		answerWatches('refused', 'saved');
		const older = recordWatch(play(5), named(5)).catch(() => 'replaced');
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await recordWatch(play(6), named(6));
		expect(await older).toBe('replaced');
		await until(() => toastStore.items.length === 0, 'the notice gone');
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(sent.map((s) => s.episode)).toEqual(['5', '6']);
	});

	it('takes down the not-saved notice once a later watch of the show is saved', async () => {
		answerWatches('unknown', 'saved');
		await recordWatch(play(5), named(5)).catch(() => {});
		await until(() => shown().includes(notSaved(5)), 'the not-saved notice');
		await recordWatch(play(6), named(6));
		await until(() => toastStore.items.length === 0, 'the notice gone');
	});

	it('tries the end of a file that holds several episodes again, and names its last episode', async () => {
		answerWatches('refused', 'saved');
		const finished = recordFinished({ ...play(1), covers: 2 }, named(2));
		await until(() => shown().includes(retrying(2)), 'the retrying notice');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(await finished).toEqual({ marked: 2 });
		expect(sent).toEqual([
			{ route: 'finished', episode: '1' },
			{ route: 'finished', episode: '1' }
		]);
		await until(() => toastStore.items.length === 0, 'the notice gone');
	});

	it('names its first try on every try after it, so a watch recorded between them stands', async () => {
		answerWatches('refused', 'refused', 'saved');
		const before = Date.now();
		const watch = recordWatch(play(5), named(5));
		await until(() => sent.length === 1, 'the first try');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		await until(() => sent.length === 2, 'the second try');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		await watch;
		expect(askedAt[0]).toBeUndefined();
		expect(askedAt[1]).toBeGreaterThanOrEqual(before);
		expect(askedAt[1]).toBeLessThanOrEqual(before + 1000);
		expect(askedAt[2]).toBe(askedAt[1]);
	});
});

describe("a handoff's watch the history refused once the program started", () => {
	/** The handoff answering the watch's token, and its retry route
	 *  answering each try in turn as `answers` says. */
	function handsBack(...answers: Answer[]) {
		const tries: string[] = [];
		server.use(
			http.post(`${API_BASE}/api/play/external`, () =>
				HttpResponse.json<HandedOff>({ unsaved_watch: 'p-1' }, { status: 202 })
			),
			http.post(`${API_BASE}/api/play/unsaved-watch/:token`, ({ params }) => {
				tries.push(String(params.token));
				const how = answers[Math.min(tries.length, answers.length) - 1];
				return answer(how, () => new HttpResponse(null, { status: 204 }));
			})
		);
		return tries;
	}

	it('is tried again by its token, with the notice naming the show and the episode', async () => {
		const tries = handsBack('refused', 'saved');
		await handOff(() => playExternal(play(5)), named(5));
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		await until(() => tries.length === 2, 'the second try');
		expect(tries).toEqual(['p-1', 'p-1']);
		await until(() => toastStore.items.length === 0, 'the notice gone');
	});

	it('says at once that the episode was not saved once the backend no longer keeps it', async () => {
		const tries = handsBack('unknown');
		await handOff(() => playExternal(play(5)), named(5));
		await until(() => shown().includes(notSaved(5)), 'the not-saved notice');
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(tries).toEqual(['p-1']);
	});

	it('sends nothing back when the handoff recorded its watch', async () => {
		const tries = handsBack('saved');
		server.use(
			http.post(`${API_BASE}/api/play/external`, () => new HttpResponse('{}', { status: 202 }))
		);
		await handOff(() => playExternal(play(5)), named(5));
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(tries).toEqual([]);
		expect(toastStore.items).toHaveLength(0);
	});
});
