// Acceptance: a progress save whose connection dropped is tried again,
// and the viewer is told which save it is, at once.
//
// Turning a VPN off and on while a watched episode's progress was on its
// way cut the save off before AniList answered it, and it was lost after
// one "Couldn't save your progress" toast. Now the notice goes up when
// the save fails, naming the tracker, the episode and the show — the
// viewer may be on another episode or page by the time anything changes
// — and the save is tried again, quietly, its gaps adding up to a
// minute: gone when a try lands, saying in place that the episode could
// not be saved when none did, and taken down by a newer save of the
// same show.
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
import { accountStore } from '../../src/lib/account/store.svelte';
import { syncWatchedToTrackers } from '../../src/lib/account/push-watched';
import { DROP_RETRY_GAPS_S } from '../../src/lib/account/connection-drop';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type { ListEntry } from '../../src/lib/account/types';

const KITSU_ID = '42';
const FRIEREN = { title: 'Frieren', single: false };
/** The whole minute of tries, and a second past it. */
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;

/** How each save the backend was sent was answered. */
type Answer = 'drop' | 'unreachable' | 'saved';

let stack: HTMLElement;
let toasts: ReturnType<typeof mount> | null = null;
let sent: Record<string, unknown>[];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	sent = [];
	accountStore.setConnected('anilist', {
		access_token: 'test-bearer',
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'user-1',
		username: 'tester',
		avatar_url: null
	});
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
	accountStore.setDisconnected('anilist');
	vi.useRealTimers();
});

/** The backend's progress route, answering each save in turn as
 *  `answers` says — the last answer for every save after. A drop is the
 *  connection cut before any answer; unreachable, the backend's answer
 *  that it could not reach AniList. */
