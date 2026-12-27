// Acceptance: the player moves to another episode, or reloads, before
// the settings arrive.
//
// A show with no Sub or Dub of its own plays in the Settings default,
// and the player reads the settings on its own. Until that read
// answered it took the default to be Sub: an episode tile, Next, or the
// Reload of a failed stream, pressed in that time, played Sub to a
// viewer whose default is Dub.
//
// Each case holds the settings answer on the real page. What the viewer
// pressed looks busy and waits for it, for at most five seconds, and
// then plays in Dub, or gives up: nothing asked, a notice, and the
// stream on screen left as it was, a failed one with its Reload. Next
// names no episode until then, since where it goes is asked in the
// audio the settings name, and a press on it waits as any other does.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners, openPlayerAt, startNavigation } from './navigation';
import { watchPageFetches, type PageFetch } from './page-fetches';
import { playerVideo, playerVideoInSlot } from './player-video';
import { m } from '../../src/lib/paraglide/messages';
import { externalOpenLabel } from '../../src/lib/play/external-label';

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
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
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
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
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

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	for (const t of toastStore.items) toastStore.dismiss(t.id);
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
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

function serve(listed: { sub: number; dub: number }, settings: 'dub' | 'fails', autoPlay = false) {
	const opened = new Promise<void>((resolve) => (answer = resolve));
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await opened;
			return settings === 'fails'
				? errorAnswer(500, { kind: 'io', key: 'error.io' })
				: HttpResponse.json<Config>({ ...appConfig('dub'), auto_play_next: autoPlay });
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
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { mode } = (await request.json()) as AvailabilityArgs;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: mode === 'dub' ? listed.dub : listed.sub,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const { episode } = (await request.json()) as { episode: string };
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-new-${episode}`,
					media_url: `${API_BASE}/s/session-new-${episode}/file.mp4`,
					media_kind: 'mp4',
					episode
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null)),
		http.put(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/external`, () => new HttpResponse(null, { status: 202 })),
		http.post(`${API_BASE}/api/play/syncplay`, () => new HttpResponse(null, { status: 202 }))
	);
}

const named = (f: PageFetch) => `${String(f.body.episode)} ${String(f.body.mode)}`;
/** The plays the page asked for, a warm's prefetch left out: the
 *  episode and audio of each. */
const plays = () =>
	fetches.sent.filter((f) => f.path === '/api/play' && f.body.prefetch !== true).map(named);
/** The watches recorded once their player opened, as `plays` words
 *  them. A press can open a stream a warm already resolved, so what
 *  played is read here. */
const played = () => fetches.sent.filter((f) => f.path === '/api/play/mark-watched').map(named);
/** The resolutions the page asked the backend to forget. */
const evicted = () => fetches.sent.filter((f) => f.path === '/api/play/cache/evict').map(named);
const listings = () =>
	fetches.sent.filter((f) => f.path === '/api/availability').map((f) => f.body.mode);
const isSettings = (f: PageFetch) => f.path === '/api/settings';
/** What the page keeps of the episodes started, in the browser. */
const started = () => JSON.stringify(window.localStorage);

const card = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);
const next = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
	);
const reload = () => target.querySelector<HTMLButtonElement>('.player-error-reload');
/** The player's busy look: the loading band, and the player frame's. */
const busy = () =>
	target.querySelector('[role="status"].backdrop') !== null ||
	target.querySelector('.player-frame.player-busy') !== null;
/** The notice that the settings did not come in time. */
const gaveUp = () => toastStore.items.some((t) => t.message === m.settings_load_failed());
/** The notice that a check could not be made, which a settings read
 *  that did not come in time is not. */
const checkFailed = () => toastStore.items.some((t) => t.message === m.detail_ep_recheck_failed());
/** The handoffs the page asked the backend for, at `path`. */
const handed = (path: string) => fetches.sent.filter((f) => f.path === path).length;
/** The item labelled `label` in the player's More menu, the menu opened. */
function moreItem(label: string): HTMLButtonElement | undefined {
	if (!target.querySelector('button[role="menuitem"]')) {
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
	}
	return Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find(
		(b) => (b.textContent ?? '').includes(label)
	);
}

