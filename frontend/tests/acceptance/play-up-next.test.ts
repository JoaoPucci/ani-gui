// Acceptance: the player's "Up next" card at a finale.
//
// On the last episode of an entry that has finished airing, once the
// video ends, the Skip Ending pill's corner holds a card naming the
// entry that comes next in the run, in the order the setting chooses.
// Through the credits the pill behaves as on any episode. The card
// links to that entry's page and waits there: the end of the video
// plays nothing further, and the next-episode button stays within the
// entry. A playhead a moment short of the length counts as the end
// too. A seek back puts the card away, and the end brings it back. The
// card names the next entry without asking the provider anything about
// it. A fork lists the ways on; a next entry that has not aired shows
// when it airs and links nowhere. Esc dismisses the card while it has
// focus. It stays clear of the controls that hide in fullscreen, and
// under reduced motion it simply appears. On an entry outside the main
// story, the card follows the entry's own chain, on into the main story
// where the chain leads into it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { answerResponse, type OwnReading, type ScenarioInputs } from './watch-order-answers';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { availabilityAnswer, episodeAnswer, errorAnswer, sessionAnswer, wire } from '../answers';
import { watchPageFetches } from './page-fetches';
import { forgetNavigationListeners, startNavigation } from './navigation';
import { recordMotion, setReducedMotion } from './motion';
import { playerVideo, playerVideoInSlot } from './player-video';
import { m } from '../../src/lib/paraglide/messages';
import { accentFor } from '../../src/lib/design/accent';
import { numeral } from '../../src/lib/watch-order/meta';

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
// The app's steps reader, asked again after waits shortened for the
// test (the same three waits, a few milliseconds each), so a question
// that fails is given up within a case.
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(real.bounded(availabilitySteps), [5, 5, 5]) };
});

import { goto } from '$app/navigation';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import {
	__resetApiBaseForTests,
	type AiringStatus,
	type AvailabilityResponse,
	type Config,
	type CreateSessionResponse,
	type Franchise,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type LinkOutcome,
	type SkipInterval
} from '../../src/lib/api';
import { appLinkDeps } from '../../src/lib/history/link-deps';
import { StepsBook } from '../../src/lib/availability/steps-book.svelte';
import { askSteps } from '../../src/lib/availability/steps-ask';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';

const KITSU_ID = '42';
const TITLE = 'Saga: Second Arc';
const EPISODES = 12;
const LENGTH = 1420;
const OPENING = { skip_type: 'op', start_time: 60, end_time: 150 };
const ENDING = { skip_type: 'ed', start_time: 1300, end_time: 1390 };

const entry = (
	id: string,
	title: string,
	start: string | null,
	extra: Partial<{ status: string; episodes: number | null; subtype: string }> = {}
) => ({
	id,
	title,
	subtype: 'TV',
	start,
	episodes: 12,
	status: 'finished',
	poster: null,
	cover: null,
	...extra
});

// Link order: Saga → Second Arc → Final Arc, and Origins, a prequel
// story released after Second Arc, before Saga. Release order puts
// Origins straight after Second Arc.
const ORIGINS = entry('5', 'Saga: Origins', '2013-04-01', { subtype: 'OVA' });
const SAGA = entry('10', 'Saga', '2010-01-01');
const SECOND = entry(KITSU_ID, TITLE, '2012-01-01');
const FINAL = entry('50', 'Saga: Final Arc', '2014-01-01');

function franchise(over: Partial<Franchise> = {}): Franchise {
	return {
		anchor: KITSU_ID,
		name: 'Saga',
		name_from: '10',
		entries: [SAGA, SECOND, ORIGINS, FINAL],
		links: [
			['10', KITSU_ID],
			[KITSU_ID, '50'],
			['5', '10']
		],
		versions: [],
		films: [],
		sides: [],
		recaps: [],
		parents: {},
		complete: true,
		...over
	};
}

/** An event stream that never answers, keeping the URL each was opened
 *  with: a play resolves over one (`playStream`), not over `fetch`. */
type EsHandler = (ev: MessageEvent) => void;
class SilentEventSource {
	static opened: string[] = [];
	/** Each stream's own, for a case that answers one. */
	static streams: { url: string; dispatch: (name: string, data: string) => void }[] = [];
	#listeners: Record<string, EsHandler[]> = {};
	constructor(url: string) {
		SilentEventSource.opened.push(url);
		SilentEventSource.streams.push({
			url,
			dispatch: (name, data) => {
				for (const h of this.#listeners[name] ?? []) h({ data, type: name } as MessageEvent);
			}
		});
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.#listeners[name] ??= []).push(handler);
	}
	close() {}
}

/** The play streams opened since `from` (an index into `opened`). */
const playsSince = (from: number) =>
	SilentEventSource.opened.slice(from).filter((u) => u.includes('/api/play/stream'));
type GlobalLike = { EventSource?: unknown };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
/** Up next reads held open, ended when the case ends. */
const holding: Array<() => void> = [];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockClear();
	SilentEventSource.opened.length = 0;
	SilentEventSource.streams.length = 0;
	g.EventSource = SilentEventSource;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	for (const end of holding.splice(0)) end();
	target.remove();
	await setReducedMotion(false);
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
	return Array.from({ length: count }, (_, i) =>
		episodeAnswer({
			id: `ep-${i + 1}`,
			number: i + 1,
			relative_number: i + 1,
			canonical_title: `Episode ${i + 1}`,
			length: 24,
			airdate: '2019-01-01'
		})
	);
}

interface Options {
	episode?: number;
	order?: Config['watch_order'];
	autoPlayNext?: boolean;
	nativeControls?: boolean;
	skips?: { skip_type: string; start_time: number; end_time: number }[];
	/** Null: the franchise cannot be read (the Up next route fails).
	 *  Held: Kitsu is slow, and the route stays open until the page
	 *  cancels it. */
	franchise?: ReturnType<typeof franchise> | null | 'held';
	/** How many episodes the source lists and has aired: Kitsu's 12 unless set. */
	sourceEpisodes?: number;
	/** How many episodes the schedule says aired; the source's count
	 *  when not named. */
	aired?: number;
	/** Fractional extras the source lists ("12.5"). */
	extras?: string[];
	/** Held: where the episode playing goes is not answered until the
	 *  returned release is called. */
	steps?: 'held';
	/** Kitsu's subtype for the entry: none unless set. */
	subtype?: string;
	/** The episode count Kitsu gives the entry (none: null): 12 unless set. */
	kitsuEpisodes?: number | null;
	/** Holds the player's Kitsu detail of the entry until it settles. */
	detailHeld?: Promise<void>;
	autoSkipOp?: boolean;
	/** The watch history: none unless set. */
	history?: HistoryRowFixture[];
	/**
	 * The row the backend names for an id where it is not the row that
	 * recorded it (`history_claim::names`): a row whose recorded entry
	 * Kitsu deleted, named by its stored mapping or title match.
	 */
	named?: Record<string, HistoryRowFixture>;
}

type HistoryRowFixture = { id: string; title: string; ep_no: string; kitsu_id?: string };

/**
 * What the resume lookup names for each id: the row that recorded it,
 * or the one the backend names for it where that is another.
 */
function resumesOf(
	history: HistoryRowFixture[] | undefined,
	named: Record<string, HistoryRowFixture> = {}
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const r of history ?? []) if (r.kitsu_id) out[r.kitsu_id] = r.ep_no;
	for (const [id, r] of Object.entries(named)) out[id] = r.ep_no;
	return out;
}

