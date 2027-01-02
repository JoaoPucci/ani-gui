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
import { forgetNavigationListeners, startNavigation } from './navigation';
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
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { fakeSteps } from '../../src/test/steps-fake';

import type {
	AiringStatus,
	AvailabilityArgs,
	AvailabilityResponse,
	Config,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';
/** How long a press waits for the settings, and then for the listing in
 *  the audio they name. */
const WAIT_MS = 5000;
const LISTING_WAIT_MS = 15_000;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
/** Answers the settings read. */
let answer: () => void;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;
/** The video sources' rollout switch is on: the backend answers the
 *  listing in the offer's shape. */
let sourcesOn = false;

/** The video sources' rollout switch in the state `on` names, as
 *  download-check-bound sets it. */
function switchState(on: boolean) {
	factsSeen(`before-settings-${on}-before`);
	factsSeen(`before-settings-${on}`);
	sourcesOn = on;
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	forgetNavigationListeners();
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
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
	sourcesOn = false;
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
}

/** The timer `until` sleeps on, as it is before a case fakes it. */
const realSetTimeout = globalThis.setTimeout;

/** `until` for a case on the fake clock, which stands still while it
 *  waits: it sleeps on real turns of the event loop, so the page's
 *  answers come in, and moves none of the page's timers. */
async function untilStill(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = vi.getRealSystemTime() + timeoutMs;
	while (vi.getRealSystemTime() < deadline) {
		if (predicate()) return;
		await new Promise((r) => realSetTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
}

interface Show {
	/** How many episodes the source lists, per audio: null when it does
	 *  not say, 'none' when it has no such show. */
	listed?: { sub: number | null; dub: number | null | 'none' };
	/** How many Kitsu and the schedule know of; null for neither, with
	 *  Kitsu's list of them unread. */
	announced?: 12 | null;
	/** What the settings read answers once let go. */
	settings?: Partial<Config> | 'fails';
	/** Holds the Dub listing's answer. */
	dubListing?: Promise<void>;
	/** The last episode the history holds, if any. */
	watched?: string;
	/** Holds the row read again after the listing. */
	rowAgain?: Promise<void>;
}

function serve({
	listed = { sub: 12, dub: 12 },
	announced = 12,
	settings,
	dubListing,
	watched,
	rowAgain
}: Show) {
	const opened = new Promise<void>((resolve) => (answer = resolve));
	const named = settings ?? { mode: 'dub', download_quality: '720' };
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await opened;
			return named === 'fails'
				? errorAnswer(500, { kind: 'io', key: 'error.io' })
				: HttpResponse.json<Config>({ ...appConfig(), ...named });
		}),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(String(params.id), params.id === KITSU_ID ? TITLE : 'Other Show', 12),
				episode_count: announced,
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: announced,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			// Kitsu lists none, which counts as none; unread, nothing counts.
			announced === null
				? errorAnswer(503, { kind: 'network', key: 'error.network' })
				: HttpResponse.json<KitsuEpisode[]>([])
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(
				watched ? { ep_no: watched, id: 'provider-1', title: TITLE } : null
			)
		),
		http.get(`${API_BASE}/api/history/:id/number`, async () => {
			await rowAgain;
			return HttpResponse.json<HistoryNumber | null>(watched ? { ep_no: watched } : null);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { mode } = (await request.json()) as AvailabilityArgs;
			if (mode === 'dub') await dubListing;
			const count = mode === 'dub' ? listed.dub : listed.sub;
			const released = availabilityAnswer({
				available: count !== 'none',
				episode_count: count === 'none' ? null : count,
				extra_episodes: [],
				episode_count_approximate: false
			});
			if (!sourcesOn) return HttpResponse.json<AvailabilityResponse | ShowOffer>(released);
			return HttpResponse.json<AvailabilityResponse | ShowOffer>({
				...released,
				known_upto: count === 'none' ? 0 : (count ?? 0),
				also_playable: [],
				withheld: [],
				pending: false,
				revision: `r${mode}-${String(count)}`
			});
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		// The show page's warm, once the settings are in.
		http.post(`${API_BASE}/api/play`, () => new HttpResponse(null, { status: 503 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	if (!sourcesOn) return;
	// With the switch on, the steps the page reads answer as the backend's
	// do; with it off, the case stays as it was written.
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		})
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

/** The show page's Download. */
const download = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		words(b).includes(m.detail_download_button())
	);

async function openOnShowPage(show: Show = {}) {
	serve(show);
	setUrl(`/anime/${KITSU_ID}`, {});
	app = mount(DetailPage, { target });
	await until(() => download()?.disabled === false, 'Download');
	await quiet();
	download()!.focus();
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

// Each case runs in both states of the video sources' switch, as the
// download dialog's check-bound cases do.
for (const [on, [where, open, episodes]] of [false, true].flatMap((on) =>
	surfaces.map((surface) => [on, surface] as const)
)) {
	describe(`a download from ${where}, asked for before the settings arrive, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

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
			await open();
			// The press's clock alone is fake, and moves only as the case
			// moves it: the bound is the press's timeout, set from
			// `performance.now()` ($lib/history/resume-waits), so no time
			// the runner spends meanwhile can bring the bound nearer.
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
			start()!.click();
			await untilStill(() => waiting(), 'the busy look');
			// Just short of the five seconds the press still waits, busy, and
			// has neither started anything nor said anything.
			await vi.advanceTimersByTimeAsync(WAIT_MS - 10);
			expect(waiting()).toBe(true);
			expect(words(start())).toBe(m.download_button_confirming());
			expect(told()).toBe('');
			expect(downloads()).toEqual([]);
			await vi.advanceTimersByTimeAsync(20);
			expect(waiting()).toBe(false);
			expect(told()).toBe(m.settings_load_failed());
			// What follows waits on the page's real answers.
			vi.useRealTimers();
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

		it('starts no range the Dub listing ends before, and says so', async () => {
			await open({ listed: { sub: 12, dub: 5 } });
			press(m.download_mode_range());
			typeInto(from(), '2');
			typeInto(to(), '10');
			start()!.click();
			await until(() => waiting(), 'the busy look');
			answer();
			await until(() => !waiting(), 'the wait to end');
			await fetches.settled('the settings to land');
			expect(downloads()).toEqual([]);
			expect(told()).not.toBe('');
			expect([from().value, to().value]).toEqual(['2', '10']);
		});

		it('All starts nothing, and says so, when no listing counts the episodes', async () => {
			await open({ listed: { sub: 12, dub: null }, announced: null });
			press(m.download_mode_all());
			start()!.click();
			await until(() => waiting(), 'the busy look');
			answer();
			await until(() => !waiting(), 'the wait to end');
			await fetches.settled('the settings to land');
			expect(downloads()).toEqual([]);
			expect(told()).toBe(m.detail_ep_recheck_failed());
		});

		it('downloads nothing for a viewer who followed a link away while it waited', async () => {
			await open();
			start()!.click();
			await until(() => waiting(), 'the busy look');
			startNavigation();
			answer();
			await fetches.settled('the settings to land');
			await until(() => !waiting(), 'the wait to end');
			expect(downloads()).toEqual([]);
			expect(told()).toBe('');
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
			// Everything but the Dub listing is in, and the press still waits
			// for it.
			await fetches.settled('the page to settle', {
				except: (f) => f.path === '/api/availability' && f.body.mode === 'dub'
			});
			expect(waiting()).toBe(true);
			expect(downloads()).toEqual([]);
			list();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual(['1-5 dub 720']);
		});

		for (const [counted, announced, ends] of [
			['goes by the announced count', 12, ['1-12 dub 720']],
			['starts nothing, and says so, with no count at all', null, []]
		] as const) {
			it(`All looks busy for as long as the listing takes, and after fifteen seconds ${counted}`, async () => {
				const never = new Promise<void>(() => {});
				await open({ listed: { sub: 12, dub: 5 }, announced, dubListing: never });
				press(m.download_mode_all());
				// From the press on, the clock moves only as the case moves it.
				// The bounds read `Date.now()` (the listing's,
				// $lib/detail/resume-join `settledWithin`) and `performance.now()`
				// (the settings', $lib/history/resume-waits), and the settings
				// come at once, so the listing's fifteen seconds start at the
				// press.
				vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
				start()!.click();
				await untilStill(() => waiting(), 'the busy look');
				answer();
				await untilStill(() => dubAsked(), 'the Dub listing asked');
				const looksBusy = () => {
					expect(waiting()).toBe(true);
					expect(words(start())).toBe(m.download_button_confirming());
					expect(downloads()).toEqual([]);
				};
				for (let waited = 0; waited < LISTING_WAIT_MS - 1000; waited += 1000) {
					looksBusy();
					await vi.advanceTimersByTimeAsync(1000);
				}
				// Just short of the fifteen seconds, and just past them.
				await vi.advanceTimersByTimeAsync(1000 - 10);
				looksBusy();
				await vi.advanceTimersByTimeAsync(20);
				expect(downloads()).toEqual(ends);
				if (ends.length > 0) {
					expect(dialog()).toBeNull();
				} else {
					// The press is over. Start stays busy, as the dialog goes on
					// checking the Dub listing it waits on ($lib/download/count-wait).
					expect(start()!.getAttribute('aria-disabled')).toBeNull();
					expect(words(start())).toBe(m.download_button_confirm());
					expect(told()).toBe(m.detail_ep_recheck_failed());
				}
			});
		}

		it('a range left as the dialog filled it goes by the Dub listing', async () => {
			await open({ listed: { sub: 12, dub: 5 } });
			press(m.download_mode_range());
			// Range asks the backend for the range it opens on.
			await until(() => to().value === '12', 'the opening range');
			answer();
			await until(() => to().value === '5', "the Dub listing's range");
			start()!.click();
			await until(() => downloads().length > 0, 'the download');
			expect(downloads()).toEqual(['1-5 dub 720']);
		});
	});
}

describe('the dialog the show page opened before the settings arrive', () => {
	const NO_DUB = { listed: { sub: 12, dub: 'none' } } as const;

	// The dialog stays, and says so in place of All and Range, as it does
	// for any audio the show lacks ($lib/download/none-here); the notice
	// on the page replaces Download.
	const saysNoDub = () => words(dialog()).includes(m.detail_unavailable_message());

	// The check said so: the press is over, and nothing says it could not
	// check, then or once the wait for the listing would have run out.
	const saysUnchecked = () => words(dialog()).includes(m.detail_ep_recheck_failed());
	const starting = () => words(start()).includes(m.download_button_confirming());

	for (const [what, choose] of [
		['All', async () => {}],
		[
			'a range left as the dialog filled it',
			async () => {
				press(m.download_mode_range());
				await until(() => to().value === '12', 'the opening range');
			}
		]
	] as const) {
		it(`downloads nothing, and says only that, for ${what}, when the source has no such show in Dub`, async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await openOnShowPage(NO_DUB);
			await choose();
			await until(() => start()?.disabled === false, 'Start download');
			start()!.click();
			await until(starting, 'the press to wait');
			answer();
			await until(saysNoDub, 'the dialog to say so');
			await until(() => !starting(), 'the press to end', 1000);
			await vi.advanceTimersByTimeAsync(LISTING_WAIT_MS + 1000);
			await fetches.settled('the settings to land');
			expect(downloads()).toEqual([]);
			expect(start()!.disabled).toBe(true);
			expect(download()).toBeUndefined();
			expect(saysUnchecked()).toBe(false);
		});
	}

	it('says so when that is learned with no press waiting', async () => {
		await openOnShowPage(NO_DUB);
		answer();
		await until(saysNoDub, 'the dialog to say so');
		expect(start()!.disabled).toBe(true);
		expect(download()).toBeUndefined();
	});

	it('opens at once while the row is read again, and says so once that is learned', async () => {
		let read!: () => void;
		const rowAgain = new Promise<void>((resolve) => (read = resolve));
		serve({ ...NO_DUB, watched: '3', rowAgain });
		setUrl(`/anime/${KITSU_ID}`, {});
		app = mount(DetailPage, { target });
		await until(() => download()?.disabled === false, 'Download');
		await until(() => fetches.sent.some((f) => f.path.endsWith('/number')), 'the row read again');
		download()!.click();
		await until(() => dialog() !== null, 'the dialog', 1000);
		answer();
		await until(() => download() === undefined, 'the notice in place of Download');
		read();
		await fetches.settled('the row');
		await until(saysNoDub, 'the dialog to say so');
		expect(downloads()).toEqual([]);
	});

	it('opens at once for a row the page has yet to put right', async () => {
		// The warm that puts it right goes in the audio of the settings, and
		// the dialog does not wait for that.
		serve({ listed: { sub: null, dub: null }, watched: '3.5' });
		setUrl(`/anime/${KITSU_ID}`, {});
		app = mount(DetailPage, { target });
		await until(() => download()?.disabled === false, 'Download');
		await quiet();
		download()!.click();
		await until(() => dialog() !== null, 'the dialog', 1000);
	});

	it('goes with its show, when the page moves on to another', async () => {
		await openOnShowPage();
		setParams({ id: '43' });
		await until(() => words(target).includes('Other Show'), 'the other show');
		expect(dialog()).toBeNull();
		answer();
		await fetches.settled('the settings to land');
		expect(downloads()).toEqual([]);
	});

	it('leaves the page saying what the source lists when Kitsu could not be read', async () => {
		serve({ listed: { sub: 5, dub: 5 } });
		server.use(
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				errorAnswer(503, { kind: 'network', key: 'error.network' })
			)
		);
		setUrl(`/anime/${KITSU_ID}`, {});
		app = mount(DetailPage, { target });
		await until(() => download()?.disabled === false, 'Download');
		await quiet();
		expect(words(target)).toContain(
			`${m.detail_episodes_range_of({ aired: '5', total: '12' }).trim()} ${m.detail_episodes_range_listed_suffix().trim()}`
		);
	});

	it('gives up a typed range for All, and goes back to a range when nothing counts All', async () => {
		await openOnShowPage({ listed: { sub: 12, dub: null }, announced: null });
		press(m.download_mode_range());
		typeInto(from(), '2');
		typeInto(to(), '4');
		press(m.download_mode_all());
		answer();
		await until(() => quality('720') && dubAsked(), 'the settings');
		await fetches.settled('the Dub listing');
		expect(pressed(m.download_mode_range())).toBe(true);
		expect([from().value, to().value]).toEqual(['1', '10']);
	});

	it('hands focus to the Download on the page when the lookup drew it anew', async () => {
		await openOnShowPage();
		answer();
		await until(() => dubAsked(), 'the Dub listing asked');
		await fetches.settled('the Dub listing');
		press(m.download_button_cancel());
		expect(document.activeElement).toBe(download());
	});
});