/** The player on episode 1, up and quiet but for its settings read. */
async function open(
	listed: { sub: number; dub: number } = { sub: 12, dub: 12 },
	settings: 'dub' | 'fails' = 'dub',
	autoPlay = false
) {
	serve(listed, settings, autoPlay);
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	// Next names no episode until its steps are asked, which they are in
	// the audio the settings name.
	await until(() => card(3) !== null && next() !== null, 'the tiles and Next');
	await fetches.settled('the page to settle', { except: isSettings });
}

/** The video on screen ends. The element says so too: the slot the
 *  player's own controls move it into, once the settings turn them on,
 *  reads its ended state from it. */
function endVideo() {
	const video = playerVideo();
	Object.defineProperty(video, 'ended', { value: true, configurable: true });
	video.dispatchEvent(new Event('ended'));
}

/** The stream on screen fails as one whose address went stale does. */
function failStream() {
	const video = playerVideo();
	Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
	video.dispatchEvent(new Event('error'));
}

describe('player — another episode picked before the settings arrive, the default Dub', () => {
	const presses = [
		['an episode tile', () => card(3)!, '3'],
		['Next', () => next()!, '2']
	] as const;

	for (const [what, button, episode] of presses) {
		it(`${what} waits, busy, and plays in Dub once they are in`, async () => {
			await open();
			button().click();
			await until(() => busy() || plays().length > 0, 'the press to do something');
			await fetches.settled('the press to settle', { except: isSettings });
			expect(plays()).toEqual([]);
			expect(busy()).toBe(true);
			answer();
			await until(() => played().length > 0, 'the play');
			expect(played()).toEqual([`${episode} dub`]);
			expect(plays().filter((p) => p.endsWith('sub'))).toEqual([]);
		});

		it(`${what} gives up after five seconds, and settings that come later do not bring it back`, async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await open();
			const before = started();
			button().click();
			await until(() => busy(), 'the busy look');
			await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
			expect(busy()).toBe(false);
			expect(gaveUp()).toBe(true);
			expect(checkFailed()).toBe(false);
			answer();
			await fetches.settled('the settings to land');
			expect(plays()).toEqual([]);
			expect(started()).toBe(before);
			expect(goto).not.toHaveBeenCalled();
			// Pressed again, with the settings in, it plays.
			button().click();
			await until(() => played().length > 0, 'the play');
			expect(played()).toEqual([`${episode} dub`]);
		});

		it(`${what} plays at once in the show's own audio`, async () => {
			rememberAudio(KITSU_ID, 'dub');
			await open();
			button().click();
			await until(() => played().length > 0, 'the play');
			expect(played()).toEqual([`${episode} dub`]);
			expect(gaveUp()).toBe(false);
		});

		it(`${what} plays in Sub once the settings read has failed`, async () => {
			await open(undefined, 'fails');
			button().click();
			await until(() => busy() || played().length > 0, 'the press to do something');
			answer();
			await until(() => played().length > 0, 'the play');
			expect(played()).toEqual([`${episode} sub`]);
		});

		it(`${what} does nothing, and says nothing, for a viewer who left`, async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await open();
			button().click();
			await until(() => busy(), 'the busy look');
			startNavigation();
			await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
			expect(gaveUp()).toBe(false);
			answer();
			await fetches.settled('the settings to land');
			expect(plays()).toEqual([]);
		});
	}

	it('a tile past the Sub listing asks the source about Dub', async () => {
		await open({ sub: 2, dub: 12 });
		const asked = listings().length;
		card(4)!.click();
		await until(() => busy(), 'the busy look');
		await fetches.settled('the press to settle', { except: isSettings });
		expect(listings().length).toBe(asked);
		answer();
		await until(() => played().length > 0, 'the play');
		expect(played()).toEqual(['4 dub']);
		expect(new Set(listings().slice(asked))).toEqual(new Set(['dub']));
	});
});