/** What the player's Kitsu detail says about Second Arc, as the backend reads it. */
const SECOND_OWN = { status: 'finished', episodes: EPISODES };

/** Where the Up next route's answer comes from, for one read. */
interface UpNextSource {
	order: Config['watch_order'];
	/** Null: the franchise cannot be read, and the route fails. Held:
	 *  Kitsu is slow, and the route stays open until the page cancels it. */
	franchise: Franchise | null | 'held';
	history?: HistoryRowFixture[];
	named?: Record<string, HistoryRowFixture>;
	/** What the backend reads of Second Arc itself: `SECOND_OWN` unless set. */
	own?: OwnReading;
}

/**
 * The Up next route (`POST /api/watch-order/:id/up-next {today,
 * episode}`): the backend's answer recorded for the episode the page
 * asks about, the franchise and history `source(id)` describes, the
 * order setting and the player's detail of Second Arc.
 */
function upNextRoute(source: (id: string) => UpNextSource) {
	return http.post(`${API_BASE}/api/watch-order/:id/up-next`, async ({ params, request }) => {
		const id = String(params.id);
		const { episode } = (await request.json()) as { episode: number };
		const s = source(id);
		if (s.franchise === 'held')
			return new Promise<Response>((resolve) =>
				holding.push(() => resolve(new HttpResponse(null, { status: 503 })))
			);
		if (s.franchise === null) return new HttpResponse(null, { status: 503 });
		const inputs: ScenarioInputs = {
			route: 'up-next',
			id,
			order: s.order,
			franchise: s.franchise,
			// Read at each request: a scenario's history can change between reads.
			resumes: resumesOf(s.history, s.named),
			episode,
			own: s.own ?? SECOND_OWN
		};
		return answerResponse('play-up-next', inputs);
	});
}

/** The episode count Kitsu gives Second Arc in `options`. */
const kitsuCount = (options: Options) =>
	options.kitsuEpisodes === undefined ? EPISODES : options.kitsuEpisodes;

/** Opens `options.episode` of Second Arc and gives its video a length. */
async function openEpisode(options: Options = {}) {
	const fetches = watchPageFetches();
	let releaseSteps = () => {};
	if (options.steps === 'held') {
		const gate = new Promise<void>((resolve) => (releaseSteps = resolve));
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const asked = (await request.json()) as StepsAsks;
				await gate;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(asked.asks) });
			})
		);
	}
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({
				...appConfig(),
				auto_play_next: options.autoPlayNext === true,
				auto_skip_op: options.autoSkipOp === true,
				use_custom_player_controls: options.nativeControls !== true
			})
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, async () => {
			await options.detailHeld;
			return HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, EPISODES),
				subtype: options.subtype ?? null,
				episode_count: kitsuCount(options),
				status: 'finished'
			});
		}),
		upNextRoute(() => ({
			order: options.order ?? 'linked',
			franchise: options.franchise === undefined ? franchise() : options.franchise,
			history: options.history,
			named: options.named,
			own:
				options.subtype === undefined && options.kitsuEpisodes === undefined
					? undefined
					: {
							status: 'finished',
							episodes: kitsuCount(options),
							...(options.subtype ? { subtype: options.subtype } : {})
						}
		})),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: options.aired ?? options.sourceEpisodes ?? EPISODES,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(EPISODES))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: options.sourceEpisodes ?? EPISODES,
					extra_episodes: options.extras ?? [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
			HttpResponse.json<SkipInterval[]>(options.skips ?? [OPENING, ENDING])
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	setUrl(`/play/${KITSU_ID}`, {
		session: 'session-1',
		episode: String(options.episode ?? EPISODES),
		kind: 'mp4'
	});
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	if (options.detailHeld === undefined)
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	const video = playerVideo();
	Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
	video.dispatchEvent(new Event('loadedmetadata'));
	video.dispatchEvent(new Event('durationchange'));
	// The stream has started, as a real one says: the player's start
	// phase ends, and with it the start veil that holds the pill back.
	video.dispatchEvent(new Event('playing'));
	if (options.franchise !== 'held')
		await fetches.settled('the Up next read, the settings and the skip times', {
			except: (f) =>
				(options.steps === 'held' && f.path === '/api/availability/steps') ||
				(options.detailHeld !== undefined && f.path.includes('/api/kitsu/anime/'))
		});
	return { video, fetches, releaseSteps };
}

/** Moves the playhead to `at`, as playback reaching it would. */
async function playTo(video: HTMLVideoElement, at: number) {
	video.currentTime = at;
	video.dispatchEvent(new Event('timeupdate'));
	await new Promise((r) => setTimeout(r, 0));
}

/** Plays the video to its end: the playhead reaches the length and the
 *  element fires `ended`. The DOM here holds the element's own `ended`
 *  property at false; the cases that need it set it themselves. */
async function playToEnd(video: HTMLVideoElement) {
	await playTo(video, LENGTH);
	video.dispatchEvent(new Event('ended'));
	await new Promise((r) => setTimeout(r, 0));
}

const card = () => target.querySelector<HTMLElement>('.up-next');
const cardLinks = () => [...(card()?.querySelectorAll<HTMLAnchorElement>('a') ?? [])];
const skipPill = () => target.querySelector('.player-skip-btn');
const announcement = () => card()?.querySelector('[role="status"]')?.textContent ?? '';

/** Moves the page to `episode` in a new session, as a switch lands:
 *  the page attaches the session's stream, and the element, loaded
 *  afresh, starts at zero and learns its length. */
async function switchTo(video: HTMLVideoElement, episode: number, session: string) {
	setUrl(`/play/${KITSU_ID}`, { session, episode: String(episode), kind: 'mp4' });
	await until(() => (video.getAttribute('src') ?? '').includes(session), `${session} attached`);
	video.currentTime = 0;
	video.dispatchEvent(new Event('loadedmetadata'));
	video.dispatchEvent(new Event('durationchange'));
	// The stream has started, as a real one says: the player's start
	// phase ends, and with it the start veil that holds the pill back.
	video.dispatchEvent(new Event('playing'));
	video.dispatchEvent(new Event('timeupdate'));
}

/** Counts every time the card is put on the page. */
function countMounts(): { readonly count: number; stop(): void } {
	let count = 0;
	const observer = new MutationObserver((records) => {
		for (const r of records)
			for (const n of r.addedNodes)
				if (n instanceof HTMLElement && (n.matches('.up-next') || n.querySelector('.up-next')))
					count++;
	});
	observer.observe(target, { childList: true, subtree: true });
	return {
		get count() {
			return count;
		},
		stop: () => observer.disconnect()
	};
}

/** Puts `el` in fullscreen, as the browser reports it, or leaves it with null. */
function setFullscreen(el: Element | null) {
	Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => el });
	document.dispatchEvent(new Event('fullscreenchange'));
}

