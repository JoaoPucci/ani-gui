// Acceptance: a file that holds two episodes, as Gintama's first does
// (episodes 1 and 2 in one 48-minute file).
//
// With the video sources switched on, the backend knows such a file
// once it has played, and says so: the play's answer names how far its
// file goes (`covers_to`), and the steps route answers across it. The
// player then steps past the file on Next and auto-play, finishing the
// file asks the backend to record its last episode, and a Continue
// card whose row stands inside the file opens the file where that
// episode begins. With the switch off the backend says none of it, and
// every one of these flows is the released one: on from 1 is 2, and
// Continue goes back to the episode left part-way.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { landAt, landOnErrorAt, openPlayerAt } from './navigation';
import { appConfig, homeHandlers, kitsuRef } from './home-handlers';
import { availabilityAnswer, episodeAnswer, sessionAnswer, wire } from '../answers';
import { playerVideo, playerVideoInSlot } from './player-video';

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

// An hls.js engine for a play served as HLS, which attaches and loads
// as told and says nothing back: the start veil's cases read the page's
// own seeks. A play served as an mp4 never builds one.
vi.mock('hls.js', () => {
	class FakeHls {
		static Events = {
			ERROR: 'hlsError',
			FRAG_LOADED: 'hlsFragLoaded',
			MANIFEST_LOADING: 'hlsManifestLoading',
			MANIFEST_PARSED: 'hlsManifestParsed'
		};
		static isSupported() {
			return true;
		}
		levels: unknown[] = [];
		startLevel = -1;
		loadLevel = -1;
		nextLevel = -1;
		currentLevel = -1;
		autoLevelEnabled = true;
		subtitleTracks: unknown[] = [];
		allSubtitleTracks: unknown[] = [];
		subtitleTrack = -1;
		subtitleDisplay = true;
		media: HTMLMediaElement | null = null;
		loadSource() {}
		attachMedia(media: HTMLMediaElement) {
			this.media = media;
		}
		on() {}
		startLoad() {}
		stopLoad() {}
		destroy() {}
	}
	return { default: FakeHls };
});

import { goto } from '$app/navigation';
import HomePage from '../../src/routes/+page.svelte';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import {
	__resetApiBaseForTests,
	type AniErrorPayload,
	type AiringStatus,
	type AvailabilityResponse,
	type Config,
	type CreateSessionResponse,
	type HistoryNumber,
	type HistoryRowByKitsu,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type PlayFinished,
	type SkipInterval
} from '../../src/lib/api';
import { fakeStep } from '../../src/test/steps-fake';
import { factsSeen, sourcesAsked } from '../../src/lib/availability/steps-facts';
import { m } from '../../src/lib/paraglide/messages';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import {
	clearPosition,
	readKept,
	readPosition,
	savePosition
} from '../../src/lib/play/watch-position';
import { rememberChoice } from '../../src/lib/versions/version-choice';
import { recoveryResume } from '../../src/lib/play/resume-after-recovery';
import { rememberServedCopy, servedCopy } from '../../src/lib/versions/served-copy';
import { get } from 'svelte/store';
import { breadcrumb } from '../../src/lib/breadcrumb';
import { externalOpenLabel } from '../../src/lib/play/external-label';
import { saveStartLook } from '../../src/lib/play/start-look';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { episodeNumeral } from '../../src/lib/play/start-veil';
import { __resetGuessSettlesForTests, noteGuessSettle } from '../../src/lib/play/guess-session';
import { accountStore } from '../../src/lib/account/store.svelte';
import type { GuessSettle } from '../../src/lib/api';
import type { ListEntry } from '../../src/lib/account/types';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';
import { __resetFileEndsForTests } from '../../src/lib/play/settled-finish';

const KITSU_ID = '1';
const SHOW = 'Gintama';
const EPISODES = 12;
/** The joined file: 47.8 minutes, episode 2 beginning at 24. */
const LENGTH = 2868;
const SPLIT = 1440;

/** An event stream that never answers on its own, keeping each one
 *  opened: a play resolves over one (`playStream`). */
type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {}
	dispatch(name: string, data: string) {
		const ev = { data, type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

/**
 * Where the backend sends a viewer of show 1, whose first file holds
 * episodes 1 and 2, with the switch on (offer/steps_joined.rs): past
 * the file from it, and from the extra 1.5 beside it, and a place kept
 * inside it opened where 2 begins. Past any other file its play said
 * goes further than its episode, too. Asks about any other show, or with
 * the switch off, are the plain steps, and so are asks naming a copy
 * other than the numbered one, whose files and holes the sources do
 * not keep.
 */
function joinedStep(ask: StepsAsk, on: boolean): Steps {
	const plain = fakeStep(ask);
	if (!on || ask.kitsu_id !== KITSU_ID) return plain;
	if (ask.version != null && ask.version !== 'standard') return plain;
	const out: Steps = { ...plain };
	if (ask.playing === 1 && out.around) {
		// Next goes past the file playing only as far as its play said
		// (`covers` 2). A play that said nothing steps on as without
		// joins, onto 2, which every source notes it has nothing at: a
		// plain hole closes it. A file found holding 1 alone (`covers` 1)
		// is the source's that lists 2 apart, so 2 is no hole.
		if (ask.covers === 2) out.around = { ...out.around, next: { episode: 3, open: true } };
		else if (ask.covers == null) out.around = { ...out.around, next: { episode: 2, open: false } };
	}
	// Any other file its play said goes past its episode (a video of 5
	// and 6) is stepped past too, as the backend steps past the file
	// playing.
	if (ask.playing != null && ask.playing !== 1 && ask.covers != null && out.around) {
		if (ask.covers > ask.playing) {
			const after = ask.covers + 1;
			out.around = {
				...out.around,
				next: { episode: after, open: ask.cap == null || ask.cap >= after }
			};
		}
	}
	// From the extra 1.5, a file of its own, a step onto 2 would land
	// inside the file: Next and auto-play go past it, to 3, and so does
	// Continue after the extra finished. A show that ends at 2 has
	// nothing past the file: Next names 3, closed, and Continue plays
	// the extra again.
	const past = ask.cap == null || ask.cap >= 3;
	if (ask.playing === 1.5 && out.around) {
		out.around = { ...out.around, next: { episode: 3, open: past } };
	}
	if (ask.last_watched === 1.5 && !ask.left_part_way) {
		return { ...out, resume: { episode: past ? 3 : 1.5 } };
	}
	if (ask.last_watched === 2 && ask.left_part_way) {
		return { ...out, resume: { episode: 1 }, resume_at: SPLIT };
	}
	return out;
}

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
/** The window's bridge before a case switched the sources on. */
let bridge: FlagsBridge['aniGui'] | null = null;

/** A window launched with the video sources on, for what the player
 *  kept in one. */
const SOURCES_ON = { aniGui: { flags: { video_sources: true } } };

/** The window launched with the video sources on, as a backend
 *  answering with the switch on was; `afterEach` puts it back. */
function launchWithSources(): void {
	if (bridge !== null) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
}

/** A navigation to the player that settles only once the case calls
 *  `land`, landing as `at` says; `land` is set once it was asked. */
function heldNavigation(at: (href: string) => void) {
	const held = { land: null as (() => void) | null };
	const open = (href: string) =>
		new Promise<void>((r) => {
			held.land = () => {
				at(href);
				r();
			};
		});
	return { held, open };
}

/** Where a navigation to the player settles, for a play whose player
 *  never opened on it: somewhere else, a later navigation having
 *  overtaken it; SvelteKit's error page at the player's URL; or the
 *  player's URL with no play page rendered for the session. */
const UNOPENED: [string, (href: string) => void][] = [
	['a later navigation overtook the one to the player', () => landAt('/elsewhere')],
	['the player route failed and its error page shows', (href) => landOnErrorAt(href)],
	['no play page rendered for the session', (href) => landAt(href)]
];

/** Lets requests the page might still send reach the mock server, so a
 *  case that expects none can say so. */
const quiet = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
};

function stepsRoute(on: boolean, asked: StepsAsk[]) {
	return http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
		const body = (await request.json()) as StepsAsks;
		asked.push(...body.asks);
		return HttpResponse.json<{ steps: Steps[] }>({
			steps: body.asks.map((a) => joinedStep(a, on))
		});
	});
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockClear();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
	delete g.EventSource;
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

