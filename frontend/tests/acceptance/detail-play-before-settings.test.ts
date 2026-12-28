// Acceptance: a press on the show page made before the settings arrive.
//
// A show with no Sub or Dub of its own plays in the Settings default.
// The settings are a read of their own, and until it answered the page
// took the default to be Sub: Play, or an episode tile, pressed in that
// time played Sub to a viewer whose default is Dub, and asked the
// source about its Sub listing.
//
// Each case holds the settings answer on the real page. The press looks
// busy and waits for it, for at most five seconds, and then plays in
// Dub, or gives up: nothing asked, nothing marked started, and a notice.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners, openPlayerAt, startNavigation } from './navigation';
import { watchPageFetches, type PageFetch } from './page-fetches';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string | URL) => openPlayerAt(href)),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import { goto } from '$app/navigation';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityArgs,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';
/** How long a press waits for the settings. */
const WAIT_MS = 5000;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
/** Answers the settings read. */
let answer: () => void;

/** What the show is and does for a case. */
interface Show {
	/** How many episodes the source lists, per audio: null when it does
	 *  not say, 'none' when it has no such show. */
	listed: { sub: number | null | 'none'; dub: number | null | 'none' };
	/** The last episode the history holds, if any. */
	watched?: string;
	/** What the settings read answers once let go. */
	settings?: 'dub' | 'fails';
	/** Holds the Dub listing's answer. */
	dubListing?: Promise<void>;
	/** Holds the Sub listing's answer. */
	subListing?: Promise<void>;
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	for (const t of toastStore.items) toastStore.dismiss(t.id);
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/anime/${KITSU_ID}`, {});
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	vi.useRealTimers();
	if (app) unmount(app);
	app = null;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

function kitsuEpisodes(count: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: '2019-01-01',
		season_number: null
	}));
}

function serve(show: Show) {
	const opened = new Promise<void>((resolve) => (answer = resolve));
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await opened;
			return show.settings === 'fails'
				? errorAnswer(500, { kind: 'io', key: 'error.io' })
				: HttpResponse.json<Config>(appConfig('dub'));
		}),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(String(params.id), params.id === KITSU_ID ? TITLE : 'Other Show', 12),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(
				show.watched ? { ep_no: show.watched, id: 'provider-1', title: TITLE } : null
			)
		),
		http.get(`${API_BASE}/api/history/:id/number`, () =>
			HttpResponse.json<HistoryNumber | null>(show.watched ? { ep_no: show.watched } : null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { mode } = (await request.json()) as AvailabilityArgs;
			await (mode === 'dub' ? show.dubListing : show.subListing);
			const count = mode === 'dub' ? show.listed.dub : show.listed.sub;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: count !== 'none',
					episode_count: count === 'none' ? null : count,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const { episode } = (await request.json()) as { episode: string };
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${episode}`,
					media_url: `${API_BASE}/s/session-${episode}/master.m3u8`,
					media_kind: 'hls',
					episode
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
}

/** The plays the page asked for, a warm's prefetch left out: the
 *  episode and audio of each. */
const plays = () =>
	fetches.sent
		.filter((f) => f.path === '/api/play' && f.body.prefetch !== true)
		.map((f) => `${String(f.body.episode)} ${String(f.body.mode)}`);
/** The watches recorded once their player opened, as `plays` words
 *  them. A press can open a stream a warm already resolved, so what
 *  played is read here. */
const played = () =>
	fetches.sent
		.filter((f) => f.path === '/api/play/mark-watched')
		.map((f) => `${String(f.body.episode)} ${String(f.body.mode)}`);
/** The audio of each question about the source's listing. */
const listings = () =>
	fetches.sent.filter((f) => f.path === '/api/availability').map((f) => f.body.mode);
const isSettings = (f: PageFetch) => f.path === '/api/settings';
/** The audio each of the page's own questions of where Play goes is
 *  asked in. */
const stepsAsked = () =>
	fetches.sent
		.filter((f) => f.path === '/api/availability/steps')
		.flatMap((f) => (f.body.asks as { mode?: string }[]) ?? [])
		.map((a) => String(a.mode));

/** What the page keeps of the episodes started, in the browser. */
const started = () => JSON.stringify(window.localStorage);
const tile = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);
/** The masthead's Play. */
const play = () => target.querySelector<HTMLButtonElement>('button.btn-glass');
const overlay = () => target.querySelector('[role="status"].backdrop');
/** The notice that the settings did not come in time. */
const gaveUp = () => toastStore.items.some((t) => t.message === m.settings_load_failed());
/** The notice that a check could not be made, which a settings read
 *  that did not come in time is not. */
const checkFailed = () => toastStore.items.some((t) => t.message === m.detail_ep_recheck_failed());

/** The show page, up and quiet but for its settings read. */
async function open(show: Show) {
	serve(show);
	app = mount(DetailPage, { target });
	await until(() => tile(1) !== null && play() !== null, 'the tiles and Play');
	await fetches.settled('the page to settle', { except: isSettings });
}

const BOTH = { sub: 12, dub: 12 };

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

/** The video sources' rollout switch in the state `on` names, for the
 *  describe it is called in. */
