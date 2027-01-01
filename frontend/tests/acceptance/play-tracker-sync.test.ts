// Acceptance: an episode watched on the play page reaches every
// connected tracker's write route with the progress and status the
// write-back rule gives it.
//
// The page records a play once the switch to it lands: it stamps
// Continue Watching and posts the episode to each connected tracker's
// progress route. Whether that post carries `completed` is decided
// on the page, from the Kitsu show it loaded: only Kitsu's own last
// episode of a finished show sends it. Everything that depends on the
// tracker's own row — its episode total, a rewatch, progress already
// past the episode — is decided by the backend behind that route. A
// show whose episode map leaves it as Kitsu numbers it is covered
// against MAL and AniList (a shorter entry against MAL only) in
// `backend/src/commands/account_tracker_total_test.rs`. A show the map
// files under other entries or numbers is written by
// `backend/src/commands/account_mapped.rs`, which decides each entry's
// completion from the map and does not read the page's `completed`;
// that is covered in `backend/src/commands/account_mapped_test.rs`,
// and the requests each tracker receives for it in
// `account_mapped_wire_test.rs`. These scenarios pin the page's half:
// what each tracker's route receives.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { recordedPlays } from './owned-plays';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// A landed switch navigates to the episode it played; following it
// keeps the page's own episode where the real router would put it, so
// a click on the episode already playing does nothing here either.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => {
		const next = new URL(href, 'http://127.0.0.1:31337');
		setUrl(next.pathname, Object.fromEntries(next.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
// The page records a played episode through `recordPlayed`, whose
// promise settles once the watch stamp and any tracker write have: a
// case that says no tracker was written waits for it
// (./owned-plays).
vi.mock('$lib/play/owned-play', async (importOriginal) =>
	(await import('./owned-plays')).trackOwnedPlays(await importOriginal())
);

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { accountStore } from '../../src/lib/account/store.svelte';
import { DROP_RETRY_GAPS_S } from '../../src/lib/account/connection-drop';
import type { Provider } from '../../src/lib/account/types';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { ListEntry } from '../../src/lib/account/types';
import { availabilityAnswer, errorAnswer, sessionAnswer, wire } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Finished Show';
const TRACKERS: Provider[] = ['mal', 'anilist'];

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	closed = false;
	landed = false;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {
		this.closed = true;
	}
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

interface TrackerWrite {
	provider: string;
	body: Record<string, unknown>;
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let writes: TrackerWrite[];
/** When each tracker's writes were sent, on the test's clock: real
 *  time, or the faked one where a case fakes it. */
let sentAt: Record<string, number[]>;
let marked: string[];
/** The trackers whose next write has its connection cut before any
 *  answer, once each. */
let dropping: Set<string>;
/** How the next watch the page records is answered: saved, refused by
 *  the history once, or with no record of the play. */
let watchAnswer: 'saved' | 'refused once' | 'unknown';

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	recordedPlays.length = 0;
	__resetPlayCacheForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	writes = [];
	sentAt = {};
	marked = [];
	dropping = new Set();
	watchAnswer = 'saved';
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	setParams({ id: KITSU_ID });
	// The write-back fans out to every connected tracker. `hydrate()`
	// reads the Electron keychain from the layout, which a page-level
	// mount never reaches — so seed the store the way hydrate would.
	for (const provider of TRACKERS) {
		accountStore.setConnected(provider, {
			access_token: `${provider}-bearer`,
			refresh_token: null,
			expires_at_epoch_s: 4_000_000_000,
			user_id: 'user-1',
			username: 'tester',
			avatar_url: null
		});
	}
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	for (const provider of TRACKERS) accountStore.setDisconnected(provider);
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const card = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;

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

interface Show {
	/** Kitsu's episode count for the show. */
	kitsuCount: number;
	/** Kitsu's status: `finished` is the only one that completes. */
	status: string;
	/** How many episodes the provider lists for the audio in use. */
	providerCount: number;
	mode?: 'sub' | 'dub';
}

function serve(show: Show) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>(appConfig(show.mode ?? 'sub'))
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, show.kitsuCount),
				status: show.status
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: show.kitsuCount,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(show.kitsuCount))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: show.providerCount,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string };
			marked.push(String(body.episode));
			if (watchAnswer === 'unknown') {
				return errorAnswer(404, { kind: 'play_not_on_record', key: 'error.play.not_on_record' });
			}
			if (watchAnswer === 'refused once') {
				watchAnswer = 'saved';
				return errorAnswer(500, { kind: 'io', key: 'error.io.generic' });
			}
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null)),
		http.post(`${API_BASE}/api/account/update/:provider`, async ({ request, params }) => {
			const provider = String(params.provider);
			(sentAt[provider] ??= []).push(performance.now());
			writes.push({ provider, body: (await request.json()) as Record<string, unknown> });
			if (dropping.delete(String(params.provider))) return HttpResponse.error();
			return HttpResponse.json<ListEntry | null>(null);
		})
	);
}

