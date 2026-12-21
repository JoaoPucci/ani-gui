// Acceptance: a download asked for before the settings arrive.
//
// A download goes out in the show's audio and in the download quality.
// The quality is Settings' alone, and so is the audio of a show with
// none of its own. The dialog took both as the page read them when it
// opened, so one opened before the settings arrived downloaded Sub at
// the best quality, whatever they went on to say.
//
// Each case holds the settings answer on a real page. The dialog opens
// at once, and follows the settings that land while it is open. Start
// download waits for them, for at most five seconds, looking busy, and
// otherwise gives up: nothing is downloaded, and the dialog says so and
// stays. What the viewer chose in it is never taken back.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { downloadStore } from '../../src/lib/download/store.svelte';

import type {
	AiringStatus,
	AvailabilityArgs,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';
/** How long a press waits for the settings. */
const WAIT_MS = 5000;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
/** Answers the settings read. */
let answer: () => void;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	setParams({ id: KITSU_ID });
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	vi.useRealTimers();
	for (const item of [...downloadStore.items]) {
		downloadStore.cancel(item.id);
		downloadStore.dismiss(item.id);
	}
	if (app) unmount(app);
	app = null;
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
}

interface Show {
	/** How many episodes the source lists, per audio. */
	listed?: { sub: number; dub: number };
	/** What the settings read answers once let go. */
	settings?: Partial<Config> | 'fails';
	/** Holds the Dub listing's answer. */
	dubListing?: Promise<void>;
}

function serve({ listed = { sub: 12, dub: 12 }, settings, dubListing }: Show) {
	const opened = new Promise<void>((resolve) => (answer = resolve));
	const named = settings ?? { mode: 'dub', download_quality: '720' };
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await opened;
			return named === 'fails'
				? errorAnswer(500, { kind: 'io', key: 'error.io' })
				: HttpResponse.json<Config>({ ...appConfig(), ...named });
		}),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { mode } = (await request.json()) as AvailabilityArgs;
			if (mode === 'dub') await dubListing;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: mode === 'dub' ? listed.dub : listed.sub,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		// The show page's warm, once the settings are in.
		http.post(`${API_BASE}/api/play`, () => new HttpResponse(null, { status: 503 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
}

const words = (el: Element | null | undefined) =>
	(el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const dialog = () =>
	document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="dl-confirm-title"]');
const dialogButton = (label: string) =>
	Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
		words(b).includes(label)
	);
const start = () =>
	dialogButton(m.download_button_confirm()) ?? dialogButton(m.download_button_confirming());
const waiting = () => start()?.getAttribute('aria-busy') === 'true';
const pressed = (label: string) => dialogButton(label)?.getAttribute('aria-pressed') === 'true';
const quality = (q: string) =>
	words(dialog()).includes(m.download_hint_quality({ quality: q }).trim());
const told = () => words(dialog()?.querySelector('[role="alert"]'));
const input = (label: string) =>
	dialog()!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const from = () => input(m.download_range_from_aria_label());
const to = () => input(m.download_range_to_aria_label());
const folder = () => dialog()!.querySelector<HTMLInputElement>('#dl-dir-input')!;
function press(label: string) {
	dialogButton(label)!.click();
	flushSync();
}
function typeInto(el: HTMLInputElement, value: string) {
	el.value = value;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}
/** The downloads started, as "episodes audio quality". */
const downloads = () => downloadStore.items.map((d) => `${d.episode} ${d.mode} ${d.quality}`);
const quiet = () =>
	fetches.settled('the page to settle', { except: (f) => f.path === '/api/settings' });
const dubAsked = () =>
	fetches.sent.some((f) => f.path === '/api/availability' && f.body.mode === 'dub');

async function openOnShowPage(show: Show = {}) {
	serve(show);
	setUrl(`/anime/${KITSU_ID}`, {});
	app = mount(DetailPage, { target });
	const download = () =>
		Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
			words(b).includes(m.detail_download_button())
		);
	await until(() => download()?.disabled === false, 'Download');
	await quiet();
	download()!.click();
	await until(() => dialog() !== null, 'the dialog');
}