function switchedFor(on: boolean) {
	let bridge: FlagsBridge['aniGui'] | null = null;
	beforeEach(() => {
		if (!on) return;
		const w = window as unknown as FlagsBridge;
		bridge = w.aniGui;
		w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
	});
	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});
}

// The guard sits in front of code that branches on the video sources'
// switch, so every case runs in both of its states. The listing is
// answered in the released shape in both: what is under test is the
// audio the press waits for, which both shapes leave to the settings.
for (const sourcesOn of [false, true]) {
	describe(`show page — pressed before the settings arrive, the default Dub, with the switch ${sourcesOn ? 'on' : 'off'}`, () => {
		switchedFor(sourcesOn);

		const presses = [
			['Play', () => play()!, '1'],
			['an episode tile', () => tile(7)!, '7']
		] as const;

		for (const [what, button, episode] of presses) {
			it(`${what} waits, busy, and plays in Dub once they are in`, async () => {
				await open({ listed: BOTH });
				button().click();
				await until(() => overlay() !== null || plays().length > 0, 'the press to do something');
				await fetches.settled('the press to settle', { except: isSettings });
				expect(plays()).toEqual([]);
				expect(overlay()).not.toBeNull();
				answer();
				await until(() => played().length > 0, 'the play');
				expect(played()).toEqual([`${episode} dub`]);
				expect(plays().filter((p) => p.endsWith('sub'))).toEqual([]);
			});

			it(`${what} gives up after five seconds, and settings that come later do not bring it back`, async () => {
				vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
				await open({ listed: BOTH });
				const before = started();
				button().click();
				await until(() => overlay() !== null, 'the busy look');
				await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
				expect(overlay()).toBeNull();
				expect(gaveUp()).toBe(true);
				expect(checkFailed()).toBe(false);
				answer();
				await fetches.settled('the settings to land');
				expect(plays()).toEqual([]);
				expect(started()).toBe(before);
				expect(goto).not.toHaveBeenCalled();
				// Pressed again, with the settings in, it plays.
				await until(() => play() !== null, 'Play');
				button().click();
				await until(() => played().length > 0, 'the play');
				expect(played()).toEqual([`${episode} dub`]);
			});

			it(`${what} plays at once in the show's own audio`, async () => {
				rememberAudio(KITSU_ID, 'dub');
				await open({ listed: BOTH });
				button().click();
				await until(() => played().length > 0, 'the play');
				expect(played()).toEqual([`${episode} dub`]);
				expect(gaveUp()).toBe(false);
			});

			it(`${what} plays in Sub once the settings read has failed`, async () => {
				await open({ listed: BOTH, settings: 'fails' });
				button().click();
				await until(() => overlay() !== null, 'the busy look');
				answer();
				await until(() => played().length > 0, 'the play');
				expect(played()).toEqual([`${episode} sub`]);
			});

			it(`${what} does nothing, and says nothing, for a viewer who left`, async () => {
				vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
				await open({ listed: BOTH });
				button().click();
				await until(() => overlay() !== null, 'the busy look');
				startNavigation();
				await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
				expect(gaveUp()).toBe(false);
				answer();
				await fetches.settled('the settings to land');
				expect(plays()).toEqual([]);
			});
		}

		it('asks where Play goes only once they are in, never in Sub', async () => {
			// Play names its episode, and Change opens on it, from the
			// backend's answer for the audio the page plays in: Sub, before
			// the settings, is no one's choice.
			await open({ listed: BOTH, watched: '5' });
			expect(stepsAsked()).toEqual([]);
			expect(play()?.textContent).not.toContain(m.detail_play_button_resume({ episode: '6' }));
			answer();
			await until(
				() => play()?.textContent?.includes(m.detail_play_button_resume({ episode: '6' })) === true,
				'Play to name its episode'
			);
			await fetches.settled('the page to settle');
			expect(stepsAsked().filter((mode) => mode !== 'dub')).toEqual([]);
		});

		it("asks where Play goes at once in the show's own audio", async () => {
			rememberAudio(KITSU_ID, 'dub');
			await open({ listed: BOTH, watched: '5' });
			// With the settings still out, Play names the episode after the
			// fifth.
			await until(
				() => play()?.textContent?.includes(m.detail_play_button_resume({ episode: '6' })) === true,
				'Play to name its episode'
			);
			expect(stepsAsked().filter((mode) => mode !== 'dub')).toEqual([]);
		});

		it('asks where Play goes in Sub once the settings read has failed', async () => {
			await open({ listed: BOTH, watched: '5', settings: 'fails' });
			expect(stepsAsked()).toEqual([]);
			answer();
			await until(() => stepsAsked().includes('sub'), 'Play asked in Sub');
		});

		it('Play names its episode by the Dub listing, which has fewer', async () => {
			// Five of the twelve are dubbed and the fifth was watched last:
			// Play replays it, where the Sub listing would go on to the sixth.
			let list!: () => void;
			const dubListing = new Promise<void>((resolve) => (list = resolve));
			await open({ listed: { sub: 12, dub: 5 }, watched: '5', dubListing });
			play()!.click();
			await until(() => overlay() !== null, 'the busy look');
			answer();
			await until(() => listings().includes('dub'), 'the Dub listing asked');
			expect(plays()).toEqual([]);
			expect(overlay()).not.toBeNull();
			list();
			await until(() => played().length > 0, 'the play');
			expect(played()).toEqual(['5 dub']);
		});

		it('Play plays nothing when the source has no such show in Dub', async () => {
			await open({ listed: { sub: 12, dub: 'none' } });
			play()!.click();
			await until(() => overlay() !== null, 'the busy look');
			answer();
			await until(() => listings().includes('dub'), 'the Dub listing asked');
			await until(() => overlay() === null, 'the press to end');
			await fetches.settled('the press to settle');
			expect(plays()).toEqual([]);
			expect(goto).not.toHaveBeenCalled();
			// The page's own notice has replaced Play, with no other.
			expect(play()).toBeNull();
			expect(gaveUp()).toBe(false);
		});

		it('a press waiting on one show does not hold the next one the page moves to', async () => {
			await open({ listed: BOTH });
			play()!.click();
			await until(() => overlay() !== null, 'the busy look');
			setParams({ id: '43' });
			await until(() => (target.textContent ?? '').includes('Other Show'), 'the other show');
			await until(() => overlay() === null, 'the page let go', 1000);
		});

		it('a tile plays nothing when the listing, in after the press, has no such show', async () => {
			let list!: () => void;
			const subListing = new Promise<void>((resolve) => (list = resolve));
			serve({ listed: { sub: 'none', dub: 12 }, settings: 'fails', subListing });
			app = mount(DetailPage, { target });
			await until(() => tile(7)?.getAttribute('aria-disabled') === 'false', 'the tiles');
			const before = started();
			tile(7)!.click();
			await until(() => overlay() !== null, 'the busy look');
			list();
			await until(() => tile(7)!.getAttribute('aria-disabled') === 'true', 'the listing');
			answer();
			await until(() => overlay() === null, 'the press to end');
			await fetches.settled('the press to settle');
			expect(plays()).toEqual([]);
			expect(started()).toBe(before);
		});

		/** The warms sent, as `plays` words them. */
		const warms = () =>
			fetches.sent
				.filter((f) => f.path === '/api/play' && f.body.prefetch === true)
				.map((f) => `${String(f.body.episode)} ${String(f.body.mode)}`);

		it('warms the episode it resumes from in Sub, however late the settings read fails', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await open({ listed: { sub: null, dub: null }, watched: '3.5', settings: 'fails' });
			await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
			expect(warms()).toEqual([]);
			answer();
			await until(() => warms().includes('3.5 sub'), 'the warm');
		});

		it('warms the episode it resumes from at once when the viewer picks an audio', async () => {
			await open({ listed: { sub: null, dub: null }, watched: '3.5' });
			// The audio the page goes by already, so no lookup follows it.
			Array.from(target.querySelectorAll<HTMLButtonElement>('.seg-group button'))
				.find((b) => (b.textContent ?? '').trim().toLowerCase() === 'sub')!
				.click();
			await until(() => warms().includes('3.5 sub'), 'the warm');
		});

		it('warms the episode it resumes from in Dub, once that is known', async () => {
			// A row an earlier version numbered otherwise, and a source that
			// counts nothing: the page resolves the episode to put it right.
			await open({ listed: { sub: null, dub: null }, watched: '3.5' });
			expect(warms()).toEqual([]);
			answer();
			await until(() => warms().length > 0, 'the warm');
			await fetches.settled('the warms to settle');
			expect(warms()).toContain('3.5 dub');
			expect(warms().filter((w) => w.endsWith('sub'))).toEqual([]);
		});

		it('a tile past the Sub listing asks the source about Dub', async () => {
			await open({ listed: { sub: 5, dub: 12 } });
			const asked = listings().length;
			tile(9)!.click();
			await until(() => overlay() !== null, 'the busy look');
			await fetches.settled('the press to settle', { except: isSettings });
			expect(listings().length).toBe(asked);
			answer();
			await until(() => played().length > 0, 'the play');
			expect(played()).toEqual(['9 dub']);
			expect(new Set(listings().slice(asked))).toEqual(new Set(['dub']));
		});
	});
}

for (const sourcesOn of [false, true]) {
	describe(`show page — settings that never come are named, with the switch ${sourcesOn ? 'on' : 'off'}`, () => {
		// A press that gave up on the settings said "Couldn't check right
		// now", as a check that failed does. It names the settings, in
		// either state of the video sources' switch, and says nothing of a
		// check.
		switchedFor(sourcesOn);

		for (const [what, button] of [
			['Play', () => play()!],
			['an episode tile', () => tile(7)!]
		] as const) {
			it(`${what} says the settings could not load`, async () => {
				vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
				await open({ listed: BOTH });
				button().click();
				await until(() => overlay() !== null, 'the busy look');
				await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
				await until(() => gaveUp(), 'the notice');
				expect(checkFailed()).toBe(false);
				expect(toastStore.items.map((t) => t.message)).toEqual([m.settings_load_failed()]);
			});
		}
	});
}