describe('the Up next card at a finale', () => {
	it("names the next entry once the video ends, in the Skip Ending pill's place", async () => {
		const { video } = await openEpisode();
		await playTo(video, 1000);
		expect(card()).toBeNull();
		// Through the credits the pill shows as on any episode, and the
		// card waits for the end.
		await playTo(video, 1300);
		await until(() => skipPill() !== null, 'the Skip Ending pill');
		expect(card()).toBeNull();
		await playTo(video, 1395);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(card()!.textContent).toContain(m.watchorder_upnext_eyebrow());
		expect(card()!.textContent).toContain('Saga: Final Arc');
		const links = cardLinks();
		expect(links.map((a) => a.getAttribute('href'))).toEqual(['/anime/50']);
		expect(links[0].getAttribute('aria-label')).toBe('Saga: Final Arc');
		expect(links[0].getAttribute('title')).toBe('Saga: Final Arc');
		expect(skipPill()).toBeNull();
		// It is announced once, politely, and never takes focus itself.
		await until(
			() =>
				card()!.querySelector('[role="status"]')?.textContent ===
				m.watchorder_upnext_announce({ title: 'Saga: Final Arc' }),
			'the announcement'
		);
		expect(card()!.contains(document.activeElement)).toBe(false);
	});

	it('waits at the end until the backend has said where the episode playing goes', async () => {
		// Unanswered, the step on reads closed, which says nothing of
		// whether this is the entry's last episode. (An extra no other
		// case lists makes the question one the page has not had
		// answered before, which it would draw at once.)
		const { video, releaseSteps } = await openEpisode({ steps: 'held', extras: ['5.5'] });
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		releaseSteps();
		await until(() => card() !== null, 'the card once the steps are answered');
	});

	it('stays at the end, goes on a seek back, and comes back at the end', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).not.toBeNull();
		await playTo(video, 1300);
		await until(() => card() === null, 'the card to go on a seek back into the credits');
		await playTo(video, 1395);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		await playToEnd(video);
		await until(() => card() !== null, 'the card back at the end');
	});

	it('goes as soon as a seek back starts, before the stream there has loaded', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		// The seek is under way: Chromium reports the new point on
		// `seeking`, and its `timeupdate` waits for the media there.
		video.currentTime = 600;
		video.dispatchEvent(new Event('seeking'));
		await until(() => card() === null, 'the card to go as the seek starts');
	});

	it('shows when the stream stops a moment short of its length without ending', async () => {
		const { video } = await openEpisode();
		// A precaution: where a stream has less media than the length it
		// declared, the playhead can stop just short of it, and the
		// element would never say it has ended.
		await playTo(video, LENGTH - 2);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		await playTo(video, LENGTH - 0.3);
		await until(() => card() !== null, 'the card at the stalled end');
	});

	it('shows when the element says it has ended, with a length it never learned', async () => {
		const { video } = await openEpisode();
		// The length is unknown, so the playhead alone decides nothing:
		// only the element's own end can bring the card.
		Object.defineProperty(video, 'duration', { configurable: true, get: () => Number.NaN });
		video.dispatchEvent(new Event('durationchange'));
		await playTo(video, 1300);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		video.dispatchEvent(new Event('ended'));
		await until(() => card() !== null, 'the card on the ended event');
	});

	it("reads the element's ended state as it plays, and leaves it on a seek back", async () => {
		const { video } = await openEpisode();
		let ended = false;
		Object.defineProperty(video, 'ended', { configurable: true, get: () => ended });
		Object.defineProperty(video, 'duration', { configurable: true, get: () => Number.NaN });
		video.dispatchEvent(new Event('durationchange'));
		ended = true;
		await playTo(video, 1400);
		await until(() => card() !== null, 'the card from the ended state');
		ended = false;
		await playTo(video, 600);
		await until(() => card() === null, 'the card to go on a seek back');
	});

	it("drops the last episode's end with its stream on a switch", async () => {
		const { video } = await openEpisode({ episode: 11 });
		Object.defineProperty(video, 'duration', { configurable: true, get: () => Number.NaN });
		video.dispatchEvent(new Event('durationchange'));
		await playTo(video, 1400);
		video.dispatchEvent(new Event('ended'));
		await new Promise((r) => setTimeout(r, 0));
		const mounts = countMounts();
		try {
			setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '12', kind: 'mp4' });
			await until(
				() => (video.getAttribute('src') ?? '').includes('session-2'),
				'session-2 attached'
			);
			await new Promise((r) => setTimeout(r, 100));
			expect(mounts.count).toBe(0);
		} finally {
			mounts.stop();
		}
	});

	it('shows in the frame fullscreen the player controls use', async () => {
		const { video } = await openEpisode();
		const frame = target.querySelector('section.player-frame')!;
		try {
			setFullscreen(frame);
			await playToEnd(video);
			await until(() => card() !== null, 'the card in fullscreen');
			expect(frame.contains(card())).toBe(true);
		} finally {
			setFullscreen(null);
		}
	});

	it('names the next entry without asking the provider about it', async () => {
		const { video, fetches } = await openEpisode();
		const sentBefore = fetches.sent.length;
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await fetches.settled('anything the card set off');
		// The page asks the backend about Second Arc's episode alone
		// (`up-next`), and nothing about Final Arc.
		const asked = fetches.sent.filter(
			(f) =>
				f.path.includes('/50') ||
				JSON.stringify(f.body).includes('Final Arc') ||
				JSON.stringify(f.body).includes('"50"')
		);
		expect(asked).toEqual([]);
		const after = fetches.sent.slice(sentBefore);
		expect(after.filter((f) => /^\/api\/(availability|play|kitsu\/search)/.test(f.path))).toEqual(
			[]
		);
	});

	it('plays nothing further at the end, even with auto-play on', async () => {
		const { video, fetches } = await openEpisode({ autoPlayNext: true });
		await playTo(video, 1395);
		const before = fetches.sent.length;
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await fetches.settled('anything the end set off');
		expect(fetches.sent.slice(before).filter((f) => f.path.startsWith('/api/play'))).toEqual([]);
		expect(playsSince(streamsBefore)).toEqual([]);
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
		expect(card()).not.toBeNull();
	});

	it('leaves the next-episode button within the entry', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		const next = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		);
		expect(next).not.toBeNull();
		expect(next!.disabled).toBe(true);
	});

	it('is dismissed by Esc while it has focus, for the rest of the episode', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		const link = cardLinks()[0];
		link.focus();
		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await until(() => card() === null, 'the card to be dismissed');
		// Back into the credits and to the end again: still dismissed.
		await playTo(video, 1320);
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
	});

	it('is dismissed by its own button', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		card()!
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.watchorder_upnext_dismiss()}"]`)!
			.click();
		await until(() => card() === null, 'the card to be dismissed');
	});

	it("shows no card before the entry's last episode, where the pill shows as before", async () => {
		const { video } = await openEpisode({ episode: 11 });
		await playTo(video, 1300);
		await until(() => skipPill() !== null, 'the Skip Ending pill');
		expect(card()).toBeNull();
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
	});

	it('without skip times, shows at the end, not in the last minutes', async () => {
		const { video } = await openEpisode({ skips: [] });
		await playTo(video, LENGTH - 60);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		await playToEnd(video);
		await until(() => card() !== null, 'the card at the end');
	});

	it('follows the order setting', async () => {
		const { video } = await openEpisode({ order: 'released' });
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(cardLinks().map((a) => a.getAttribute('href'))).toEqual(['/anime/5']);
		expect(card()!.textContent).toContain('Saga: Origins');
	});

	it('lists the ways on at a fork', async () => {
		const SPIN = entry('60', 'Saga: Other Path', '2015-01-01');
		const { video } = await openEpisode({
			franchise: franchise({
				entries: [SAGA, SECOND, FINAL, SPIN],
				links: [
					['10', KITSU_ID],
					[KITSU_ID, '50'],
					[KITSU_ID, '60']
				]
			})
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(card()!.textContent).toContain(m.watchorder_upnext_choices());
		expect(cardLinks().map((a) => a.getAttribute('href'))).toEqual(['/anime/50', '/anime/60']);
	});

	it('shows a next entry that has not aired with its date, and links nowhere', async () => {
		const LATER = entry('50', 'Saga: Final Arc', '2099-01-01', { episodes: null });
		const { video } = await openEpisode({
			franchise: franchise({ entries: [SAGA, SECOND, LATER] })
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(card()!.textContent).toContain(m.watchorder_upnext_coming());
		expect(card()!.textContent).toContain('Saga: Final Arc');
		expect(card()!.textContent).toContain('2099');
		expect(cardLinks()).toEqual([]);
	});

	it('shows no card where the franchise cannot be read, and the pill shows as before', async () => {
		const { video } = await openEpisode({ franchise: null });
		await playTo(video, 1300);
		await until(() => skipPill() !== null, 'the Skip Ending pill');
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
	});

	it('shows no card where the franchise was read only in part, and the pill shows as before', async () => {
		const { video } = await openEpisode({ franchise: franchise({ complete: false }) });
		await playTo(video, 1300);
		await until(() => skipPill() !== null, 'the Skip Ending pill');
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
	});

	it("gives the next entry's meta line the viewer's progress in it", async () => {
		const { video } = await openEpisode({
			history: [{ id: 'listing:saga-final', title: 'Saga Final Arc', ep_no: '3', kitsu_id: '50' }]
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await until(
			() => (card()!.textContent ?? '').includes(m.watchorder_meta_progress_open({ episode: 3 })),
			'the progress'
		);
	});

	it("follows a link's rows: the next entry's progress is read again once a link answers", async () => {
		// A link answered while the player is on screen (made from its
		// guessed-match slip, or elsewhere just before) can move a history
		// row onto the next entry.
		const history: HistoryRowFixture[] = [];
		server.use(
			http.post(`${API_BASE}/api/history/link`, () =>
				HttpResponse.json<LinkOutcome>({ kitsu_id: '50', linked: [] })
			)
		);
		const { video } = await openEpisode({ history });
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(card()!.textContent ?? '').not.toContain(
			m.watchorder_meta_progress_open({ episode: 3 })
		);
		history.push({ id: 'listing:saga-final', title: 'Saga Final Arc', ep_no: '3', kitsu_id: '50' });
		await appLinkDeps().link('listing:saga-final', ['listing:saga-final'], '50');
		await until(
			() => (card()?.textContent ?? '').includes(m.watchorder_meta_progress_open({ episode: 3 })),
			"the linked row's progress"
		);
	});

	it("gives the next entry a row's progress when Kitsu deleted the entry the row recorded", async () => {
		// The row recorded entry 4, which Kitsu has since deleted; the
		// backend names it for Final Arc (50), the entry its Continue
		// Watching card was matched to, as the resume lookup does.
		const ROW = { id: 'listing:saga-final', title: 'Saga Final Arc', ep_no: '3', kitsu_id: '4' };
		const { video } = await openEpisode({ history: [ROW], named: { '50': ROW } });
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await until(
			() => (card()!.textContent ?? '').includes(m.watchorder_meta_progress_open({ episode: 3 })),
			"the replacement's progress"
		);
	});

	// Second Arc outside the main story (Saga → Final Arc), on a chain of
	// its own after Saga.
	const FILM = entry('60', 'Saga: The Movie', '2013-01-01', { subtype: 'movie' });

	it("names the next title of the entry's own chain, not the main story's", async () => {
		const { video } = await openEpisode({
			franchise: franchise({
				entries: [SAGA, FINAL],
				links: [['10', '50']],
				chain: {
					entries: [SAGA, SECOND, FILM],
					links: [
						['10', KITSU_ID],
						[KITSU_ID, '60']
					],
					seams: ['10']
				}
			})
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(cardLinks().map((a) => a.getAttribute('href'))).toEqual(['/anime/60']);
		expect(card()!.textContent).not.toContain('Saga: Final Arc');
	});

	it('offers the whole franchise at the end of a chain that leads nowhere', async () => {
		const { video } = await openEpisode({
			franchise: franchise({
				entries: [SAGA, FINAL],
				links: [['10', '50']],
				chain: {
					entries: [SAGA, SECOND],
					links: [['10', KITSU_ID]],
					seams: ['10']
				}
			})
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(card()!.textContent).toContain(m.watchorder_upnext_franchise_key());
		expect(card()!.textContent).toContain('Saga');
		const links = cardLinks();
		expect(links.map((a) => a.getAttribute('href'))).toEqual([`/anime/${KITSU_ID}/franchise`]);
		expect(links[0].getAttribute('aria-label')).toBe(
			m.watchorder_upnext_franchise_label({ name: 'Saga' })
		);
		// The accent is the franchise's front entry's, as on its page.
		expect(card()!.style.getPropertyValue('--accent')).toBe(accentFor('10'));
		// No title has a poster: blank frames, the front one counting
		// the titles the franchise page lists.
		expect(card()!.querySelectorAll('img')).toHaveLength(0);
		expect(card()!.querySelector('[data-testid="fan-count"]')?.textContent).toBe(numeral(2));
		await until(
			() =>
				card()!.querySelector('[role="status"]')?.textContent ===
				m.watchorder_upnext_franchise_announce({ name: 'Saga' }),
			'the announcement'
		);
	});

	it('goes on into the main story where the chain leads into it', async () => {
		const { video } = await openEpisode({
			franchise: franchise({
				entries: [SAGA, FINAL],
				links: [['10', '50']],
				chain: {
					entries: [SECOND, FINAL],
					links: [[KITSU_ID, '50']],
					seams: ['50']
				}
			})
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(cardLinks().map((a) => a.getAttribute('href'))).toEqual(['/anime/50']);
	});

	it('shows no card at the end of the run', async () => {
		const { video } = await openEpisode({
			franchise: franchise({
				links: [
					['10', KITSU_ID],
					['5', '10']
				],
				entries: [SAGA, SECOND, ORIGINS]
			})
		});
		await playTo(video, 1300);
		await until(() => skipPill() !== null, 'the Skip Ending pill');
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
	});

	it("shows with the browser's own controls too", async () => {
		const { video } = await openEpisode({ nativeControls: true });
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
	});

	it('stays when the frame is fullscreen and its controls hide', async () => {
		// Still playing at the very end (a playhead a moment short of the
		// length counts as the end): the only time controls hide while
		// the card shows, since the player reads an ended video as paused.
		const { video } = await openEpisode();
		Object.defineProperty(video, 'paused', { configurable: true, get: () => false });
		video.dispatchEvent(new Event('play'));
		video.dispatchEvent(new Event('playing'));
		await playTo(video, LENGTH);
		await until(() => card() !== null, 'the card');
		const frame = target.querySelector('section.player-frame')!;
		try {
			setFullscreen(frame);
			await until(() => frame.classList.contains('fs-controls-hidden'), 'the controls to hide');
			expect(card()).not.toBeNull();
			expect(card()!.closest('.player-controls')).toBeNull();
		} finally {
			setFullscreen(null);
		}
	});

	it('is not put on the page while only the video is fullscreen', async () => {
		const { video } = await openEpisode();
		try {
			setFullscreen(video);
			await playToEnd(video);
			await new Promise((r) => setTimeout(r, 50));
			expect(card()).toBeNull();
		} finally {
			setFullscreen(null);
		}
		await until(() => card() !== null, 'the card once the video leaves fullscreen');
	});

	it.each([
		['appears without moving under reduced motion', true],
		['settles in, as the skip pill does, with motion on', false]
	] as const)('%s', async (_name, reduced) => {
		await setReducedMotion(reduced);
		const motion = recordMotion();
		try {
			const { video } = await openEpisode();
			await playToEnd(video);
			await until(() => card() !== null, 'the card');
			// A transition starts on the next frame.
			await new Promise((r) => setTimeout(r, 100));
			const moved = motion.animations.filter((a) => a.includes('up-next'));
			if (reduced) expect(moved).toEqual([]);
			else expect(moved.length).toBeGreaterThan(0);
		} finally {
			motion.stop();
		}
	});

	it("waits for the last episode the player reaches when the source lists more than Kitsu's count", async () => {
		const { video } = await openEpisode({ sourceEpisodes: 13 });
		await playTo(video, 1300);
		await until(() => skipPill() !== null, 'the Skip Ending pill');
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		const next = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		);
		expect(next!.disabled).toBe(false);
	});

	it('shows at the end of a film the source lists more episodes of, where the player takes no step', async () => {
		// The player treats a film as a single video: it draws no
		// Previous or Next and takes no step at the end, whatever the
		// counts say. The card is then all that leads on.
		const { video } = await openEpisode({ subtype: 'movie', sourceEpisodes: 13 });
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
	});

	it("shows at a film's end while where the episode goes is still unanswered", async () => {
		// A film takes no step whatever the answer says, so its end is
		// the entry's without it: the card does not wait for the steps
		// question, as a series' last episode does. (An extra no other
		// case lists makes the question one the page has not had
		// answered before.)
		const { video, releaseSteps } = await openEpisode({
			subtype: 'movie',
			sourceEpisodes: 13,
			steps: 'held',
			extras: ['0.5']
		});
		await playToEnd(video);
		await until(() => card() !== null, 'the card, the steps still held');
		releaseSteps();
	});

	// A film is one video: its end is the entry's, though Kitsu counts
	// it as three episodes, or gives it no count at all.
	for (const episodes of [3, null]) {
		it(`shows at the end of a film Kitsu counts as ${episodes ?? 'nothing'}, the source as one`, async () => {
			const { video } = await openEpisode({
				subtype: 'movie',
				kitsuEpisodes: episodes,
				episode: 1,
				sourceEpisodes: 1
			});
			await playToEnd(video);
			await until(() => card() !== null, 'the card');
		});
	}

	it('shows at the end of a film Kitsu and the source both count as three, and plays nothing further', async () => {
		// Its finale is its end, and the player takes no step from it:
		// the card leads on, and auto-play starts no episode 2.
		const { video, fetches } = await openEpisode({
			subtype: 'movie',
			kitsuEpisodes: 3,
			episode: 1,
			sourceEpisodes: 3,
			autoPlayNext: true
		});
		const before = fetches.sent.length;
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await fetches.settled('anything the end set off');
		expect(fetches.sent.slice(before).filter((f) => f.path.startsWith('/api/play'))).toEqual([]);
		expect(playsSince(streamsBefore)).toEqual([]);
		// A switch holds the player busy, a cached stream or not.
		expect(target.querySelector('section.player-frame.player-busy')).toBeNull();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it("waits for the details before it shows at a series' finale", async () => {
		// Before the details are in, the page knows no count: the step
		// reads as open, and a page that cannot yet tell a single video
		// from a series does not read the unknown as an end.
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		try {
			const { video } = await openEpisode({ detailHeld: held });
			await playToEnd(video);
			await new Promise((r) => setTimeout(r, 50));
			expect(card(), 'no card before the details').toBeNull();
		} finally {
			release();
		}
		await until(() => card() !== null, 'the card once the details are in');
	});

	it('shows on the episode past the count once nothing in the entry follows', async () => {
		const { video } = await openEpisode({ sourceEpisodes: 13, episode: 13 });
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
	});

	it('does not flash on a finale opened from the previous episode’s end', async () => {
		const { video } = await openEpisode({ episode: 11 });
		await playToEnd(video);
		const mounts = countMounts();
		try {
			await switchTo(video, 12, 'session-2');
			await new Promise((r) => setTimeout(r, 100));
			expect(mounts.count).toBe(0);
		} finally {
			mounts.stop();
		}
		// The finale's own end brings it.
		await playToEnd(video);
		await until(() => card() !== null, 'the card at the finale’s end');
	});

	it('waits for the resume hold, even at the end', async () => {
		const { video } = await openEpisode();
		// A point kept to resume from, as playback leaves one.
		await playTo(video, 1000);
		video.dispatchEvent(new Event('pause'));
		await switchTo(video, 12, 'session-2');
		const frame = target.querySelector('section.player-frame')!;
		await until(() => frame.getAttribute('aria-busy') === 'true', 'the resume hold');
		// The playhead reads the end while the hold is still on.
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		// The resume lands at its point, and playback goes on to the end.
		await playTo(video, 1000);
		video.dispatchEvent(new Event('seeked'));
		video.dispatchEvent(new Event('playing'));
		await until(() => frame.getAttribute('aria-busy') !== 'true', 'the resume to land');
		await playToEnd(video);
		await until(() => card() !== null, 'the card once the hold is over');
	});

	it('comes back when the episode is played again after a dismissal', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		card()!
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.watchorder_upnext_dismiss()}"]`)!
			.click();
		await until(() => card() === null, 'the card to be dismissed');
		await switchTo(video, 11, 'session-2');
		// A fresh start, not a resume: the resume hold keeps the card
		// back until playback is under way again.
		window.localStorage.clear();
		await switchTo(video, 12, 'session-3');
		await playToEnd(video);
		await until(() => card() !== null, 'the card on the new viewing');
	});

	it('is announced once per viewing, not again on its way back', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		const said = m.watchorder_upnext_announce({ title: 'Saga: Final Arc' });
		await until(() => announcement() === said, 'the announcement');
		await playTo(video, 600);
		await until(() => card() === null, 'the card to go');
		await playToEnd(video);
		await until(() => card() !== null, 'the card again');
		await new Promise((r) => setTimeout(r, 50));
		expect(announcement()).toBe('');
	});

	it('gives focus back where it came from when Esc dismisses it', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		const before = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		)!;
		before.disabled = false;
		before.focus();
		cardLinks()[0].focus();
		cardLinks()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await until(() => card() === null, 'the card to be dismissed');
		expect(document.activeElement).toBe(before);
	});

	it('shows on an extra after the last episode, which has no skip times to ask for', async () => {
		const { video, fetches } = await openEpisode({ episode: 12.5, extras: ['12.5'] });
		expect(fetches.sent.some((f) => f.path.startsWith('/api/aniskip/'))).toBe(false);
		await playTo(video, LENGTH - 60);
		await new Promise((r) => setTimeout(r, 50));
		expect(card()).toBeNull();
		await playToEnd(video);
		await until(() => card() !== null, 'the card at the extra’s end');
	});

	it('leaves focus alone when the close button is clicked with the mouse', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		const control = target.querySelector<HTMLButtonElement>('.player-controls button')!;
		control.focus();
		const close = card()!.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.watchorder_upnext_dismiss()}"]`
		)!;
		close.focus();
		close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
		await until(() => card() === null, 'the card to be dismissed');
		expect(target.querySelector('.player-controls')!.contains(document.activeElement)).toBe(false);
	});

	it('stays dismissed, and unannounced, when the same episode is opened again by a recovery', async () => {
		const { video } = await openEpisode();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		card()!
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.watchorder_upnext_dismiss()}"]`)!
			.click();
		await until(() => card() === null, 'the card to be dismissed');
		await switchTo(video, 12, 'session-2');
		// A recovery resumes where playback was: let that land.
		video.dispatchEvent(new Event('seeked'));
		video.dispatchEvent(new Event('playing'));
		const frame = target.querySelector('section.player-frame')!;
		await until(() => frame.getAttribute('aria-busy') !== 'true', 'the resume to land');
		await playToEnd(video);
		await new Promise((r) => setTimeout(r, 50));
		expect(frame.classList.contains('player-resuming')).toBe(false);
		expect(card()).toBeNull();
	});

	it("asks for the next episode's skip times with that episode's own length", async () => {
		const { video, fetches } = await openEpisode({ episode: 11 });
		const before = fetches.sent.length;
		Object.defineProperty(video, 'duration', { configurable: true, get: () => 1500 });
		await switchTo(video, 12, 'session-2');
		await fetches.settled('the skip times for episode 12');
		const asked = fetches.sent
			.slice(before)
			.filter((f) => f.path.startsWith(`/api/aniskip/${KITSU_ID}/12`));
		expect(asked.map((f) => f.query.get('episode_length'))).toEqual(['1500']);
	});

	it("does not carry the last episode's skip times into the next before its own arrive", async () => {
		const { video } = await openEpisode({
			episode: 11,
			autoSkipOp: true,
			skips: [{ skip_type: 'op', start_time: 0, end_time: 90 }]
		});
		await playTo(video, 600);
		// Episode 12 opens with no opening, and its stream has not
		// learned its length yet.
		server.use(
			http.get(`${API_BASE}/api/aniskip/:id/12`, () => HttpResponse.json<SkipInterval[]>([]))
		);
		Object.defineProperty(video, 'duration', { configurable: true, get: () => Number.NaN });
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '12', kind: 'mp4' });
		await until(
			() => (video.getAttribute('src') ?? '').includes('session-2'),
			'session-2 attached'
		);
		// The new stream starts at zero and has not learned its length.
		video.currentTime = 0;
		video.dispatchEvent(new Event('timeupdate'));
		await new Promise((r) => setTimeout(r, 50));
		expect(video.currentTime).toBe(0);
		expect(skipPill()).toBeNull();
	});

	it("asks for an episode's skip times again on coming back to it before the next one learned its length", async () => {
		const { video, fetches } = await openEpisode({ episode: 11 });
		await playTo(video, 62);
		await until(() => skipPill() !== null, 'the Skip Intro pill on episode 11');
		// Episode 12 opens, and leaves before its stream learns its length.
		Object.defineProperty(video, 'duration', { configurable: true, get: () => Number.NaN });
		await switchTo(video, 12, 'session-2');
		await new Promise((r) => setTimeout(r, 20));
		// Back on episode 11, whose length its stream then learns.
		Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
		await switchTo(video, 11, 'session-3');
		await fetches.settled('the skip times for episode 11 again');
		// The episode resumes where it was left: let that land.
		video.dispatchEvent(new Event('seeked'));
		video.dispatchEvent(new Event('playing'));
		await playTo(video, 62);
		await until(() => skipPill() !== null, 'the Skip Intro pill on episode 11 again');
	});

	it("keeps an episode's skip times when an earlier request for them fails late", async () => {
		const { video } = await openEpisode({ episode: 10 });
		// Episode 11's first request is held, and fails once released; its
		// second answers.
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = 0;
		server.use(
			http.get(`${API_BASE}/api/aniskip/${KITSU_ID}/11`, async () => {
				asked++;
				if (asked === 1) {
					await held;
					return new HttpResponse(null, { status: 503 });
				}
				return HttpResponse.json<SkipInterval[]>([OPENING, ENDING]);
			})
		);
		await switchTo(video, 11, 'session-2');
		await until(() => asked === 1, "episode 11's first request");
		// Episode 12 opens and is left before its stream learns its length.
		Object.defineProperty(video, 'duration', { configurable: true, get: () => Number.NaN });
		await switchTo(video, 12, 'session-3');
		await new Promise((r) => setTimeout(r, 20));
		Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
		await switchTo(video, 11, 'session-4');
		await until(() => asked === 2, "episode 11's second request");
		video.dispatchEvent(new Event('seeked'));
		video.dispatchEvent(new Event('playing'));
		await playTo(video, 62);
		await until(() => skipPill() !== null, 'the Skip Intro pill from the second answer');
		release();
		await new Promise((r) => setTimeout(r, 50));
		await playTo(video, 63);
		expect(skipPill()).not.toBeNull();
	});
});

