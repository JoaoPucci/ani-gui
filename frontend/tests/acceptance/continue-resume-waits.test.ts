// Acceptance: a Continue click on Home with a read that never answers
// lets the viewer go on.
//
// The click raises the loading overlay and disables every other card,
// then waits for the settings, which say the audio to play in, and for
// its history row, which may have been put right since the card drew
// it. Nothing limited either wait: a read that never answered left the
// overlay up, and Home out of reach, for good.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { watchPageFetches } from './page-fetches';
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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';

import type {
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryNumber,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

/** How long a click waits for either read. */
const WAIT_MS = 5000;
/** How far short of {@link WAIT_MS} a click is still seen waiting. The
 *  page's timers also move with real time while a test polls the DOM
 *  (`shouldAdvanceTime`), so "a moment before" is held this far short:
 *  a wait cut to well under five seconds still fails it. */
const SHORT_OF_WAIT_MS = 500;

class FakeEventSource {
	static urls: string[] = [];
	constructor(url: string) {
		FakeEventSource.urls.push(url);
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

const TITLE = 'Cowboy Bebop';
const OTHER = 'Trigun';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
/** Set once a click's row read is to be held: what holds it, and the
 *  signals of the reads held. */
let holdRow: Promise<void> | null;
let heldRows: AbortSignal[];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	FakeEventSource.urls.length = 0;
	g.EventSource = FakeEventSource;
	holdRow = null;
	heldRows = [];
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	vi.useRealTimers();
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

/** A read that answers once `open` is called. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => (open = resolve));
	return { open, opened };
}

function serve(settings: Promise<void> = Promise.resolve()) {
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await settings;
			return HttpResponse.json<Config>(appConfig('dub'));
		}),
		http.get(`${API_BASE}/api/history`, () =>
			HttpResponse.json<HistoryEntry[]>([
				{ ep_no: '3', id: 'provider-1', title: TITLE },
				{ ep_no: '7', id: 'provider-2', title: OTHER }
			])
		),
		http.get(`${API_BASE}/api/history/:id/number`, async ({ params, request }) => {
			if (holdRow) {
				heldRows.push(request.signal);
				await holdRow;
				return HttpResponse.json<HistoryNumber | null>({ ep_no: '9' });
			}
			return HttpResponse.json<HistoryNumber | null>({
				ep_no: params.id === 'provider-1' ? '3' : '7'
			});
		}),
		http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
			const { query } = (await request.json()) as { query: string };
			const ref = query.includes(OTHER) ? kitsuRef('2', OTHER, 26) : kitsuRef('1', TITLE, 26);
			return HttpResponse.json<KitsuAnimeRef[]>([{ ...ref, status: 'finished' }]);
		}),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 26,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({})),
		http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, () =>
			HttpResponse.json<string | null>(null)
		),
		http.get(`${API_BASE}/api/title-match`, () => HttpResponse.json<string | null>(null)),
		http.put(`${API_BASE}/api/title-match`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([]))
	);
}

const resumeButton = (title: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
		b.textContent?.includes(title)
	) ?? null;
/** The click's loading overlay. */
const busy = () => target.querySelector('[role="status"].backdrop') !== null;
/** The resume failure overlay. */
const failure = () => target.querySelector('[role="alertdialog"]');
const button = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
/** The plays asked for that are not a warm. */
const plays = () => FakeEventSource.urls.filter((u) => !u.includes('prefetch=1'));

/** From here, only {@link pass} and real time move the page's timers. */
const holdTimers = () =>
	vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

// The click names the settings, not a check, in either state of the
// video sources' switch.
for (const sourcesOn of [false, true]) {
	describe(`home — a Continue click whose settings never answer, with the switch ${sourcesOn ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'] | null = null;
		beforeEach(() => {
			if (!sourcesOn) return;
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		});
		afterEach(() => {
			if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
			bridge = null;
		});

		it('gives up after five seconds, says so, and a later click plays once they have', async () => {
			const settings = gate();
			serve(settings.opened);
			app = mount(HomePage, { target });
			await until(() => resumeButton(TITLE) !== null, 'the Continue card');
			await until(() => resumeButton(OTHER) !== null, 'the other Continue card');
			// What the cards ask for as they draw is not the click's.
			await fetches.settled('the cards to have read what they read', {
				except: (f) => f.path === '/api/settings'
			});

			holdTimers();
			const before = fetches.sent.length;
			resumeButton(TITLE)!.click();
			await until(busy, 'the loading overlay');
			expect(resumeButton(OTHER)!.disabled).toBe(true);

			// Short of five seconds the click is still waiting, and has told nothing.
			await vi.advanceTimersByTimeAsync(WAIT_MS - SHORT_OF_WAIT_MS);
			expect(busy()).toBe(true);
			expect(failure()).toBeNull();
			expect(resumeButton(OTHER)!.disabled).toBe(true);

			await vi.advanceTimersByTimeAsync(SHORT_OF_WAIT_MS);
			await until(() => !busy(), 'the loading overlay to close');
			expect(failure()?.textContent).toContain(m.home_error_resume_headline({ title: TITLE }));
			expect(failure()?.textContent).toContain(m.settings_load_failed());
			expect(failure()?.textContent).not.toContain(m.detail_ep_recheck_failed());
			expect(resumeButton(OTHER)!.disabled).toBe(false);
			// Nothing asked for, warmed or played on the way.
			expect(fetches.sent.slice(before)).toEqual([]);
			expect(FakeEventSource.urls).toEqual([]);

			// The settings answer late: the click that gave up stays so.
			settings.open();
			await vi.advanceTimersByTimeAsync(WAIT_MS);
			expect(busy()).toBe(false);
			expect(plays()).toEqual([]);

			button(m.errors_dismiss_default_label())!.click();
			await until(() => failure() === null, 'the message dismissed');
			resumeButton(TITLE)!.click();
			await until(() => plays().length > 0, 'the play');
			expect(plays()[0]).toContain('mode=dub');
		});
	});
}

// The row a click reads is the same history row in either state of
// the video sources' switch, but the wait sits beside code that
// branches on it (when a card draws, how a failure is worded), so it
// is held in both. The show's check is answered in the released shape
// in both states: the click reads the settings and the row, not the
// check.
for (const sourcesOn of [false, true]) {
	describe(`home — a Continue click whose history row never answers, with the switch ${sourcesOn ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'] | null = null;
		beforeEach(() => {
			if (!sourcesOn) return;
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		});
		afterEach(() => {
			if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
			bridge = null;
		});

		/** Home, its card on episode 4, clicked with the row's read held. */
		async function clickHeld(hold: Promise<void>) {
			serve();
			app = mount(HomePage, { target });
			await until(
				() => resumeButton(TITLE)?.textContent?.includes('Episode 4') === true,
				'the Continue card on its episode'
			);
			await fetches.settled('the cards to have read what they read');
			holdRow = hold;
			resumeButton(TITLE)!.click();
			await until(() => heldRows.length > 0, 'the click to read its row');
		}

		it('plays the episode the card shows after five seconds, and a late answer changes nothing', async () => {
			const row = gate();
			holdTimers();
			await clickHeld(row.opened);
			expect(plays()).toEqual([]);

			// Short of five seconds the click is still waiting on the row.
			await vi.advanceTimersByTimeAsync(WAIT_MS - SHORT_OF_WAIT_MS);
			expect(busy()).toBe(true);
			expect(plays()).toEqual([]);
			expect(failure()).toBeNull();

			await vi.advanceTimersByTimeAsync(SHORT_OF_WAIT_MS);
			await until(() => plays().length > 0, 'the play');
			expect(plays()).toHaveLength(1);
			expect(new URL(plays()[0]).searchParams.get('episode')).toBe('4');
			expect(failure()).toBeNull();

			// The row answers late, with another number.
			row.open();
			await vi.advanceTimersByTimeAsync(WAIT_MS);
			await fetches.settled('the late answer to land');
			expect(plays()).toHaveLength(1);
			expect(failure()).toBeNull();
		});

		it('drops the read when Home is left', async () => {
			await clickHeld(new Promise<void>(() => {}));
			expect(heldRows[0].aborted).toBe(false);
			unmount(app!);
			app = null;
			await until(() => heldRows[0].aborted, 'the read dropped');
			expect(plays()).toEqual([]);
		});
	});
}