describe('player — an episode that ends before the settings arrive', () => {
	// Whether the next one plays is itself a setting, and where it goes is
	// asked in the audio they name: the end waits for them, as a press
	// does, but it is no press of the viewer's. It shows nothing busy, and
	// says nothing when they never come.
	it('plays the next one in Dub once they are in, with auto-play on', async () => {
		await open(undefined, 'dub', true);
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		expect(plays()).toEqual([]);
		answer();
		await until(() => played().length > 0, 'the play');
		expect(played()).toEqual(['2 dub']);
	});

	it('plays the next one once they are in on a show with its own audio, as the settings hold auto-play on', async () => {
		// Where Next goes is asked at once in the show's own audio, but
		// whether the end steps at all is still the settings' to say.
		rememberAudio(KITSU_ID, 'dub');
		await open(undefined, 'dub', true);
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		expect(plays()).toEqual([]);
		answer();
		await until(() => played().length > 0, 'the play');
		expect(played()).toEqual(['2 dub']);
	});

	it('plays nothing once they are in when the viewer has gone back into the episode meanwhile', async () => {
		await open(undefined, 'dub', true);
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		// A seek back to watch a scene again: the video is no longer at
		// its end.
		const video = playerVideo();
		Object.defineProperty(video, 'ended', { value: false, configurable: true });
		video.dispatchEvent(new Event('seeking'));
		answer();
		await fetches.settled('the settings to land');
		expect(plays()).toEqual([]);
	});

	it('says nothing, and shows nothing busy, when they never come', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		await open(undefined, 'dub', true);
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		expect(busy()).toBe(false);
		await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
		expect(gaveUp()).toBe(false);
		expect(busy()).toBe(false);
		answer();
		await fetches.settled('the settings to land');
		expect(plays()).toEqual([]);
	});
});

describe('player — Auto-play pressed before the settings arrive', () => {
	// The switch turns the value the settings hold. Pressed before they
	// are read, it did nothing at all, and for good when they never came.
	// It waits for them as a press does, then turns what they hold, or
	// gives up and says so. Once their read has failed it turns at once,
	// and its save says whether it held. It waits with a busy look of
	// its own, not the player's episode-switch overlay, and holds nothing
	// else meanwhile: an episode that ends in that time is not passed
	// over, and goes by the value the settings hold once they land.
	const autoPlay = () =>
		target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_auto_play_aria_label()}"]`
		);
	const on = () => autoPlay()?.getAttribute('aria-pressed') === 'true';
	/** The switch's own busy look, the player's overlay not shown. */
	const waiting = () => autoPlay()?.getAttribute('aria-busy') === 'true' && !busy();
	const saved = () =>
		fetches.sent
			.filter((f) => f.method === 'PUT' && f.path === '/api/settings')
			.map((f) => f.body.auto_play_next);

	it('waits, busy, and turns what they hold once they are in', async () => {
		await open();
		autoPlay()!.click();
		await until(() => waiting(), "the switch's busy look");
		expect(on()).toBe(false);
		answer();
		await until(() => saved().length > 0, 'the save');
		expect(saved()).toEqual([true]);
		expect(on()).toBe(true);
		expect(gaveUp()).toBe(false);
	});

	it('turns off settings that hold it on, whatever it showed before them', async () => {
		await open(undefined, 'dub', true);
		autoPlay()!.click();
		await until(() => waiting(), "the switch's busy look");
		answer();
		await until(() => saved().length > 0, 'the save');
		expect(saved()).toEqual([false]);
		expect(on()).toBe(false);
	});

	it('gives up after five seconds, and settings that come later do not turn it', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		await open();
		autoPlay()!.click();
		await until(() => waiting(), "the switch's busy look");
		await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
		expect(gaveUp()).toBe(true);
		expect(checkFailed()).toBe(false);
		answer();
		await fetches.settled('the settings to land');
		expect(on()).toBe(false);
		expect(saved()).toEqual([]);
	});

	it('an episode that ends while it waits plays the next once they are in, by the value turned', async () => {
		await open();
		autoPlay()!.click();
		await until(() => waiting(), "the switch's busy look");
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		expect(plays()).toEqual([]);
		answer();
		await until(() => played().length > 0, 'the play');
		expect(saved()).toEqual([true]);
		expect(played()).toEqual(['2 dub']);
	});

	it('turns at once once their read has failed, and says when its save cannot hold', async () => {
		await open(undefined, 'fails');
		answer();
		await fetches.settled('the settings read to fail');
		autoPlay()!.click();
		await until(
			() => toastStore.items.some((t) => t.message === m.play_auto_play_save_error()),
			'the notice that it did not save'
		);
		expect(on()).toBe(false);
	});

	it('after a failed read, saves the presses in the order they were made, a slow read again included', async () => {
		// Turned on, then off, while the settings read again for the first
		// press is slow: the off is saved last, as the switch shows it.
		await open(undefined, 'fails');
		answer();
		await fetches.settled('the settings read to fail');
		let slow!: () => void;
		const held = new Promise<void>((r) => (slow = r));
		let reads = 0;
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				reads += 1;
				if (reads === 1) await held;
				return HttpResponse.json<Config>(appConfig('dub'));
			})
		);
		autoPlay()!.click();
		await until(() => on(), 'the switch on');
		await until(() => reads === 1, 'the first read again out');
		// The read held for the first press: every other request, the
		// second press's read and save among them, is waited for.
		const heldRead = fetches.sent.filter((f) => f.method === 'GET' && isSettings(f)).at(-1)!;
		autoPlay()!.click();
		await until(() => !on(), 'the switch off');
		await fetches.settled('all but the held read to settle', { except: (f) => f === heldRead });
		slow();
		await fetches.settled('the saves to settle');
		expect(saved()).toEqual([true, false]);
		expect(on()).toBe(false);
	});

	it('an episode that ends first takes a press made while it waits: turned off, it does not step', async () => {
		// The show has its own audio, so where Next goes is asked at once;
		// whether the end steps waits for the settings, and for the press.
		rememberAudio(KITSU_ID, 'dub');
		await open(undefined, 'dub', true);
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		autoPlay()!.click();
		await until(() => waiting(), "the switch's busy look");
		answer();
		await until(() => saved().length > 0, 'the save');
		expect(saved()).toEqual([false]);
		await fetches.settled('the end to settle');
		expect(plays()).toEqual([]);
	});

	it('an episode that ends first takes a press made while it waits: turned on, it steps', async () => {
		rememberAudio(KITSU_ID, 'dub');
		await open();
		endVideo();
		await fetches.settled('the end to settle', { except: isSettings });
		autoPlay()!.click();
		await until(() => waiting(), "the switch's busy look");
		answer();
		await until(() => played().length > 0, 'the play');
		expect(saved()).toEqual([true]);
		expect(played()).toEqual(['2 dub']);
	});
});