async function openOnPlayer(show: Show = {}) {
	serve(show);
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4' });
	app = mount(PlayPage, { target });
	const more = () =>
		target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`);
	await until(() => words(target).includes(TITLE) && more() !== null, 'the player');
	await quiet();
	more()!.click();
	flushSync();
	const item = () =>
		Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
			words(b).includes(m.play_controls_menu_download())
		);
	await until(() => item()?.disabled === false, 'Download');
	item()!.click();
	await until(() => dialog() !== null, 'the dialog');
}

const surfaces = [
	['the show page', openOnShowPage, '1-12'],
	['the player', openOnPlayer, '3']
] as const;

for (const [where, open, episodes] of surfaces) {
	describe(`a download from ${where}, asked for before the settings arrive`, () => {
		it('waits, busy, and goes out in the audio and quality they name', async () => {
			await open();
			start()!.click();
			await quiet();
			expect(downloads()).toEqual([]);
			expect(waiting()).toBe(true);
			expect(document.activeElement).not.toBe(document.body);
			answer();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual([`${episodes} dub 720`]);
			expect(dialog()).toBeNull();
		});

		it('follows settings that land while the dialog is open', async () => {
			await open();
			answer();
			await until(() => quality('720'), 'the quality they name');
			await fetches.settled('the settings to land');
			start()!.click();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual([`${episodes} dub 720`]);
		});

		it("waits for the quality in the show's own audio too", async () => {
			rememberAudio(KITSU_ID, 'sub');
			await open();
			start()!.click();
			await quiet();
			expect(downloads()).toEqual([]);
			answer();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual([`${episodes} sub 720`]);
		});

		it('gives up after five seconds, says so, and stays to be pressed again', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await open();
			start()!.click();
			await until(() => waiting(), 'the busy look');
			await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
			expect(waiting()).toBe(false);
			expect(told()).toBe(m.detail_ep_recheck_failed());
			answer();
			await fetches.settled('the settings to land');
			expect(downloads()).toEqual([]);
			start()!.click();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual([`${episodes} dub 720`]);
		});

		it('downloads nothing once it is cancelled while it waits', async () => {
			await open();
			start()!.click();
			await until(() => waiting(), 'the busy look');
			press(m.download_button_cancel());
			expect(dialog()).toBeNull();
			answer();
			await fetches.settled('the settings to land');
			expect(downloads()).toEqual([]);
		});

		it('goes out in Sub at the best quality once the settings read has failed', async () => {
			await open({ settings: 'fails' });
			start()!.click();
			answer();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual([`${episodes} sub best`]);
		});

		it('keeps the range and the folder the viewer typed', async () => {
			await open({ listed: { sub: 12, dub: 5 } });
			press(m.download_mode_range());
			typeInto(from(), '2');
			typeInto(to(), '4');
			typeInto(folder(), '/mine');
			start()!.click();
			await until(() => waiting(), 'the busy look');
			answer();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual(['2-4 dub 720']);
			expect(downloadStore.items[0].destDir).toBe('/mine');
		});

		it('keeps the range and the folder typed as the settings land', async () => {
			await open({ listed: { sub: 12, dub: 5 } });
			press(m.download_mode_range());
			typeInto(from(), '2');
			typeInto(to(), '4');
			typeInto(folder(), '/mine');
			answer();
			await until(() => quality('720') && dubAsked(), 'the settings');
			await fetches.settled('the Dub listing');
			expect(pressed(m.download_mode_range())).toBe(true);
			expect([from().value, to().value, folder().value]).toEqual(['2', '4', '/mine']);
		});

		it('All goes by the Dub listing, once it is in', async () => {
			let list!: () => void;
			const dubListing = new Promise<void>((resolve) => (list = resolve));
			await open({ listed: { sub: 12, dub: 5 }, dubListing });
			press(m.download_mode_all());
			start()!.click();
			await until(() => waiting(), 'the busy look');
			answer();
			await until(() => dubAsked(), 'the Dub listing asked');
			await new Promise((r) => setTimeout(r, 50));
			expect(downloads()).toEqual([]);
			list();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual(['1-5 dub 720']);
		});

		it('a range left as the dialog filled it goes by the Dub listing', async () => {
			await open({ listed: { sub: 12, dub: 5 } });
			press(m.download_mode_range());
			expect(to().value).toBe('12');
			answer();
			await until(() => to().value === '5', "the Dub listing's range");
			start()!.click();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual(['1-5 dub 720']);
		});
	});
}