function answerSaves(...answers: Answer[]) {
	server.use(
		http.post(`${API_BASE}/api/account/update/anilist`, async ({ request }) => {
			sent.push((await request.json()) as Record<string, unknown>);
			const answer = answers[Math.min(sent.length, answers.length) - 1];
			if (answer === 'drop') return HttpResponse.error();
			if (answer === 'unreachable') {
				return errorAnswer(503, { kind: 'network', key: 'error.network.unreachable' });
			}
			return HttpResponse.json<ListEntry | null>(null);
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
const retrying = (episode: number) =>
	m.account_unreached_retrying({
		provider: m.account_provider_anilist(),
		episode,
		title: 'Frieren'
	});
const notSaved = (episode: number) =>
	m.account_unreached_failed({ provider: m.account_provider_anilist(), episode, title: 'Frieren' });

describe('a progress save whose connection dropped', () => {
	it('says at once which save is tried again, and goes once a try gets through', async () => {
		answerSaves('drop', 'drop', 'saved');
		const write = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		expect(sent).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		await until(() => sent.length === 2, 'the second try');
		// Tried again quietly: still the one notice.
		expect(toastStore.items).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		await write;
		expect(sent).toHaveLength(3);
		expect(sent.every((body) => body.progress === 5 && body.kitsu_id === KITSU_ID)).toBe(true);
		await until(() => toastStore.items.length === 0, 'the notice gone');
		expect(shown()).not.toContain(retrying(5));
	});

	it('is tried again when the backend could not reach the tracker', async () => {
		answerSaves('unreachable', 'saved');
		const write = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		await write;
		expect(sent).toHaveLength(2);
		await until(() => toastStore.items.length === 0, 'the notice gone');
	});

	it('says in the same notice that the episode was not saved after a minute of drops, and keeps saying it', async () => {
		answerSaves('drop');
		const write = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		const id = toastStore.items[0].id;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await write;
		expect(sent).toHaveLength(DROP_RETRY_GAPS_S.length + 1);
		await until(() => shown().includes(notSaved(5)), 'the final words');
		expect(shown()).not.toContain(retrying(5));
		// The notice that said it was trying, changed where it stood — and
		// nothing beside it saying the same thing again.
		expect(toastStore.items.map((t) => [t.id, t.kind])).toEqual([[id, 'error']]);
		expect(shown()).not.toContain(
			m.account_progress_save_failed({ provider: m.account_provider_anilist() })
		);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(shown()).toContain(notSaved(5));
	});

	it('gives way to a newer save of the same show while it is tried again', async () => {
		// Episode 5's save keeps dropping; auto-play moves on to episode 6,
		// whose save gets through. Episode 5's is never sent again, and its
		// notice goes.
		answerSaves('drop', 'saved');
		const five = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await syncWatchedToTrackers(KITSU_ID, 6, 28, false, FRIEREN);
		await until(() => !shown().includes(retrying(5)), 'the older notice gone');
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await five;
		expect(sent.map((body) => body.progress)).toEqual([5, 6]);
		expect(toastStore.items).toEqual([]);
	});

	it('takes the final words down once a later episode of the show is saved', async () => {
		// Every try of episode 5's save dropped; the connection comes back
		// and episode 6's save gets through. AniList has the later progress
		// now: nothing the old notice says is missing any more.
		const tries = DROP_RETRY_GAPS_S.length + 1;
		answerSaves(...Array<Answer>(tries).fill('drop'), 'saved');
		const five = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await five;
		await until(() => shown().includes(notSaved(5)), 'the final words');
		await syncWatchedToTrackers(KITSU_ID, 6, 28, false, FRIEREN);
		expect(sent.map((body) => body.progress)).toEqual([...Array<number>(tries).fill(5), 6]);
		await until(() => toastStore.items.length === 0, 'the final words gone');
		// The toast slides out before it leaves the page.
		await until(() => !shown().includes(notSaved(5)), 'the final words off the page');
	});

	it('keeps the final words up when an earlier episode of the show is saved', async () => {
		// The viewer goes back to episode 4 and its save gets through: the
		// backend never lowers AniList's count on a progress save, so
		// episode 5 is still not saved, and the notice still says so.
		const tries = DROP_RETRY_GAPS_S.length + 1;
		answerSaves(...Array<Answer>(tries).fill('drop'), 'saved');
		const five = syncWatchedToTrackers(KITSU_ID, 5, 28, false, FRIEREN);
		await until(() => shown().includes(retrying(5)), 'the retrying notice');
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await five;
		await until(() => shown().includes(notSaved(5)), 'the final words');
		await syncWatchedToTrackers(KITSU_ID, 4, 28, false, FRIEREN);
		expect(sent.at(-1)?.progress).toBe(4);
		await vi.advanceTimersByTimeAsync(1000);
		expect(shown()).toContain(notSaved(5));
		expect(toastStore.items.map((t) => t.kind)).toEqual(['error']);
	});

	it('shows a long title cut short, and gives a screen reader the whole of it', async () => {
		const long = 'Mushoku Tensei: Jobless Reincarnation Season 2 Part 2';
		const cut = 'Mushoku Tensei: Jobless Reincarnation…';
		const show = { title: long, single: false };
		const words = (title: string) => ({
			provider: m.account_provider_anilist(),
			episode: 5,
			title
		});
		const onScreen = () => stack.querySelector('.message')?.textContent ?? '';
		const heard = () => stack.querySelector('.sr-only')?.textContent ?? '';
		answerSaves('drop');
		const write = syncWatchedToTrackers(KITSU_ID, 5, 28, false, show);
		await until(() => onScreen() !== '', 'the retrying notice');
		// One "…": the cut title's, where the sentence ends on it.
		expect(onScreen()).toBe(
			"Couldn't reach AniList. Trying again to save episode 5 of Mushoku Tensei: Jobless Reincarnation…"
		);
		expect(onScreen()).not.toContain('……');
		expect(heard()).toBe(m.account_unreached_retrying(words(long)));
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await write;
		await until(() => onScreen() === m.account_unreached_failed(words(cut)), 'the final words');
		expect(heard()).toBe(m.account_unreached_failed(words(long)));
	});
});