/** The page's stream for `episode` not yet landed, if it has one. The
 *  page warms a neighbour in the background, and a switch to it may
 *  take over that warm stream rather than open its own — so either
 *  may be the one the switch waits on. */
function openStreamFor(episode: number): FakeEventSource | undefined {
	return FakeEventSource.instances
		.filter((i) => !i.landed && new URL(i.url).searchParams.get('episode') === `${episode}`)
		.at(-1);
}

function land(es: FakeEventSource, episode: number, unverified = false) {
	es.landed = true;
	es.dispatch(
		'done',
		wire<CreateSessionResponse>(
			sessionAnswer({
				session_id: `session-${episode}-${FakeEventSource.instances.length}`,
				media_url: `${API_BASE}/s/session-${episode}-${FakeEventSource.instances.length}/master.m3u8`,
				media_kind: 'hls',
				episode: `${episode}`,
				...(unverified ? { episode_unverified: true } : {})
			})
		)
	);
}

/** Mount the play page on episode `from`, then switch to each of
 *  `episodes` in turn, landing every switch. The strip shows the
 *  five-episode page holding the episode playing, and every episode
 *  switched to here is on that page. */
async function watch(show: Show, from: number, ...episodes: number[]) {
	setUrl(`/play/${KITSU_ID}`, { episode: `${from}` });
	serve(show);
	app = mount(PlayPage, { target });
	for (const episode of episodes) {
		await until(() => card(episode) !== null, `the card for episode ${episode}`);
		const before = writes.length;
		card(episode)!.click();
		// Land the switch's stream as it opens; a switch served from a
		// session the page already holds opens none.
		await until(() => {
			const es = openStreamFor(episode);
			if (es) land(es, episode);
			return writes.length >= before + TRACKERS.length;
		}, `both trackers' writes for episode ${episode}`);
	}
}

/** The page has recorded episode `episode` as played, and every write
 *  that record made, the trackers' among them, has been answered. */
async function playRecorded(episode: number) {
	await until(
		() => recordedPlays.some((p) => p.episode === episode),
		`episode ${episode} recorded`
	);
	await Promise.allSettled(
		recordedPlays.filter((p) => p.episode === episode).map((p) => p.written)
	);
}

/** The body each tracker received for its `n`th write. */
function nth(n: number): Record<string, Record<string, unknown>> {
	const out: Record<string, Record<string, unknown>> = {};
	for (const provider of TRACKERS) {
		const own = writes.filter((w) => w.provider === provider);
		out[provider] = own[n]?.body;
	}
	return out;
}

const both = (body: Record<string, unknown>) => ({ mal: body, anilist: body });

describe('play route — what the trackers receive for a watched episode', () => {
	it("Kitsu's last episode of a finished show sends completed to every tracker", async () => {
		await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 11, 12);
		expect(nth(0)).toEqual(both({ kitsu_id: KITSU_ID, progress: 12, status: 'completed' }));
	});

	it("an episode the provider lists past Kitsu's count sends its number without completed", async () => {
		await watch({ kitsuCount: 12, status: 'finished', providerCount: 13 }, 12, 13);
		expect(nth(0)).toEqual(both({ kitsu_id: KITSU_ID, progress: 13 }));
	});

	it('an episode the session could not verify is marked watched and sends nothing', async () => {
		// Row 13 of a twelve-episode show whose rows past the count no
		// reading reached: an appended extra or a thirteenth episode,
		// unknown which. A tracker would clamp 13 to its own total.
		const show = { kitsuCount: 12, status: 'finished', providerCount: 13 };
		setUrl(`/play/${KITSU_ID}`, { episode: '12' });
		serve(show);
		app = mount(PlayPage, { target });
		await until(() => card(13) !== null, 'the card for episode 13');
		card(13)!.click();
		await until(() => {
			const es = openStreamFor(13);
			if (es) land(es, 13, true);
			return marked.includes('13');
		}, 'episode 13 marked watched');
		await playRecorded(13);
		expect(writes).toEqual([]);
	});

	it('an unverified episode of a show the tracker files under several entries sends nothing', async () => {
		// Ranma ½: Kitsu's 161 episodes, which AniList files as an
		// 18-episode entry and its 143-episode sequel. The page cannot
		// see the map: the backend writes such a show through it behind
		// the progress route, and is told nothing of whether the episode
		// was verified. This pins that boundary: the page's skip is the
		// only guard, and for a mapped show it posts nothing to that
		// route, so neither the map nor any entry it names is written.
		const show = { kitsuCount: 161, status: 'finished', providerCount: 162 };
		setUrl(`/play/${KITSU_ID}`, { episode: '161' });
		serve(show);
		app = mount(PlayPage, { target });
		await until(() => card(162) !== null, 'the card for row 162');
		card(162)!.click();
		await until(() => {
			const es = openStreamFor(162);
			if (es) land(es, 162, true);
			return marked.includes('162');
		}, 'row 162 marked watched');
		await playRecorded(162);
		expect(writes).toEqual([]);
	});

	it('an episode before the finale sends its number alone', async () => {
		await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 12, 11);
		expect(nth(0)).toEqual(both({ kitsu_id: KITSU_ID, progress: 11 }));
	});

	it('the latest episode of a show still airing never completes it', async () => {
		await watch({ kitsuCount: 12, status: 'current', providerCount: 12 }, 11, 12);
		expect(nth(0)).toEqual(both({ kitsu_id: KITSU_ID, progress: 12 }));
	});

	it("the last dubbed episode of a part-dubbed show is not the series' finale", async () => {
		await watch({ kitsuCount: 12, status: 'finished', providerCount: 6, mode: 'dub' }, 7, 6);
		expect(nth(0)).toEqual(both({ kitsu_id: KITSU_ID, progress: 6 }));
	});

	it('watching the finale again sends completed again', async () => {
		// The page cannot see a rewatch: whether the tracker's row is
		// mid-rewatch, and so keeps its status, is read and decided
		// behind the progress route.
		await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 11, 12, 11, 12);
		const finale = both({ kitsu_id: KITSU_ID, progress: 12, status: 'completed' });
		expect(nth(0)).toEqual(finale);
		expect(nth(1)).toEqual(both({ kitsu_id: KITSU_ID, progress: 11 }));
		expect(nth(2)).toEqual(finale);
	});

	it('an earlier episode replayed after a later one sends its own number, with no status', async () => {
		// The page sends the episode it played; leaving a row that is
		// already further along untouched is the backend's guard.
		await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 10, 9, 7);
		expect(nth(0)).toEqual(both({ kitsu_id: KITSU_ID, progress: 9 }));
		expect(nth(1)).toEqual(both({ kitsu_id: KITSU_ID, progress: 7 }));
	});
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