describe('player — the episode handed elsewhere before the settings arrive', () => {
	// The external player and Watch together were held, greyed out, until
	// the settings were in, and for good when they never answered. Each
	// takes a press as the rest of the player does: it waits for them,
	// busy, for at most five seconds, then hands the episode on, or gives
	// up and says so. A failed read leaves nothing to wait for.
	const handoffs = [
		['the external player', () => externalOpenLabel('custom'), '/api/play/external'],
		['Watch together', () => m.play_hamburger_syncplay_label(), '/api/play/syncplay']
	] as const;

	for (const [what, label, path] of handoffs) {
		it(`${what} waits, busy, and hands the episode on once they are in`, async () => {
			await open();
			await until(() => moreItem(label()) !== undefined, `the ${what} item`);
			expect(moreItem(label())!.disabled).toBe(false);
			moreItem(label())!.click();
			await until(() => busy(), 'the busy look');
			await fetches.settled('the press to settle', { except: isSettings });
			expect(handed(path)).toBe(0);
			answer();
			await until(() => handed(path) === 1, 'the handoff');
			expect(gaveUp()).toBe(false);
		});

		it(`${what} gives up after five seconds, and settings that come later do not bring it back`, async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await open();
			await until(() => moreItem(label()) !== undefined, `the ${what} item`);
			moreItem(label())!.click();
			await until(() => busy(), 'the busy look');
			await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
			expect(busy()).toBe(false);
			expect(gaveUp()).toBe(true);
			expect(checkFailed()).toBe(false);
			answer();
			await fetches.settled('the settings to land');
			expect(handed(path)).toBe(0);
		});

		it(`${what} hands the episode on at once once the settings read has failed`, async () => {
			await open(undefined, 'fails');
			answer();
			await fetches.settled('the settings read to fail');
			await until(() => moreItem(label())?.disabled === false, `the ${what} item`);
			moreItem(label())!.click();
			await until(() => handed(path) === 1, 'the handoff');
			expect(gaveUp()).toBe(false);
		});
	}

	it("Watch together hands the episode on at once in the show's own audio", async () => {
		// It hands the audio the video plays in, and the backend's own
		// settings do the rest: nothing to wait for. The external player
		// still waits, since its notice names the player they set.
		rememberAudio(KITSU_ID, 'dub');
		await open();
		const label = m.play_hamburger_syncplay_label();
		await until(() => moreItem(label) !== undefined, 'the Watch together item');
		moreItem(label)!.click();
		await until(() => handed('/api/play/syncplay') === 1, 'the handoff');
		const sent = fetches.sent.find((f) => f.path === '/api/play/syncplay')!;
		expect(sent.body.mode).toBe('dub');
		expect(gaveUp()).toBe(false);
	});

	it('names no player it does not know in the notice of an external launch after a failed read', async () => {
		await open(undefined, 'fails');
		answer();
		await fetches.settled('the settings read to fail');
		await until(() => moreItem(externalOpenLabel('custom'))?.disabled === false, 'the item');
		moreItem(externalOpenLabel('custom'))!.click();
		const opened = m.play_external_sent_toast({
			episode: 1,
			player: m.play_external_player_custom_label()
		});
		await until(() => toastStore.items.some((t) => t.message === opened), 'the notice');
	});
});