/** A show of 24 episodes the player was opened on before its id moved. */
const OPENED_ON = { id: '9001', title: 'Long Saga', episodes: 24 };

/**
 * Opens Long Saga's episode 12, then moves the page's id to Second
 * Arc's finale (episode 12 of 12). The route mounts a new page for
 * another show (`routes/play/[id]/+layout.svelte`); this drives the page
 * itself through the id change its guard still covers: the page keeps
 * the detail and availability it read at mount, Long Saga's, while the
 * Up next card is read again for Second Arc (whose detail the backend
 * reads for itself).
 */
async function openMovedToAnotherShow(options: { autoPlayNext?: boolean } = {}) {
	const fetches = watchPageFetches();
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({
				...appConfig(),
				auto_play_next: options.autoPlayNext === true,
				use_custom_player_controls: true
			})
		),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
			params.id === OPENED_ON.id
				? HttpResponse.json<KitsuAnimeRef>({
						...kitsuRef(OPENED_ON.id, OPENED_ON.title, OPENED_ON.episodes),
						status: 'finished'
					})
				: HttpResponse.json<KitsuAnimeRef>({
						...kitsuRef(KITSU_ID, TITLE, EPISODES),
						status: 'finished'
					})
		),
		// Long Saga's franchise cannot be read; Second Arc's is the Saga run.
		upNextRoute((id) => ({
			order: 'linked',
			franchise: id === KITSU_ID ? franchise() : null
		})),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: OPENED_ON.episodes,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(OPENED_ON.episodes))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: OPENED_ON.episodes,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
			HttpResponse.json<SkipInterval[]>([OPENING, ENDING])
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	setParams({ id: OPENED_ON.id });
	setUrl(`/play/${OPENED_ON.id}`, { session: 'session-1', episode: '12', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	await until(() => (target.textContent ?? '').includes(OPENED_ON.title), 'the first show');
	const video = playerVideo();
	Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
	await fetches.settled('the first show');
	setParams({ id: KITSU_ID });
	await switchTo(video, EPISODES, 'session-2');
	await fetches.settled('the Up next read of the show the page moved to');
	return { video, fetches };
}

describe('the Up next card on a player whose id moves to another show', () => {
	it('shows at the finale, though the show it opened on has more episodes', async () => {
		const { video } = await openMovedToAnotherShow();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		expect(cardLinks().map((a) => a.getAttribute('href'))).toEqual(['/anime/50']);
	});

	it('plays nothing further at the end, even with auto-play on', async () => {
		const { video, fetches } = await openMovedToAnotherShow({ autoPlayNext: true });
		await playTo(video, 1395);
		const before = fetches.sent.length;
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		await fetches.settled('anything the end set off');
		expect(fetches.sent.slice(before).filter((f) => f.path.startsWith('/api/play'))).toEqual([]);
		expect(playsSince(streamsBefore)).toEqual([]);
		expect(card()).not.toBeNull();
	});

	it('leaves the next-episode button closed at the finale', async () => {
		const { video } = await openMovedToAnotherShow();
		await playToEnd(video);
		await until(() => card() !== null, 'the card');
		const next = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		);
		expect(next!.disabled).toBe(true);
	});
});