// The video-sources switch is read on the way to the record: it gates
// changing episode, and goes with what the change asks. The save the
// record sends drops and gets through the same way in both its states.
for (const on of [false, true]) {
	describe(`play route — a watched episode whose save dropped, with the switch ${on ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'];
		beforeEach(() => {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: on } };
		});
		afterEach(() => {
			vi.useRealTimers();
			(window as unknown as FlagsBridge).aniGui = bridge;
			for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
		});

		it('names the show and the episode in the notice, and the notice goes once a try gets through', async () => {
			// The connection to the backend is cut as each tracker's save of
			// episode 5 leaves: the notice the page's write puts up names what
			// the page played, and the save is sent again by itself, once its
			// first gap has passed. The clock is stepped through that gap, and
			// runs on by itself meanwhile.
			vi.useFakeTimers({
				shouldAdvanceTime: true,
				toFake: ['setTimeout', 'clearTimeout', 'performance']
			});
			dropping = new Set(TRACKERS);
			await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 4, 5);
			const notices = () => toastStore.items.map((t) => t.message).sort();
			await until(() => notices().length === TRACKERS.length, 'a notice for each tracker');
			expect(notices()).toEqual(
				[m.account_provider_anilist(), m.account_provider_mal()]
					.map((provider) => m.account_unreached_retrying({ provider, episode: 5, title: TITLE }))
					.sort()
			);
			await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
			await until(() => writes.length === 2 * TRACKERS.length, 'each save sent again');
			// Read on the faked clock the wait runs on, which the real time
			// the case takes moves on too: however long that is, each save
			// went again a whole first gap after it dropped, not before.
			for (const provider of TRACKERS) {
				const [first, again] = sentAt[provider];
				expect(again - first, `${provider}'s save, sent again`).toBeGreaterThanOrEqual(
					DROP_RETRY_GAPS_S[0] * 1000
				);
			}
			expect(nth(1)).toEqual(both({ kitsu_id: KITSU_ID, progress: 5 }));
			await until(() => toastStore.items.length === 0, 'the notices gone');
		});
	});
}

for (const on of [false, true]) {
	describe(`play route — a watched episode the history did not take, with the switch ${on ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'];
		beforeEach(() => {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: on } };
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			vi.spyOn(console, 'info').mockImplementation(() => {});
		});
		afterEach(() => {
			(window as unknown as FlagsBridge).aniGui = bridge;
			for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
			vi.restoreAllMocks();
		});

		it('names the show and the episode in the notice, and the notice goes once a try gets through', async () => {
			watchAnswer = 'refused once';
			await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 4, 5);
			const notices = () => toastStore.items.map((t) => t.message);
			await until(
				() => notices().includes(m.play_watch_retrying({ episode: 5, title: TITLE })),
				'the retrying notice'
			);
			// Tried again by itself, after the first gap.
			await until(
				() => marked.filter((e) => e === '5').length === 2,
				'the watch sent again',
				10_000
			);
			await until(() => toastStore.items.length === 0, 'the notice gone');
		});

		it('says at once that the episode was not saved when the backend has no record of the play', async () => {
			watchAnswer = 'unknown';
			await watch({ kitsuCount: 12, status: 'finished', providerCount: 12 }, 4, 5);
			await until(
				() =>
					toastStore.items.some(
						(t) => t.message === m.play_watch_failed({ episode: 5, title: TITLE })
					),
				'the not-saved notice'
			);
			expect(marked.filter((e) => e === '5')).toHaveLength(1);
		});
	});
}