function kitsuEpisodes(): KitsuEpisode[] {
	return Array.from({ length: EPISODES }, (_, i) =>
		episodeAnswer({
			id: `ep-${i + 1}`,
			number: i + 1,
			relative_number: i + 1,
			canonical_title: `Episode ${i + 1}`,
			length: 24,
			airdate: '2006-04-04'
		})
	);
}

/** The play streams opened for episode `episode`. */
const playsOf = (episode: number) =>
	FakeEventSource.instances.filter(
		(s) =>
			s.url.includes('/api/play/stream') &&
			new URL(s.url).searchParams.get('episode') === String(episode)
	);

describe('the player across a file that holds two episodes', () => {
	/** Opens episode 1 of show 1 (`episode`, another), as a play whose
	 *  answer said its file goes to `covers` (none with the switch off),
	 *  with auto-play on, served as an mp4 (`kind`, as HLS). */
	async function openEpisodeOne(
		covers: number | null,
		{
			episode = 1,
			kind = 'mp4' as 'mp4' | 'hls',
			detail = true,
			split = null as number | null,
			on = covers !== null,
			copy = null as string | null,
			chose = undefined as string | undefined,
			started = true,
			oneCard = false,
			extras = [] as string[],
			guessRow = null as string | null,
			unverified = false,
			autoPlay = true,
			finishedHeld = null as Promise<void> | null
		} = {}
	) {
		const finished: Record<string, unknown>[] = [];
		const marked: Record<string, unknown>[] = [];
		const asked: StepsAsk[] = [];
		server.use(
			stepsRoute(on, asked),
			http.get(`${API_BASE}/api/settings`, () =>
				HttpResponse.json<Config>({ ...appConfig(), auto_play_next: autoPlay })
			),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				detail
					? HttpResponse.json<KitsuAnimeRef>({
							...kitsuRef(KITSU_ID, SHOW, EPISODES),
							status: 'finished'
						})
					: new HttpResponse(null, { status: 503 })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: EPISODES,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes())
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					oneCard
						? // The sources' offer, listing the file as one card.
							({
								...availabilityAnswer({ available: true, episode_count: EPISODES }),
								known_upto: EPISODES,
								also_playable: [],
								withheld: [],
								joined: [{ first: 1, last: 2, secs: LENGTH }],
								pending: false,
								revision: 'r1'
							} as AvailabilityResponse)
						: availabilityAnswer({
								available: true,
								episode_count: EPISODES,
								extra_episodes: extras
							})
				)
			),
			http.post(
				`${API_BASE}/api/watch-order/:id/up-next`,
				() => new HttpResponse(null, { status: 503 })
			),
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				marked.push((await request.json()) as Record<string, unknown>);
				return new HttpResponse(null, { status: 204 });
			}),
			http.post(`${API_BASE}/api/play/finished`, async ({ request }) => {
				finished.push((await request.json()) as Record<string, unknown>);
				// A finish whose answer the case holds on its way.
				if (finishedHeld) await finishedHeld;
				return HttpResponse.json<PlayFinished>({ marked: 2 });
			}),
			http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
			http.get(`${API_BASE}/api/download/default-dir`, () =>
				HttpResponse.json<string | null>('/dl')
			)
		);
		const query: Record<string, string> = {
			session: 'session-1',
			episode: String(episode),
			kind
		};
		if (covers !== null) query.covers = String(covers);
		if (split !== null) query.split = String(split);
		// A guessed Continue card's session, as Home opens it.
		if (guessRow !== null) Object.assign(query, { guess: '1', row: guessRow });
		// A session whose episode it could not verify, as the page opening
		// the player carries it ($lib/play/play-url).
		if (unverified) query.unverified = '1';
		// The copy the session says served, as the page opening the
		// player carries it ($lib/play/play-url).
		if (copy !== null) query.copy = copy;
		// The copy chosen when the play was asked, as the page opening
		// the player carries it.
		if (chose !== undefined) query.chose = chose;
		// The player keeps the copy served only in a launch with the
		// sources on.
		if (on) launchWithSources();
		setUrl(`/play/${KITSU_ID}`, query);
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		if (detail) await until(() => (target.textContent ?? '').includes(SHOW), 'the show detail');
		const video = playerVideo();
		Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
		video.dispatchEvent(new Event('loadedmetadata'));
		video.dispatchEvent(new Event('durationchange'));
		// Not started: the start veil stays up.
		if (started) video.dispatchEvent(new Event('playing'));
		await until(() => asked.some((a) => a.playing === episode), 'where the episode playing goes');
		return { video, finished, asked, marked };
	}

	async function playToEnd(video: HTMLVideoElement) {
		video.currentTime = LENGTH;
		video.dispatchEvent(new Event('timeupdate'));
		video.dispatchEvent(new Event('ended'));
		await new Promise((r) => setTimeout(r, 0));
	}

	it('with the switch on, auto-play goes past the file and finishing it records its last episode', async () => {
		// A place kept in 2, as Continue keeps one beside the file's.
		savePosition(KITSU_ID, 2, 300, SPLIT);
		const { video, finished, asked } = await openEpisodeOne(2);
		const ask = asked.find((a) => a.playing === 1);
		expect(ask).toMatchObject({ kitsu_id: KITSU_ID, mode: 'sub', covers: 2 });
		await playToEnd(video);
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
		await until(() => finished.length > 0, 'the finished file told');
		expect(finished[0]).toMatchObject({ episode: '1', kitsu_id: KITSU_ID, mode: 'sub' });
		// Watched through, 2 is left part-way no more.
		expect(readPosition(KITSU_ID, 2)).toBeNull();
	});

	/** Connects AniList, and answers the progress writes it is sent. */
	function trackerWrites() {
		const writes: { provider: string; body: Record<string, unknown> }[] = [];
		server.use(
			http.post(`${API_BASE}/api/account/update/:provider`, async ({ request, params }) => {
				writes.push({
					provider: String(params.provider),
					body: (await request.json()) as Record<string, unknown>
				});
				return HttpResponse.json<ListEntry | null>(null);
			})
		);
		accountStore.setConnected('anilist', {
			access_token: 'anilist-bearer',
			refresh_token: null,
			expires_at_epoch_s: 4_000_000_000,
			user_id: 'user-1',
			username: 'tester',
			avatar_url: null
		});
		return writes;
	}

	/** Opens episode 1 of the file in a session (a guessed card's, with
	 *  `guessRow`, whose play answered `settle`), plays it to its end,
	 *  and answers what the trackers were told. */
	async function finishTold({
		guessRow = null as string | null,
		settle = null as GuessSettle | null,
		unverified = false
	} = {}) {
		const writes = trackerWrites();
		// The settle the play that opened the session answered, as the
		// renderer notes it ($lib/play/guess-session).
		if (settle) noteGuessSettle({ session_id: 'session-1', guess_settle: settle });
		// The finished file's answer sent back to the page: a tracker
		// write, if any, follows it.
		let answered = false;
		const onAnswered = ({ request }: { request: Request }) => {
			if (new URL(request.url).pathname.endsWith('/api/play/finished')) answered = true;
		};
		server.events.on('response:mocked', onAnswered);
		try {
			const { video, finished } = await openEpisodeOne(2, { guessRow, unverified });
			await playToEnd(video);
			await until(() => answered, 'the finished file answered');
			expect(finished[0]).toMatchObject({ episode: '1', covers: 2 });
			if (guessRow !== null) expect(finished[0]).toMatchObject({ guess_row: guessRow });
		} finally {
			server.events.removeListener('response:mocked', onAnswered);
		}
		return writes;
	}

	/** Longer than a write takes once the finished file answered (the
	 *  cases that see one), so a write that would follow is seen. */
	const writeWindow = () => new Promise((r) => setTimeout(r, 300));

	describe("with the switch on, a guessed card's session finishing the file", () => {
		const ROW = 'listing:gintama-1';

		/** Finishes the file in a guessed card's session whose play
		 *  answered `settle`. */
		const finishGuessed = (settle: GuessSettle | null) => finishTold({ guessRow: ROW, settle });

		afterEach(() => {
			accountStore.setDisconnected('anilist');
			__resetGuessSettlesForTests();
			__resetFileEndsForTests();
		});

		it('tells the trackers the last episode the file holds once its guess settled', async () => {
			const writes = await finishGuessed({ state: 'settled' });
			await until(() => writes.length > 0, 'the tracker written');
			expect(writes[0]).toMatchObject({
				provider: 'anilist',
				body: { kitsu_id: KITSU_ID, progress: 2 }
			});
		});

		it('tells the trackers nothing while its guess is unsettled', async () => {
			const writes = await finishGuessed({ state: 'ask' });
			await writeWindow();
			expect(writes).toEqual([]);
		});

		describe('a guess that settles only after the file ended, auto-play staying on it', () => {
			const TICKET = 7;

			/** Opens episode 1 of the file in a guessed card's session whose
			 *  guess is still settling, with auto-play off, and plays it to
			 *  its end. The settle's read ends, landed, once the case calls
			 *  `settle`; the finished file answers once it calls `answer`,
			 *  or at once without `held`. */
			async function endBeforeSettle({ held = false } = {}) {
				const writes = trackerWrites();
				let land!: () => void;
				const read = new Promise<boolean>((r) => (land = () => r(true)));
				let answer: () => void = () => {};
				const finishedHeld = held ? new Promise<void>((r) => (answer = r)) : null;
				server.use(
					http.post(`${API_BASE}/api/refills/wait`, async () =>
						HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: await read }])
					),
					http.post(
						`${API_BASE}/api/refills/release`,
						() => new HttpResponse(null, { status: 204 })
					),
					// What is known once the read landed settles the guess.
					http.post(`${API_BASE}/api/play/guess-settle`, () =>
						HttpResponse.json<GuessSettle>({ state: 'settled' })
					)
				);
				noteGuessSettle({
					session_id: 'session-1',
					guess_settle: { state: 'settling', ticket: TICKET }
				});
				const opened = await openEpisodeOne(2, { guessRow: ROW, autoPlay: false, finishedHeld });
				await playToEnd(opened.video);
				await until(() => opened.finished.length > 0, 'the finished file asked');
				return { ...opened, writes, settle: land, answer };
			}

			it("tells the trackers the file's last episode, not the first it started on", async () => {
				const { writes, finished, marked, settle } = await endBeforeSettle();
				// Unsettled as the file ended: its finish told the trackers
				// nothing.
				await writeWindow();
				expect(writes).toEqual([]);
				settle();
				await until(() => writes.length > 0, 'the tracker written');
				await writeWindow();
				expect(writes.map((w) => w.body)).toEqual([{ kitsu_id: KITSU_ID, progress: 2 }]);
				// The file's end is recorded again as the settled session's,
				// and its first episode is not recorded over it.
				expect(finished).toHaveLength(2);
				// As the show, with its Kitsu id on the card's row, as the
				// settle's record of the play would have been.
				expect(finished[1]).toMatchObject({
					episode: '1',
					guess_row: ROW,
					kitsu_id: KITSU_ID,
					covers: 2
				});
				expect(marked).toEqual([]);
			});

			it("tells the trackers the file's last episode when the settle lands while the end's answer is on its way", async () => {
				const { writes, marked, settle, answer } = await endBeforeSettle({ held: true });
				try {
					settle();
					// The settle's record waits for the end's answer.
					await writeWindow();
					expect(writes).toEqual([]);
					expect(marked).toEqual([]);
				} finally {
					answer();
				}
				await until(() => writes.length > 0, 'the tracker written');
				await writeWindow();
				expect(writes.map((w) => w.body)).toEqual([{ kitsu_id: KITSU_ID, progress: 2 }]);
				expect(marked).toEqual([]);
			});

			it("tells the trackers the file's last episode in a player opened on the session again before the end answered", async () => {
				const { writes, finished, marked, settle, answer } = await endBeforeSettle({ held: true });
				try {
					settle();
					await writeWindow();
					// The viewer leaves the player and comes back to the session
					// while the end's answer is still on its way.
					if (app) unmount(app);
					app = mount(PlayPage, { target });
					await until(() => (target.textContent ?? '').includes(SHOW), 'the show detail');
					await writeWindow();
					expect(writes).toEqual([]);
				} finally {
					answer();
				}
				await until(() => writes.length > 0, 'the tracker written');
				await writeWindow();
				expect(writes.map((w) => w.body)).toEqual([{ kitsu_id: KITSU_ID, progress: 2 }]);
				expect(finished).toHaveLength(2);
				expect(finished[1]).toMatchObject({ guess_row: ROW, kitsu_id: KITSU_ID, covers: 2 });
				expect(marked).toEqual([]);
			});

			it("records nothing once the player is left while the end's answer is on its way, and the file's last episode once it opens on the session again", async () => {
				const { writes, finished, marked, settle, answer } = await endBeforeSettle({ held: true });
				try {
					settle();
					await writeWindow();
				} finally {
					// The viewer leaves the player, and the end answers after.
					if (app) unmount(app);
					app = null;
					answer();
				}
				await writeWindow();
				expect(finished).toHaveLength(1);
				expect(writes).toEqual([]);
				expect(marked).toEqual([]);
				// The settle's record is still due: the player opened on the
				// session again makes it, once what is known still settles
				// the guess.
				app = mount(PlayPage, { target });
				await until(() => writes.length > 0, 'the tracker written');
				await writeWindow();
				expect(writes.map((w) => w.body)).toEqual([{ kitsu_id: KITSU_ID, progress: 2 }]);
				expect(finished).toHaveLength(2);
				// As the show, with its Kitsu id on the card's row, as the
				// settle's record of the play would have been.
				expect(finished[1]).toMatchObject({
					episode: '1',
					guess_row: ROW,
					kitsu_id: KITSU_ID,
					covers: 2
				});
				expect(marked).toEqual([]);
			});
		});
	});

	describe('with the switch on, finishing the file of an episode its session could not verify', () => {
		afterEach(() => {
			accountStore.setDisconnected('anilist');
			__resetGuessSettlesForTests();
		});

		it('tells the trackers the last episode the file holds when the episode is verified', async () => {
			const writes = await finishTold();
			await until(() => writes.length > 0, 'the tracker written');
			expect(writes[0]).toMatchObject({ body: { kitsu_id: KITSU_ID, progress: 2 } });
		});

		it('tells the trackers nothing in a session no guess opened', async () => {
			// A row past Kitsu's count that may be an extra the provider
			// appended: the play's own record wrote no tracker for it.
			const writes = await finishTold({ unverified: true });
			await writeWindow();
			expect(writes).toEqual([]);
		});

		it("tells the trackers nothing in a guessed card's session whose guess settled", async () => {
			const writes = await finishTold({
				guessRow: 'listing:gintama-1',
				settle: { state: 'settled' },
				unverified: true
			});
			await writeWindow();
			expect(writes).toEqual([]);
		});
	});

	it('with the switch on, a place rewound into 2 after the file reached its end is kept under 2', async () => {
		// The last minutes reached record 2 watched; the viewer goes back
		// six minutes into 2 and leaves. Continue reads 2's place. The
		// steps answer an earlier case kept for this player is dropped, as
		// a backend saying the sources changed drops it, so this one asks.
		factsSeen('rewound-before');
		factsSeen('rewound');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		video.currentTime = LENGTH - 60;
		video.dispatchEvent(new Event('pause'));
		video.currentTime = SPLIT + 360;
		video.dispatchEvent(new Event('pause'));
		expect(readPosition(KITSU_ID, 2)).toBe(360);
	});

	/** Every place the player names what plays: the top bar and the
	 *  episode's own title beside it, the episode buttons' current one,
	 *  the strip's cards marked playing, the window's title and the
	 *  breadcrumb's last step. */
	const named = () => ({
		bar: target.querySelector('.np-ep')?.textContent?.trim(),
		barTitle: target.querySelector('.np-ep-title')?.textContent?.trim() ?? null,
		nav: target.querySelector('.ep-current-btn span')?.textContent?.trim(),
		strip: Array.from(target.querySelectorAll('.ep-card-current')).map((c) =>
			c.closest('li')?.getAttribute('data-ep-num')
		),
		title: document.title,
		trail: get(breadcrumb).at(-1)?.label
	});
	/** The player naming the episode `n` alone: its own title (Kitsu's)
	 *  follows it in the window's title. */
	const namingOne = (n: number) => {
		const episode = String(n);
		return {
			bar: m.play_now_playing_episode_label({ episode }),
			barTitle: `Episode ${episode}`,
			nav: m.play_episode_nav_current_label({ episode }),
			strip: [episode],
			title: `${m.play_head_title_episode_prefix({ episode })} · Episode ${episode} · ${SHOW} · ani-gui`,
			trail: m.play_head_title_episode_prefix({ episode })
		};
	};
	/** The player naming the video of 1 and 2 as one, whose cards the
	 *  strip draws apart (`strip`), or as one card. */
	const namingUnit = (strip: string[] = ['1', '2']) => ({
		bar: m.play_now_playing_episodes_label({ range: '1–2' }),
		// No one episode's title: the video is named for both.
		barTitle: null,
		nav: m.play_episode_nav_current_label({ episode: '1–2' }),
		strip,
		title: `${m.play_head_title_episode_prefix({ episode: '1–2' })} · ${SHOW} · ani-gui`,
		trail: m.play_head_title_episode_prefix({ episode: '1–2' })
	});
	const names = (expected: ReturnType<typeof named>, what: string) =>
		until(
			() => JSON.stringify(named()) === JSON.stringify(expected),
			`${what}: ${JSON.stringify(named())}`
		);
	const moveTo = (video: HTMLVideoElement, seconds: number, event: 'timeupdate' | 'seeking') => {
		video.currentTime = seconds;
		video.dispatchEvent(new Event(event));
	};
	const settle = () => new Promise((r) => setTimeout(r, 20));
	/** Drops the steps answer an earlier case kept for this player, as a
	 *  backend saying the sources changed drops it, so this one asks. */
	const freshSteps = (name: string) => {
		factsSeen(`${name}-before`);
		factsSeen(name);
	};
	const card = (n: number) =>
		target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button.ep-card`);
	/** Plays asked, and navigations, so far. */
	const asks = () => FakeEventSource.instances.length + vi.mocked(goto).mock.calls.length;
	const previousButton = () =>
		target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_previous_aria_label()}"]`
		);
	const nextButton = () =>
		target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		);
	/** The start veil's card: its numeral, its title and its caption. */
	const veilCard = () => {
		const veil = target.querySelector('.start-veil');
		return {
			numeral: veil?.querySelector('.numeral')?.textContent?.trim(),
			title: veil?.querySelector('.card-title')?.textContent?.trim(),
			caption: veil?.querySelector('.card-caption')?.textContent?.trim()
		};
	};

	// The maintainer's call (2026-12-16): with the switch on, a video that
	// holds two episodes is one unit. It is named "Episodes 1–2" wherever
	// playback is in it, and nothing in it moves within the video.
	for (const [where, at] of [
		['at its start', 0],
		['before where 2 begins', SPLIT - 30],
		['past where 2 begins', SPLIT + 30],
		['after a seek back from past it', 60]
	] as const) {
		it(`with the switch on, names the video of 1 and 2 as one, "Episodes 1–2", ${where}`, async () => {
			freshSteps(`unit-names-${at}`);
			const { video } = await openEpisodeOne(2, { split: SPLIT });
			if (at === 60) moveTo(video, SPLIT + 30, 'seeking');
			moveTo(video, at, 'seeking');
			moveTo(video, at, 'timeupdate');
			await names(namingUnit(), 'the video named as one');
			await settle();
			expect(named()).toEqual(namingUnit());
		});
	}

	it('with the switch on, a video whose split is not known is named as one too', async () => {
		freshSteps('unit-names-unknown');
		const { video } = await openEpisodeOne(2);
		await names(namingUnit(), 'the video named as one');
		moveTo(video, SPLIT + 600, 'timeupdate');
		await settle();
		expect(named()).toEqual(namingUnit());
	});

	it('with the switch on, a file its play found holding 1 alone is named 1', async () => {
		freshSteps('unit-names-alone');
		await openEpisodeOne(1);
		await names(namingOne(1), 'episode 1 named');
	});

	it('with the switch off, the file played is named for its own episode throughout', async () => {
		freshSteps('named-off');
		// With the switch off a play says nothing of what its file holds.
		const { video } = await openEpisodeOne(null);
		await names(namingOne(1), 'episode 1 named');
		moveTo(video, SPLIT + 600, 'timeupdate');
		await settle();
		expect(named()).toEqual(namingOne(1));
	});

	it('with the switch on, a video the strip draws as one card has that card marked playing', async () => {
		freshSteps('unit-names-one-card');
		const { video } = await openEpisodeOne(2, { split: SPLIT, oneCard: true });
		await names(namingUnit(['1']), 'the video named as one');
		expect(card(1)!.textContent).toContain(m.play_episode_card_num({ episode: '1–2' }));
		moveTo(video, SPLIT + 30, 'timeupdate');
		await settle();
		expect(named()).toEqual(namingUnit(['1']));
	});

	it('with the switch on, the start veil of a stream on its way to a place in 2 names the video as one, and resumes at the time in it', async () => {
		freshSteps('unit-veil');
		// The card look names the episode; the still look only the time.
		saveStartLook(window.localStorage, 'card');
		savePosition(KITSU_ID, 1, SPLIT + 300, LENGTH, undefined, null, { last: 2, split: SPLIT });
		await openEpisodeOne(2, { split: SPLIT, started: false });
		const expected = {
			numeral: '01–02',
			title: m.playstart_episodes({ range: '1–2' }),
			// The time in the video, unsplit: 29:00, not 5:00 into 2.
			caption: m.playstart_resuming({ time: '29:00' })
		};
		await until(
			() => JSON.stringify(veilCard()) === JSON.stringify(expected),
			`the veil naming the video and its time: ${JSON.stringify(veilCard())}`
		);
	});

	it('with the switch off, the start veil of a point the length forgets loads the episode from its start, with no time to resume at', async () => {
		freshSteps('named-veil-forgotten-off');
		saveStartLook(window.localStorage, 'card');
		// Kept 30 s before the end, while the length was not known.
		savePosition(KITSU_ID, 1, LENGTH - 30, Number.NaN);
		const { video } = await openEpisodeOne(null, { started: false, kind: 'hls' });
		await until(() => video.currentTime === 0 && veilCard().numeral !== undefined, 'the veil');
		await settle();
		expect(veilCard()).toEqual({
			numeral: episodeNumeral(1),
			title: 'Episode 1',
			caption: m.playstart_starting({ n: '1' })
		});
	});

	it('with the switch off, the start veil of a point less than a second in loads the episode, with no time that would read 0:00', async () => {
		freshSteps('veil-first-second');
		saveStartLook(window.localStorage, 'card');
		// A point a switch to a picked show carries is kept exactly.
		recoveryResume.carry(KITSU_ID, 1, 0.4);
		await openEpisodeOne(null, { started: false });
		const expected = {
			numeral: episodeNumeral(1),
			title: 'Episode 1',
			caption: m.playstart_starting({ n: '1' })
		};
		await until(
			() => JSON.stringify(veilCard()) === JSON.stringify(expected),
			`the veil loading the episode: ${JSON.stringify(veilCard())}`
		);
	});

	it("with the switch on, the start veil of a point the video's end forgets loads the video from its start, with no time to resume at", async () => {
		freshSteps('unit-veil-forgotten');
		saveStartLook(window.localStorage, 'card');
		// Kept 30 s before the file's end, while its length was not known:
		// the length, once in, forgets it.
		savePosition(KITSU_ID, 1, LENGTH - 30, Number.NaN, undefined, null, {
			last: 2,
			split: SPLIT
		});
		// Served as HLS, the engine starts at the point: forgotten, the
		// stream is sought back to the start, the veil up until it lands.
		const { video } = await openEpisodeOne(2, { split: SPLIT, started: false, kind: 'hls' });
		await until(() => video.currentTime === 0 && veilCard().numeral !== undefined, 'the veil');
		await settle();
		expect(veilCard()).toEqual({
			numeral: '01–02',
			title: m.playstart_episodes({ range: '1–2' }),
			caption: m.playstart_starting_range({ range: '1–2' })
		});
	});

	for (const [where, at] of [
		['before where 2 begins', 60],
		['past where 2 begins', SPLIT + 30]
	] as const) {
		it(`with the switch on, a press on the card of 1 or 2 ${where} does nothing: both are the video playing`, async () => {
			freshSteps(`unit-cards-${at}`);
			const { video } = await openEpisodeOne(2, { split: SPLIT });
			await until(() => card(1) !== null && card(2) !== null, 'the cards of 1 and 2');
			moveTo(video, at, 'timeupdate');
			await names(namingUnit(), 'the video named as one');
			const before = asks();
			card(1)!.click();
			card(2)!.click();
			await settle();
			expect(video.currentTime).toBe(at);
			expect(asks()).toBe(before);
			expect(named()).toEqual(namingUnit());
		});
	}

	it('with the switch on, an extra a source lists between the episodes of the video playing is not playing, and a press plays it', async () => {
		freshSteps('unit-cards-extra');
		const { video } = await openEpisodeOne(2, { split: SPLIT, extras: ['1.5'] });
		await until(() => card(1.5) !== null, 'the card of the extra 1.5');
		moveTo(video, SPLIT + 30, 'timeupdate');
		await until(
			() =>
				!!card(1)?.classList.contains('ep-card-current') &&
				!!card(2)?.classList.contains('ep-card-current'),
			'the cards of 1 and 2 marked playing'
		);
		expect(card(1.5)!.classList.contains('ep-card-current')).toBe(false);
		card(1.5)!.click();
		await until(() => playsOf(1.5).length > 0, 'the extra asked for');
	});

	it('with the switch on, a press on the card of a video drawn as one does nothing', async () => {
		freshSteps('unit-cards-one');
		const { video } = await openEpisodeOne(2, { split: SPLIT, oneCard: true });
		await until(() => card(1) !== null, 'the card of 1–2');
		moveTo(video, SPLIT + 30, 'timeupdate');
		const before = asks();
		card(1)!.click();
		await settle();
		expect(video.currentTime).toBe(SPLIT + 30);
		expect(asks()).toBe(before);
	});

	it('with the switch on, a press on a card the video does not hold plays that episode', async () => {
		freshSteps('named-cards-other');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await until(() => card(3) !== null, 'the card of 3');
		moveTo(video, SPLIT + 30, 'timeupdate');
		card(3)!.click();
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
	});

	for (const [where, at] of [
		['before where 2 begins', 60],
		['past where 2 begins', SPLIT + 30]
	] as const) {
		it(`with the switch on, Next ${where} names 3 and plays it`, async () => {
			freshSteps(`unit-next-${at}`);
			const { video } = await openEpisodeOne(2, { split: SPLIT });
			moveTo(video, at, 'timeupdate');
			await until(() => nextButton()?.disabled === false, 'Next open');
			expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '3' }));
			nextButton()!.click();
			await until(() => playsOf(3).length > 0, 'episode 3 asked for');
			expect(video.currentTime).toBe(at);
			expect(playsOf(2)).toEqual([]);
		});
	}

	describe('with the switch on, Next past the video of 1 and 2', () => {
		/** Next pressed in the video of 1 and 2, its play of 3 answered;
		 *  its navigation stubbed by `nav`. The play asked, and the marks. */
		async function nextPastTheVideo(nav: (href: string) => void | Promise<void>) {
			freshSteps('unit-next-record');
			await openEpisodeOne(2, { split: SPLIT });
			const marked: string[] = [];
			server.use(
				http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
					marked.push(((await request.json()) as { episode: string }).episode);
					return new HttpResponse(null, { status: 204 });
				})
			);
			await until(() => nextButton()?.disabled === false, 'Next open');
			nextButton()!.click();
			// The click's own play, not the strip's warm of 3.
			const clicked = () => playsOf(3).find((p) => !p.url.includes('prefetch=1'));
			await until(() => clicked() !== undefined, 'episode 3 asked for');
			const play = clicked()!;
			vi.mocked(goto).mockImplementationOnce(async (href) => nav(String(href)));
			play.dispatch(
				'done',
				wire<CreateSessionResponse>(
					sessionAnswer({
						session_id: 's-3',
						media_url: `${API_BASE}/s/s-3/file.mp4`,
						media_kind: 'mp4'
					})
				)
			);
			await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
			return { play: new URL(play.url), marked };
		}

		it('asks the play with the backend writing no history, and marks it once the navigation landed', async () => {
			const nav = heldNavigation(landAt);
			const { play, marked } = await nextPastTheVideo(nav.open);
			expect(play.searchParams.get('record_later')).toBe('1');
			await quiet();
			expect(marked).toEqual([]);
			nav.held.land!();
			await until(() => marked.length > 0, 'the watch marked');
			expect(marked).toEqual(['3']);
		});

		for (const [what, at] of UNOPENED.slice(0, 2)) {
			it(`records nothing when ${what}`, async () => {
				const { marked } = await nextPastTheVideo(at);
				await quiet();
				expect(marked).toEqual([]);
			});
		}

		it('records nothing when the play page threw as it rendered the episode', async () => {
			// The page goes, and none renders for the session; SvelteKit
			// leaves such a navigation unsettled, and this stub settles it
			// where a router that did would.
			const { marked } = await nextPastTheVideo((href) => {
				if (app) unmount(app);
				app = null;
				landAt(href);
			});
			await quiet();
			expect(marked).toEqual([]);
		});
	});

	it('with the switch on, Next from the extra 1.5 beside the video of 1 and 2 names 3 and plays it', async () => {
		freshSteps('extra-next-on');
		await openEpisodeOne(null, { episode: 1.5, on: true, extras: ['1.5'] });
		await until(() => nextButton()?.disabled === false, 'Next open');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '3' }));
		nextButton()!.click();
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
	});

	it('with the switch on, auto-play from the extra 1.5 beside the video of 1 and 2 goes on to 3', async () => {
		freshSteps('extra-auto-on');
		const { video } = await openEpisodeOne(null, { episode: 1.5, on: true, extras: ['1.5'] });
		await until(() => nextButton()?.disabled === false, 'Next open');
		await playToEnd(video);
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
	});

	it('with the switch off, Next from the extra 1.5 plays episode 2', async () => {
		freshSteps('extra-next-off');
		await openEpisodeOne(null, { episode: 1.5, extras: ['1.5'] });
		await until(() => nextButton()?.disabled === false, 'Next open');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '2' }));
		nextButton()!.click();
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
	});

	it('with the switch on, in a video of 5 and 6, Previous past where 6 begins names 4 and plays it', async () => {
		freshSteps('unit-previous');
		const { video } = await openEpisodeOne(6, { episode: 5, split: SPLIT });
		moveTo(video, SPLIT + 30, 'timeupdate');
		await until(() => previousButton()?.disabled === false, 'Previous open');
		expect(previousButton()!.textContent).toContain(
			m.play_episode_nav_prev_label({ episode: '4' })
		);
		previousButton()!.click();
		await until(() => playsOf(4).length > 0, 'episode 4 asked for');
		expect(video.currentTime).toBe(SPLIT + 30);
	});

	/** The steps route once a download found that 1 and 2 are one
	 *  video: from 3, Previous goes to that video, at 1. */
	function stepsOnceJoinedFound(asked: StepsAsk[]) {
		return http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			asked.push(...body.asks);
			return HttpResponse.json<{ steps: Steps[] }>({
				steps: body.asks.map((a) => {
					const steps = joinedStep(a, true);
					return a.playing === 3 && steps.around
						? { ...steps, around: { ...steps.around, previous: { episode: 1, open: true } } }
						: steps;
				})
			});
		});
	}

	it('with the switch on, Previous from 3 goes to the video of 1 and 2 once the backend says a download found it, with nothing pressed meanwhile', async () => {
		freshSteps('found-joined-on');
		await openEpisodeOne(null, { episode: 3, on: true });
		await until(() => previousButton()?.disabled === false, 'Previous open');
		expect(previousButton()!.textContent).toContain(
			m.play_episode_nav_prev_label({ episode: '2' })
		);
		const after: StepsAsk[] = [];
		server.use(stepsOnceJoinedFound(after));
		// A download found that 1 and 2 are one video, and the next
		// backend response says what the sources keep changed.
		factsSeen('found-joined-on-moved');
		await until(
			() =>
				(previousButton()?.textContent ?? '').includes(
					m.play_episode_nav_prev_label({ episode: '1' })
				),
			'Previous naming 1'
		);
		expect(after.filter((a) => a.playing === 3)).toHaveLength(1);
		previousButton()!.click();
		await until(() => playsOf(1).length > 0, 'episode 1 asked for');
		expect(playsOf(2)).toEqual([]);
	});

	it('with the switch off, a play settling and a backend count moving ask nothing again', async () => {
		freshSteps('found-joined-off');
		const { asked } = await openEpisodeOne(null, { episode: 3 });
		await until(() => previousButton()?.disabled === false, 'Previous open');
		const before = asked.length;
		sourcesAsked();
		factsSeen('found-joined-off-moved');
		await quiet();
		expect(asked).toHaveLength(before);
		expect(previousButton()!.textContent).toContain(
			m.play_episode_nav_prev_label({ episode: '2' })
		);
	});

	it('with the switch off, Next plays the next episode', async () => {
		freshSteps('named-next-off');
		await openEpisodeOne(null);
		await until(() => nextButton()?.disabled === false, 'Next open');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '2' }));
		nextButton()!.click();
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
	});

	it("with the switch off, a press on the next episode's card plays it, and on the one playing does nothing", async () => {
		freshSteps('named-cards-off');
		const { video } = await openEpisodeOne(null);
		await until(() => card(1) !== null && card(2) !== null, 'the cards of 1 and 2');
		moveTo(video, SPLIT + 30, 'timeupdate');
		const before = asks();
		card(1)!.click();
		await settle();
		expect(video.currentTime).toBe(SPLIT + 30);
		expect(asks()).toBe(before);
		card(2)!.click();
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
	});

	it('with the switch on, handed to the external player past where 2 begins, the video is still named as one, and so is it in the notice', async () => {
		freshSteps('unit-handoff');
		server.use(
			http.post(`${API_BASE}/api/play/external`, () => new HttpResponse(null, { status: 202 }))
		);
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		let at = 0;
		Object.defineProperty(video, 'currentTime', {
			configurable: true,
			get: () => at,
			set: (t: number) => (at = t)
		});
		video.load = vi.fn(() => {
			at = 0;
		});
		video.pause = vi.fn();
		video.play = vi.fn(async () => {});
		moveTo(video, SPLIT + 30, 'timeupdate');
		await names(namingUnit(), 'the video named as one');
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
		const item = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
				(b.textContent ?? '').includes(externalOpenLabel('mpv'))
			);
		await until(() => item() !== undefined, 'the external player menu item');
		item()!.click();
		await until(() => at === 0, 'the stream let go of');
		const sent = m.play_external_sent_toast_range({ range: '1–2', player: 'mpv' });
		await until(
			() => toastStore.items.some((t) => t.message === sent),
			'the notice naming the video as one'
		);
		video.dispatchEvent(new Event('timeupdate'));
		await settle();
		expect(named()).toEqual(namingUnit());
	});

	for (const [state, covers, named] of [
		['on', 2, { range: '1–2' }],
		['off', null, { episode: '1' }]
	] as const) {
		it(`with the switch ${state}, the download of the video playing names it as the player does`, async () => {
			freshSteps(`unit-download-${state}`);
			const { video } = await openEpisodeOne(covers, { split: covers === null ? null : SPLIT });
			moveTo(video, SPLIT + 30, 'timeupdate');
			const more = () =>
				target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`);
			const dialog = () =>
				document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="dl-confirm-title"]');
			// The entry refuses while the airing answer is still out: open the
			// menu until a press opens the dialog.
			await until(() => {
				if (dialog() !== null) return true;
				more()?.click();
				flushSync();
				const item = Array.from(
					target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')
				).find((b) => (b.textContent ?? '').includes(m.play_controls_menu_download()));
				if (item && !item.disabled) {
					item.click();
					flushSync();
				}
				return dialog() !== null;
			}, 'the download dialog');
			const [eyebrow, hint] =
				'range' in named
					? [m.download_eyebrow_value_this_range(named), m.download_hint_this_range(named)]
					: [m.download_eyebrow_value_this(named), m.download_hint_this(named)];
			await until(
				() => (dialog()?.textContent ?? '').includes(hint),
				'the dialog naming the video playing'
			);
			expect(dialog()!.querySelector('.dl-eyebrow-value')?.textContent?.trim()).toBe(eyebrow);
		});
	}

	it('with the switch on, a Reload past where 2 begins that fails names the video as one', async () => {
		freshSteps('unit-reload-failed');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		moveTo(video, SPLIT + 30, 'timeupdate');
		await names(namingUnit(), 'the video named as one');
		const before = playsOf(1).length;
		// The stream fails under playback: the player's own recovery, or a
		// Reload the viewer presses, asks the video again.
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector<HTMLButtonElement>('.player-error button.player-error-reload');
		await until(
			() => playsOf(1).length > before || reload() !== null,
			'a recovery or a Reload offered'
		);
		if (playsOf(1).length === before) reload()!.click();
		await until(() => playsOf(1).length > before, 'the video asked again');
		playsOf(1)
			.at(-1)!
			.dispatch(
				'error',
				wire<AniErrorPayload>({ kind: 'upstream', status: 503, key: 'error.network.upstream' })
			);
		const headline = m.play_error_play_headline_range({ range: '1–2' });
		await until(
			() =>
				Array.from(target.querySelectorAll('.headline')).some((h) => h.textContent === headline),
			'the failure naming the video as one'
		);
	});

	it("with the switch on, the file's end forgets the place in 2 though the show's detail never came", async () => {
		savePosition(KITSU_ID, 2, 300, SPLIT);
		const { video } = await openEpisodeOne(2, { detail: false });
		await playToEnd(video);
		await until(() => readPosition(KITSU_ID, 2) === null, 'the place in 2 forgotten');
	});

	it('with the switch on, a file its play found holding episode 1 alone goes on to episode 2', async () => {
		// Another source keeps 1 and 2 as one file; the one playing is
		// its own source's 1, at Kitsu's length.
		const { video, finished, asked } = await openEpisodeOne(1);
		expect(asked.find((a) => a.playing === 1)).toMatchObject({ kitsu_id: KITSU_ID, covers: 1 });
		await playToEnd(video);
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
		await new Promise((r) => setTimeout(r, 50));
		expect(playsOf(3)).toEqual([]);
		expect(finished).toEqual([]);
	});

	it('with the switch on, a play served the uncensored copy goes on to episode 2', async () => {
		// The uncensored copy lists 1 and 2 apart; the numbered copy's
		// file of 1 holds 2, and every source notes nothing at its 2. The
		// session says the uncensored copy served, whatever was chosen,
		// and the player's question names that copy.
		const { video, finished, asked } = await openEpisodeOne(null, { on: true, copy: 'uncensored' });
		expect(asked.find((a) => a.playing === 1)).toMatchObject({
			kitsu_id: KITSU_ID,
			version: 'uncensored'
		});
		// Kept as the copy this show was last served in, for Continue.
		expect(servedCopy(KITSU_ID, 'sub')).toBe('uncensored');
		await playToEnd(video);
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
		await new Promise((r) => setTimeout(r, 50));
		expect(playsOf(3)).toEqual([]);
		expect(finished).toEqual([]);
		// The steps of 2, asked as the switch to it began, name the copy
		// too, so the player opening 2 finds them.
		await until(() => asked.some((a) => a.playing === 2), 'the steps of 2 asked');
		for (const ask of asked.filter((a) => a.playing === 2)) {
			expect(ask.version).toBe('uncensored');
		}
	});

	it('with the switch on, the uncensored copy chosen but the numbered file served goes past the file', async () => {
		// The uncensored copy had nothing, and the play fell to the
		// numbered copy's file of 1 and 2: its session names no copy. Its
		// question is the first case's, whose kept answer is dropped, as
		// a backend saying the sources changed drops it, so this one asks.
		factsSeen('fell-before');
		factsSeen('fell');
		rememberChoice(KITSU_ID, 'uncensored');
		const { video, asked } = await openEpisodeOne(2);
		expect(asked.find((a) => a.playing === 1)).not.toHaveProperty('version');
		expect(servedCopy(KITSU_ID, 'sub')).toBeNull();
		await playToEnd(video);
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
		// The play of 3 is asked with the copy chosen, and the player
		// opening it carries that choice, whatever copy serves it.
		const three = playsOf(3).find((s) => !s.url.includes('prefetch=1')) ?? playsOf(3)[0];
		expect(new URL(three.url).searchParams.get('version')).toBe('uncensored');
		vi.mocked(goto).mockClear();
		three.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-3',
					media_url: `${API_BASE}/s/s-3/file.mp4`,
					media_kind: 'mp4',
					episode: '3'
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to 3');
		const query = new URLSearchParams(String(vi.mocked(goto).mock.calls.at(-1)?.[0]).split('?')[1]);
		expect(query.get('episode')).toBe('3');
		expect(query.get('chose')).toBe('uncensored');
		expect(query.get('copy')).toBeNull();
	});

	it('with the switch on, a play opened again after another copy was chosen keeps the choice it was asked with', async () => {
		// The play was asked with the uncensored copy chosen and served
		// it; the standard copy was chosen since, and going back opens the
		// play's address again. What it keeps stands only while the
		// uncensored copy is chosen.
		rememberChoice(KITSU_ID, 'standard');
		await openEpisodeOne(null, { on: true, copy: 'uncensored', chose: 'uncensored' });
		expect(servedCopy(KITSU_ID, 'sub', undefined, SOURCES_ON)).toBeUndefined();
		rememberChoice(KITSU_ID, 'uncensored');
		expect(servedCopy(KITSU_ID, 'sub', undefined, SOURCES_ON)).toBe('uncensored');
		factsSeen('again-before');
		factsSeen('again');
	});

	it('with the switch off, a play keeps no copy it was served in, and its question names the copy chosen', async () => {
		// The released player is served a show's other copy when none was
		// chosen, and its question names the choice, as the pages' warms
		// do, so a warmed answer is found.
		const { asked } = await openEpisodeOne(null, { copy: 'uncensored' });
		expect(servedCopy(KITSU_ID, 'sub', undefined, SOURCES_ON)).toBeUndefined();
		expect(asked.find((a) => a.playing === 1)).not.toHaveProperty('version');
		// The next case asks the same question; the answer kept here is
		// dropped, as a backend saying the sources changed drops it.
		factsSeen('kept-before');
		factsSeen('kept');
	});

	it('with the switch off, a play served another copy names the copy chosen', async () => {
		rememberChoice(KITSU_ID, 'standard');
		const { asked } = await openEpisodeOne(null, { copy: 'uncensored' });
		expect(asked.find((a) => a.playing === 1)).toMatchObject({ version: 'standard' });
		factsSeen('chosen-before');
		factsSeen('chosen');
	});

	it('with the switch off, auto-play goes on to episode 2 and asks nothing more', async () => {
		const { video, finished, asked } = await openEpisodeOne(null);
		expect(asked.find((a) => a.playing === 1)).not.toHaveProperty('covers');
		await playToEnd(video);
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
		await new Promise((r) => setTimeout(r, 50));
		expect(playsOf(3)).toEqual([]);
		expect(finished).toEqual([]);
	});
});

describe('Continue onto a place inside a file that holds two episodes', () => {
	const resumeButton = () =>
		Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ??
		null;

	/** The file the play served: another source's file of 1 and 2, its
	 *  2 beginning at 25:00; a file of the asked-for 1 alone, for which
	 *  the backend played 2 instead; or the released play. */
	type Served = 'joined' | 'alone' | 'off';

	const SERVED: Record<Served, Partial<CreateSessionResponse>> = {
		joined: { episode: '1', covers_to: 2, covers_split: 1500 },
		alone: { episode: '2', covers_to: 2 },
		off: {}
	};

	/** Home with one row, at episode 2, left 5 minutes into it, with the
	 *  switch on (a file `served` as named) or off; clicks its card and
	 *  settles the play. The stream asked for, and the episodes marked. */
	async function continueFromTwo(
		served: Served,
		{
			on = served !== 'off',
			kept = undefined as string | null | undefined,
			open = openPlayerAt as (href: string) => void | Promise<void>,
			recorded = true
		} = {}
	): Promise<{ stream: URL; marked: string[] }> {
		savePosition(KITSU_ID, 2, 300, SPLIT);
		// The copy the show's last play was served in, as the player keeps it.
		if (kept !== undefined) {
			// Kept, and read, by a launch with the sources on.
			rememberServedCopy(KITSU_ID, 'sub', kept, undefined, SOURCES_ON);
			launchWithSources();
		}
		const asked: StepsAsk[] = [];
		const marked: string[] = [];
		server.use(
			...homeHandlers(
				{ history: [{ ep_no: '2', id: 'listing:gintama-1', title: SHOW, kitsu_id: KITSU_ID }] },
				[
					stepsRoute(on, asked),
					http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
						HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, SHOW, EPISODES))
					),
					http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
						marked.push(((await request.json()) as { episode: string }).episode);
						return new HttpResponse(null, { status: 204 });
					})
				]
			)
		);
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the resolved Continue card');
		// The navigation lands on the player, which opens on the session:
		// the watch is recorded only then.
		vi.mocked(goto).mockImplementationOnce(async (href) => open(String(href)));
		resumeButton()!.click();
		await until(
			() => FakeEventSource.instances.some((s) => s.url.includes('/api/play/stream')),
			'the resume play stream'
		);
		const stream = FakeEventSource.instances.find((s) => s.url.includes('/api/play/stream'))!;
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-1',
					media_url: `${API_BASE}/s/s-1/file.mp4`,
					media_kind: 'mp4',
					...SERVED[served]
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		if (recorded) await until(() => marked.length > 0, 'the watch marked');
		expect(asked.some((a) => a.kitsu_id === KITSU_ID && a.mode === 'sub')).toBe(true);
		return { stream: new URL(stream.url), marked };
	}

	const opened = () => String(vi.mocked(goto).mock.calls.at(-1)?.[0] ?? '');

	it('with the switch on, opens a joined file served at the place in episode 2', async () => {
		const { stream, marked } = await continueFromTwo('joined');
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
		// Kept as 5 minutes into 2 of the file Continue expected; the
		// player opens it where the served file's 2 begins, plus that.
		expect(readKept(KITSU_ID, 1)).toEqual({
			seconds: SPLIT + 300,
			holds: { last: 2, split: SPLIT }
		});
		// Kept under 2 too, for a play that fails or a file that does
		// not hold it; the file's end forgets it.
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		const query = new URLSearchParams(opened().split('?')[1] ?? '');
		expect(query.get('episode')).toBe('1');
		expect(query.get('covers')).toBe('2');
		expect(query.get('split')).toBe('1500');
		expect(marked).toEqual(['1']);
	});

	it('with the switch on, asks the play onto the place with the backend writing no history, and marks it once the player opened', async () => {
		launchWithSources();
		const nav = heldNavigation(openPlayerAt);
		const { stream, marked } = await continueFromTwo('alone', {
			open: nav.open,
			recorded: false
		});
		expect(stream.searchParams.get('record_later')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
		await quiet();
		expect(marked).toEqual([]);
		nav.held.land!();
		await until(() => marked.length > 0, 'the watch marked');
		// The play landed on the place's episode, which it is kept under.
		expect(marked).toEqual(['2']);
	});

	for (const [what, at] of UNOPENED) {
		it(`with the switch on, records nothing of a play onto the place when ${what}`, async () => {
			launchWithSources();
			const { marked } = await continueFromTwo('alone', { open: at, recorded: false });
			await quiet();
			expect(marked).toEqual([]);
		});
	}

	it('with the switch on, goes past the joined file once it was played to its end', async () => {
		await continueFromTwo('joined');
		// The player reaching the end of the file forgets its point, and
		// the place kept in the 2 it holds (held by the player's case).
		clearPosition(KITSU_ID, 1);
		clearPosition(KITSU_ID, 2);
		unmount(app!);
		app = null;
		vi.mocked(goto).mockClear();
		FakeEventSource.instances.length = 0;
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the Continue card again');
		resumeButton()!.click();
		// A play of the file again would be its kept session, opened at
		// once with no stream.
		const stream = () => FakeEventSource.instances.find((s) => s.url.includes('/api/play/stream'));
		await until(
			() => stream() !== undefined || vi.mocked(goto).mock.calls.length > 0,
			'the next play'
		);
		const next = new URL(stream()?.url ?? opened(), 'http://x');
		expect(next.searchParams.get('episode')).toBe('3');
		expect(next.searchParams.get('place')).toBeNull();
	});

	it('with the switch on, plays episode 2 where it was left when the file served holds 1 alone', async () => {
		const { stream, marked } = await continueFromTwo('alone');
		expect(stream.searchParams.get('place')).toBe('2');
		const query = new URLSearchParams(opened().split('?')[1] ?? '');
		expect(query.get('episode')).toBe('2');
		// No copy was chosen when the play was asked.
		expect(query.get('chose')).toBe('');
		expect(query.get('split')).toBeNull();
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(marked).toEqual(['2']);
	});

	it('with the switch on and the uncensored copy chosen, goes back to episode 2 where it was left', async () => {
		// The numbered copy's file of 1 holds 2; the uncensored copy
		// lists them apart, and Continue plays that copy. The window is
		// launched with the switch on, as the backend answering is: with
		// it off, a request names no version for the uncensored copy.
		launchWithSources();
		rememberChoice(KITSU_ID, 'uncensored');
		const { stream, marked } = await continueFromTwo('off', { on: true });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(stream.searchParams.get('version')).toBe('uncensored');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(marked).toEqual(['2']);
	});

	it('with the switch on and the uncensored copy last served, goes back to episode 2 where it was left', async () => {
		// Nothing was chosen; the last play fell to the uncensored copy.
		const { stream, marked } = await continueFromTwo('off', { on: true, kept: 'uncensored' });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(marked).toEqual(['2']);
	});

	it('with the switch on, the uncensored copy chosen and the numbered file last served, opens that file at the place in 2', async () => {
		rememberChoice(KITSU_ID, 'uncensored');
		const { stream } = await continueFromTwo('joined', { kept: null });
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
	});

	/** Home with one row at episode 2, left 5 minutes into it (or at
	 *  `row`, finished), whose show's sources keep 1 and 2 as one video
	 *  (with the switch `on`); its Continue card, settled: the number on
	 *  its artwork and its line. */
	async function continueCardOf(on: boolean, row = '2') {
		// The steps answer an earlier case kept is dropped, as a backend
		// saying the sources changed drops it, so this one asks.
		factsSeen(`continue-card-${on}-${row}-before`);
		factsSeen(`continue-card-${on}-${row}`);
		if (row === '2') savePosition(KITSU_ID, 2, 300, SPLIT);
		if (on) launchWithSources();
		const asked: StepsAsk[] = [];
		server.use(
			...homeHandlers(
				{ history: [{ ep_no: row, id: 'listing:gintama-1', title: SHOW, kitsu_id: KITSU_ID }] },
				[
					stepsRoute(on, asked),
					http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
						HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, SHOW, EPISODES))
					),
					http.post(`${API_BASE}/api/availability`, () =>
						HttpResponse.json<AvailabilityResponse>(
							on
								? ({
										...availabilityAnswer({ available: true, episode_count: EPISODES }),
										known_upto: EPISODES,
										also_playable: [],
										withheld: [],
										joined: [{ first: 1, last: 2, secs: LENGTH }],
										pending: false,
										revision: 'r1'
									} as AvailabilityResponse)
								: availabilityAnswer({ available: true, episode_count: EPISODES })
						)
					)
				]
			)
		);
		app = mount(HomePage, { target });
		const tag = () => resumeButton()?.querySelector('.resume-ep-num')?.textContent?.trim();
		const line = () => resumeButton()?.querySelector('.resume-title')?.textContent?.trim();
		return { tag, line };
	}

	it('with the switch on, its card names the video it opens as one', async () => {
		const { tag, line } = await continueCardOf(true);
		await until(() => tag() === '1–2', `the card naming the video as one: ${tag()}`);
		expect(line()).toBe(m.home_resume_episodes_label({ range: '1–2' }));
	});

	it('with the switch off, its card names episode 2', async () => {
		const { tag } = await continueCardOf(false);
		await until(() => tag() === '2', `the card naming episode 2: ${tag()}`);
	});

	it('with the switch on, its card after the extra 1.5 finished names episode 3, past the video of 1 and 2', async () => {
		const { tag } = await continueCardOf(true, '1.5');
		await until(() => tag() === '3', `the card naming episode 3: ${tag()}`);
	});

	it('with the switch off, its card after the extra 1.5 finished names episode 2', async () => {
		const { tag } = await continueCardOf(false, '1.5');
		await until(() => tag() === '2', `the card naming episode 2: ${tag()}`);
	});

	it('with the switch off, goes back to episode 2 where it was left', async () => {
		const { stream, marked } = await continueFromTwo('off');
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(opened()).not.toContain('covers');
		expect(marked).toEqual(['2']);
	});
});

describe("the show page's Play onto a place inside a file that holds two episodes", () => {
	/** The show page of the row at episode 2, left 5 minutes into it,
	 *  with the switch on; clicks Play, which the steps answer opens at
	 *  the file of 1, and settles the play with a file of 1 alone, for
	 *  which the backend played 2 instead. The stream asked for. */
	async function playFromTwo({
		copy = null as 'uncensored' | 'standard' | null,
		kept = undefined as string | null | undefined,
		open = (() => {}) as (href: string) => void | Promise<void>,
		marked = [] as string[]
	} = {}): Promise<URL> {
		// The cases before ask the steps of this row too; their kept
		// answers are dropped, as a backend saying the sources changed
		// drops them, so the page asks its own.
		factsSeen('show-page-before');
		factsSeen('show-page');
		savePosition(KITSU_ID, 2, 300, SPLIT);
		// The copy a play was served in, then the copy chosen after it.
		if (kept !== undefined) {
			// Kept, and read, by a launch with the sources on.
			rememberServedCopy(KITSU_ID, 'sub', kept, undefined, SOURCES_ON);
			launchWithSources();
		}
		if (copy) rememberChoice(KITSU_ID, copy);
		// The numbered copy opens the file of 1; another copy, which
		// lists 2 apart, goes back to 2. The copy last served counts,
		// unless a copy was chosen after it.
		const other =
			kept !== undefined && copy === null ? kept !== null : copy !== null && copy !== 'standard';
		const opens = other ? 2 : 1;
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, SHOW, EPISODES),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes())
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: EPISODES,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>({
					id: 'listing:gintama-1',
					ep_no: '2',
					title: SHOW
				})
			),
			http.get(`${API_BASE}/api/history/:id/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '2' })
			),
			stepsRoute(true, []),
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				marked.push(((await request.json()) as { episode: string }).episode);
				return new HttpResponse(null, { status: 204 });
			})
		);
		vi.mocked(goto).mockImplementationOnce(async (href) => open(String(href)));
		app = mount(DetailPage, { target });
		const label = m.detail_play_button_resume({ episode: String(opens) });
		const play = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				(b.textContent ?? '').includes(label)
			) ?? null;
		await until(() => play() !== null, `the Play button opening the file of ${opens}`);
		play()!.click();
		await until(
			() => playsOf(opens).some((s) => !s.url.includes('prefetch=1')),
			`the play of ${opens}`
		);
		const stream = playsOf(opens).find((s) => !s.url.includes('prefetch=1'))!;
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-2',
					media_url: `${API_BASE}/s/s-2/file.mp4`,
					media_kind: 'mp4',
					episode: '2',
					...(other ? {} : { covers_to: 2 })
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		return new URL(stream.url);
	}

	it('asks the play with episode 2 beside it, and opens 2 where it was left when the file holds 1 alone', async () => {
		const stream = await playFromTwo();
		expect(stream.searchParams.get('place')).toBe('2');
		const query = new URLSearchParams(String(vi.mocked(goto).mock.calls.at(-1)?.[0]).split('?')[1]);
		expect(query.get('episode')).toBe('2');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
	});

	it('asks the play with the backend writing no history, and marks the episode it landed on once the player opened', async () => {
		launchWithSources();
		const marked: string[] = [];
		const nav = heldNavigation(openPlayerAt);
		const stream = await playFromTwo({ open: nav.open, marked });
		expect(stream.searchParams.get('record_later')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
		await quiet();
		expect(marked).toEqual([]);
		nav.held.land!();
		await until(() => marked.length > 0, 'the watch marked');
		expect(marked).toEqual(['2']);
	});

	for (const [what, at] of UNOPENED) {
		it(`records nothing of a play onto the place when ${what}`, async () => {
			launchWithSources();
			const marked: string[] = [];
			await playFromTwo({ open: at, marked });
			await quiet();
			expect(marked).toEqual([]);
		});
	}

	it('with the standard copy chosen after the uncensored copy served, opens the file of 1 at the place in 2', async () => {
		const stream = await playFromTwo({ kept: 'uncensored', copy: 'standard' });
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
	});

	it('with the uncensored copy last served, goes back to episode 2 where it was left', async () => {
		const stream = await playFromTwo({ kept: 'uncensored' });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(readPosition(KITSU_ID, 2)).toBe(300);
	});

	it('with the uncensored copy chosen, goes back to episode 2 where it was left', async () => {
		// Launched with the switch on: with it off, a request names no
		// version for the uncensored copy.
		launchWithSources();
		const stream = await playFromTwo({ copy: 'uncensored' });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(stream.searchParams.get('version')).toBe('uncensored');
		const query = new URLSearchParams(String(vi.mocked(goto).mock.calls.at(-1)?.[0]).split('?')[1]);
		expect(query.get('episode')).toBe('2');
		expect(query.get('chose')).toBe('uncensored');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
	});
});