describe("the Up next card's read", () => {
	it('is cancelled when the player goes, so a slow franchise walk holds no connection', async () => {
		const { fetches } = await openEpisode({ franchise: 'held' });
		const upNextRead = (f: { path: string }) => f.path === `/api/watch-order/${KITSU_ID}/up-next`;
		await until(() => fetches.sent.some(upNextRead), 'the Up next read');
		unmount(app!);
		app = null;
		await until(() => fetches.failed.some(upNextRead), 'the Up next read cancelled', 2000);
	});
});

// Auto-play at an episode's end waits for where the episode playing
// goes when the backend has not said yet. A viewer who leaves the
// player meanwhile, or a page that goes, must not have the next
// episode started when the answer lands.
/** The plays the viewer's own steps started since `from`, without the
 *  warms of the episode next. */
const switchesSince = (from: number) => playsSince(from).filter((u) => !u.includes('prefetch=1'));

describe('watch route — auto-play waiting for where the episode goes', () => {
	beforeEach(() => forgetNavigationListeners());

	it('starts nothing once a navigation away started during the wait', async () => {
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['2.5']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		startNavigation();
		releaseSteps();
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore)).toEqual([]);
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('starts nothing once the page went during the wait', async () => {
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['3.5']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		unmount(app!);
		app = null;
		releaseSteps();
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore)).toEqual([]);
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('starts nothing once the viewer started another episode during the wait', async () => {
		// Auto-play waits; the viewer picks episode 2 from the list
		// meanwhile, and that switch fails. Auto-play's answer landing
		// after is passed over by the viewer's later choice: the player
		// stays on the failure, rather than going on to episode 6.
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['5.25']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		const pick = () => target.querySelector<HTMLButtonElement>('li[data-ep-num="2"] button');
		await until(() => pick() !== null && !pick()!.disabled, "episode 2's card");
		pick()!.click();
		const picked = () =>
			SilentEventSource.streams.find(
				(s) =>
					s.url.includes('/api/play/stream') &&
					s.url.includes('episode=2') &&
					!s.url.includes('prefetch=1')
			);
		await until(() => picked() !== undefined, "the picked episode's stream");
		picked()!.dispatch(
			'error',
			JSON.stringify({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await until(() => pick() !== null && !pick()!.disabled, 'the failed switch to settle');
		releaseSteps();
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore).filter((u) => u.includes('episode=6'))).toEqual([]);
	});

	it('starts nothing once the viewer sought back into the episode during the wait', async () => {
		// Auto-play waits at the end; the viewer seeks back into the
		// episode, watching it again. Its answer landing after finds the
		// episode no longer at its end: episode 6 does not start.
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['5.125']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		video.currentTime = 600;
		video.dispatchEvent(new Event('seeking'));
		await new Promise((r) => setTimeout(r, 0));
		releaseSteps();
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore)).toEqual([]);
	});

	it('starts nothing once the viewer played the episode again from its end during the wait', async () => {
		// Playing an ended episode again seeks it to its start.
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['5.375']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		video.currentTime = 0;
		video.dispatchEvent(new Event('seeking'));
		await new Promise((r) => setTimeout(r, 0));
		releaseSteps();
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore)).toEqual([]);
	});

	it('goes on once the answer lands while the episode stays at its end, through what the element reports there', async () => {
		// The element keeps its ended state at its end, and says so on
		// every report after `ended`: the step still goes on.
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['5.625']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		Object.defineProperty(video, 'ended', { configurable: true, get: () => true });
		video.dispatchEvent(new Event('timeupdate'));
		await new Promise((r) => setTimeout(r, 0));
		releaseSteps();
		await until(
			() => switchesSince(streamsBefore).some((u) => u.includes('episode=6')),
			'the next episode asked for'
		);
	});

	it('starts nothing once the viewer asked about a held-back episode during the wait', async () => {
		// Auto-play waits at episode 7's end; the viewer clicks episode
		// 10, aired but past what the source has, which asks again and
		// finds it still held back. Auto-play's answer landing after is
		// passed over by that click: episode 8 does not start.
		const { video, fetches, releaseSteps } = await openEpisode({
			episode: 7,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['7.75'],
			sourceEpisodes: 8,
			aired: EPISODES
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		const held = () => target.querySelector<HTMLButtonElement>('li[data-ep-num="10"] button');
		await until(() => held() !== null && !held()!.disabled, "episode 10's card");
		const recheck = () =>
			fetches.read.filter((f) => f.method === 'POST' && f.path === '/api/availability').length;
		const before = recheck();
		held()!.click();
		await until(() => recheck() > before, 'the check asked again');
		await until(() => !held()!.disabled, 'the check to settle');
		releaseSteps();
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore).filter((u) => u.includes('episode=8'))).toEqual([]);
	});

	it('goes on to the next episode once the answer lands while the viewer stays', async () => {
		const { video, releaseSteps } = await openEpisode({
			episode: 5,
			autoPlayNext: true,
			franchise: null,
			steps: 'held',
			extras: ['4.5']
		});
		const streamsBefore = SilentEventSource.opened.length;
		await playToEnd(video);
		releaseSteps();
		await until(() => switchesSince(streamsBefore).length > 0, 'the next episode asked for');
	});
});