describe('player — a failed stream fetched again before the settings arrive, the default Dub', () => {
	it('waits, busy, and is fetched again in Dub once they are in', async () => {
		await open();
		failStream();
		await until(() => busy(), 'the busy look');
		await fetches.settled('the recovery to settle', { except: isSettings });
		expect(evicted()).toEqual([]);
		expect(plays()).toEqual([]);
		answer();
		await until(() => played().length > 0, 'the play');
		expect(evicted()).toEqual(['1 dub']);
		expect(played()).toEqual(['1 dub']);
	});

	it('shows the failure, with its Reload, once it gives up, and Reload gives up the same way', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		await open();
		failStream();
		await until(() => busy(), 'the busy look');
		await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
		expect(busy()).toBe(false);
		expect(reload()).not.toBeNull();
		expect(gaveUp()).toBe(true);
		expect(checkFailed()).toBe(false);
		reload()!.click();
		await until(() => busy(), 'the busy look of Reload');
		await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
		expect(busy()).toBe(false);
		expect(reload()).not.toBeNull();
		expect(evicted()).toEqual([]);
		expect(plays()).toEqual([]);
		answer();
		await fetches.settled('the settings to land');
		expect(plays()).toEqual([]);
		reload()!.click();
		await until(() => played().length > 0, 'the play');
		expect(evicted()).toEqual(['1 dub']);
		expect(played()).toEqual(['1 dub']);
	});

	it('is fetched again at once with subtitles when the episode plays with them', async () => {
		// The episode has no dub, and plays with subtitles in place of the
		// show's audio, as its address says: the audio it is fetched again
		// in is known, whatever the settings name.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4', audio: 'sub' });
		await open();
		failStream();
		await until(() => played().length > 0, 'the play');
		expect(evicted()).toEqual(['1 sub']);
		expect(played()).toEqual(['1 sub']);
		expect(gaveUp()).toBe(false);
	});

	it('is fetched again in Sub once the settings read has failed', async () => {
		await open(undefined, 'fails');
		failStream();
		await until(() => busy() || played().length > 0, 'the recovery to do something');
		answer();
		await until(() => played().length > 0, 'the play');
		expect(evicted()).toEqual(['1 sub']);
		expect(played()).toEqual(['1 sub']);
	});
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

for (const sourcesOn of [false, true]) {
	describe(`player — settings that never come are named, with the switch ${sourcesOn ? 'on' : 'off'}`, () => {
		// A press that gave up on the settings said "Couldn't check right
		// now", as a check that failed does, so a viewer read a settings
		// read that never came as the source being down. It names the
		// settings, in either state of the video sources' switch, and says
		// nothing of a check.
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

		const autoPlay = () =>
			target.querySelector<HTMLButtonElement>(
				`button[aria-label="${m.play_auto_play_aria_label()}"]`
			);
		const presses = [
			['an episode tile', () => card(3)!.click()],
			['Next', () => next()!.click()],
			['the Auto-play switch', () => autoPlay()!.click()],
			[
				'Watch together',
				async () => {
					const label = m.play_hamburger_syncplay_label();
					await until(() => moreItem(label) !== undefined, 'the Watch together item');
					moreItem(label)!.click();
				}
			]
		] as const;

		for (const [what, press] of presses) {
			it(`${what} says the settings could not load`, async () => {
				vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
				await open();
				await press();
				await vi.advanceTimersByTimeAsync(WAIT_MS + 100);
				await until(() => gaveUp(), 'the notice');
				expect(checkFailed()).toBe(false);
				expect(toastStore.items.map((t) => t.message)).toEqual([m.settings_load_failed()]);
			});
		}
	});
}