// A step the viewer takes once where the episode goes could not be
// asked asks again, and waits for the answer. The episode ending
// meanwhile is no choice of the viewer's: whether auto-play then goes
// on or not, the step the viewer took is the one taken once the answer
// lands. (A press made while the question is out waits for its answer
// too; these cases take the path of a question that failed.)
describe('watch route — a step the viewer took waiting as the episode ends', () => {
	const stepButton = (label: string) =>
		target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
	const prevButton = () => stepButton(m.play_episode_nav_previous_aria_label());
	const nextButton = () => stepButton(m.play_episode_nav_next_aria_label());
	const enabled = (b: HTMLButtonElement | null) => b !== null && !b.disabled;

	/** Opens episode `from` (5 unless said) and steps to `to` (6 unless
	 *  said) with the button that goes there, where the backend fails
	 *  every question until the player gives up asking from `to`, and
	 *  then holds every question until the returned release is called:
	 *  the buttons name no episode and take a press, which asks again
	 *  and waits. */
	async function onAnswerOut(options: {
		autoPlayNext: boolean;
		extra: string;
		from?: number;
		to?: number;
	}) {
		const from = options.from ?? 5;
		const to = options.to ?? 6;
		const { video } = await openEpisode({
			episode: from,
			autoPlayNext: options.autoPlayNext,
			franchise: null,
			extras: [options.extra]
		});
		const toward = to > from ? nextButton : prevButton;
		await until(() => enabled(toward()), 'the button toward the episode stepped to');
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const backend = { failing: true };
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const asked = (await request.json()) as StepsAsks;
				if (backend.failing) return errorAnswer(500);
				await gate;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(asked.asks) });
			})
		);
		const streamsBefore = SilentEventSource.opened.length;
		toward()!.click();
		// The switch's stream answers with the session of the episode
		// stepped to, and the page lands on it.
		const stepped = () =>
			SilentEventSource.streams
				.slice(streamsBefore)
				.find(
					(s) =>
						s.url.includes('/api/play/stream') &&
						s.url.includes(`episode=${to}`) &&
						!s.url.includes('prefetch=1')
				);
		await until(() => stepped() !== undefined, 'the stepped-to episode’s stream');
		stepped()!.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${to}`,
					media_url: `${API_BASE}/s/session-${to}/file.mp4`,
					media_kind: 'mp4'
				})
			)
		);
		await switchTo(video, to, `session-${to}`);
		// Given up: the buttons name nothing, say they could not check,
		// and take a press, which asks again and waits.
		const unchecked = (b: HTMLButtonElement | null) =>
			b?.getAttribute('title') === m.detail_ep_recheck_failed();
		await until(
			() =>
				enabled(prevButton()) &&
				enabled(nextButton()) &&
				unchecked(prevButton()) &&
				unchecked(nextButton()),
			'the buttons to take a press'
		);
		backend.failing = false;
		return { video, release };
	}

	it('takes the step once the answer lands, though the episode ended with auto-play off', async () => {
		const { video, release } = await onAnswerOut({ autoPlayNext: false, extra: '6.25' });
		const streamsBefore = SilentEventSource.opened.length;
		nextButton()!.click();
		await playToEnd(video);
		release();
		await until(
			() => switchesSince(streamsBefore).some((u) => u.includes('episode=7')),
			'episode 7 asked for'
		);
	});

	it("takes the step back, not auto-play's, though the episode ended with auto-play on", async () => {
		const { video, release } = await onAnswerOut({ autoPlayNext: true, extra: '6.5' });
		const streamsBefore = SilentEventSource.opened.length;
		prevButton()!.click();
		await playToEnd(video);
		release();
		await until(
			() => switchesSince(streamsBefore).some((u) => u.includes('episode=5')),
			'episode 5 asked for'
		);
		await new Promise((r) => setTimeout(r, 100));
		expect(switchesSince(streamsBefore).filter((u) => u.includes('episode=7'))).toEqual([]);
	});

	it('starts nothing at the end once the viewer took a step back that does not go anywhere', async () => {
		// Stepped back from 2 to 1, where the question could not be asked:
		// the step back takes a press. The viewer takes it while the
		// answer from 1 is out, and the episode ends with auto-play on.
		// The answer has nowhere before 1, so the viewer's step does
		// nothing, and auto-play does not go on over it.
		const { video, release } = await onAnswerOut({
			autoPlayNext: true,
			extra: '1.5',
			from: 2,
			to: 1
		});
		const streamsBefore = SilentEventSource.opened.length;
		prevButton()!.click();
		await playToEnd(video);
		release();
		// The answer from 1 is drawn: the step back is closed.
		await until(() => prevButton()?.disabled === true, 'the answer from episode 1 drawn');
		await new Promise((r) => setTimeout(r, 150));
		expect(switchesSince(streamsBefore)).toEqual([]);
	});
});

// The steps buttons name where the viewer goes from the episode
// playing. A switch to another episode names the new one's at once, as
// the player always did, rather than the last episode's until the
// backend answers for the new one.
describe('watch route — the steps buttons across a switch', () => {
	const nextButton = () =>
		target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		);

	it('name the episode opened on at once when its opener asked for them', async () => {
		// What the page that opened the player asks before it opens it:
		// the player's own first question, with nothing yet known of the
		// show's count or extras.
		const opener = new StepsBook(askSteps);
		opener.update({ player: { cap: null, extras: [], playing: 7 } });
		await opener.settled();
		const { releaseSteps } = await openEpisode({ episode: 7, franchise: null, steps: 'held' });
		expect(nextButton()?.textContent ?? '').toContain(
			m.play_episode_nav_next_label({ episode: '8' })
		);
		releaseSteps();
	});

	it('name the episode switched to’s steps as it lands', async () => {
		// An extra no other case here lists, so no answer kept from
		// another case is the one found.
		const asked: StepsAsk[] = [];
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				asked.push(...body.asks);
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		);
		const { video } = await openEpisode({ episode: 5, franchise: null, extras: ['2.75'] });
		await until(
			() =>
				(nextButton()?.textContent ?? '').includes(m.play_episode_nav_next_label({ episode: '6' })),
			'the Next button naming episode 6'
		);
		nextButton()!.click();
		// The switch asks where the player goes from 6 as it starts, and
		// the answer lands while the play resolves.
		const fromSix = () => asked.find((a) => a.playing === 6);
		await until(() => fromSix() !== undefined, 'the question from episode 6');
		await until(
			() => new StepsBook(askSteps).drawAnswered('player', fromSix()!) !== undefined,
			'the answer from episode 6'
		);
		// From here on the backend answers no new question.
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, () => new Promise<Response>(() => {}))
		);
		await switchTo(video, 6, 'session-6');
		await tick();
		expect(nextButton()?.textContent ?? '').toContain(
			m.play_episode_nav_next_label({ episode: '7' })
		);
	});
});

describe('watch route — the questions about where the player goes', () => {
	it('are asked again by themselves once the first has failed for good, and the buttons come back', async () => {
		// The backend is out of reach for the player's first question and
		// every wait it is asked again after, then comes back. The steps
		// name no episode and say they could not check (a press asks
		// again, play-steps-failed.test.ts); the player also asks again by
		// itself, and the buttons name where they go once it answers.
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		try {
			let asked = 0;
			let down = true;
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					asked += 1;
					if (down) return new HttpResponse(null, { status: 503 });
					return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
				})
			);
			// An episode no other case here opens, and an extra none lists:
			// answers are kept for the session, and a kept one is drawn
			// without asking.
			await openEpisode({ episode: 8, extras: ['8.875'], franchise: null });
			// Past the waits each question is asked again after (a few
			// seconds in all, the longest four), until none has been
			// asked for longer than that: every one failed.
			let quiet = 0;
			for (let seen = asked, i = 0; quiet < 4_500 && i < 400; i++) {
				await vi.advanceTimersByTimeAsync(250);
				quiet = asked === seen ? quiet + 250 : 0;
				seen = asked;
			}
			expect(asked).toBeGreaterThanOrEqual(4);
			const next = () =>
				target.querySelector<HTMLButtonElement>(
					`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
				);
			const named = () =>
				(next()?.textContent ?? '').includes(m.play_episode_nav_next_label({ episode: '9' }));
			expect(next()?.querySelector('.ep-btn-label')).toBeNull();
			expect(next()?.title).toBe(m.detail_ep_recheck_failed());
			down = false;
			for (let i = 0; i < 60 && !named(); i++) await vi.advanceTimersByTimeAsync(5_000);
			expect(next()?.disabled).toBe(false);
			expect(named()).toBe(true);
			expect(next()?.title).toBe(m.play_episode_nav_next_aria_label());
		} finally {
			vi.useRealTimers();
		}
	});

	it('are asked no more once the player went', async () => {
		let asked = 0;
		let firstAt: number | undefined;
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, () => {
				asked += 1;
				firstAt ??= Date.now();
				return new HttpResponse(null, { status: 503 });
			})
		);
		// An extra no other case here lists: answers are kept for the
		// session, and a kept one is not asked again.
		await openEpisode({ episode: 9, extras: ['9.25'], franchise: null });
		await until(() => asked > 0, 'the first question');
		unmount(app!);
		app = null;
		const atLeave = asked;
		// Left while the second wait (1.25 s after the first failure) is
		// still running, so a question asked after it would be seen.
		expect(Date.now() - firstAt!).toBeLessThan(1250);
		// Past the first two waits before a question is asked again.
		await new Promise((r) => setTimeout(r, 1400));
		expect(asked).toBe(atLeave);
	});
});
