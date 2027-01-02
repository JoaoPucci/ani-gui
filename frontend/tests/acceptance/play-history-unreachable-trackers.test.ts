// Acceptance: a Continue card's session whose history goes out of reach
// plays the next episode, the history takes nothing, and no tracker is
// written.
//
// A player opened from a Continue card names the card's history row on
// every play it asks: `guess_row` for a guessed card, `card_row` for a
// card no guess opened. With the history out of reach the backend
// cannot tell which show the row records, so it keeps the play off the
// row (`guess_guard.rs`): a guessed card's play reports that it did not
// land on the card's own listing (`own_listing` not set), and a named
// card's that the line was kept (`line_kept`). The watch the page then
// sends fails with the file error, and the page says so. The tracker
// silence lives in the page: it mirrors a play to the trackers only
// when the answer says the play stands for the row.
//
// Each case moves the session on to its next episode and waits until
// the strip shows that episode playing, the page has asked for the
// record of the play, and every request it sent has been answered and
// read: the moment a tracker write would have gone out has passed. The
// same scenario with the history answering writes both trackers by
// that same moment, which is what makes the silent case's empty list
// mean something. Changing episode reads the video-sources switch, so
// every case runs in both its states. `play-guess-binds.test.ts` pins
// the same answers one change of episode at a time, with the history
// answering.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { recordedPlays } from './owned-plays';
import { afterRead, watchPageFetches } from './page-fetches';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// A landed change of episode navigates to the episode it played; following it
// keeps the page's own episode where the real router would put it.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => {
		const next = new URL(href, 'http://127.0.0.1:31337');
		setUrl(next.pathname, Object.fromEntries(next.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
// The page asks for the record of a played episode through
// `recordPlayed`: a case waits until it has (./owned-plays).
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
	HistoryEntry,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { ListEntry } from '../../src/lib/account/types';
import { availabilityAnswer, errorAnswer, sessionAnswer, wire } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';
const TRACKERS: Provider[] = ['mal', 'anilist'];
const ROW = 'listing:finished-show-7';
/** Every try a watch gets, and a second past them. */
const WATCH_WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;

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

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

interface TrackerWrite {
	provider: string;
	body: Record<string, unknown>;
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let writes: TrackerWrite[];
let marked: string[];
let fetches: ReturnType<typeof watchPageFetches>;
/** Whether the backend can read the history. */
let historyReadable: boolean;
/** How many times the page read the whole history. */
let historyReads: number;
let bridge: FlagsBridge['aniGui'];

/** The Continue cards a session is opened from: the row the page names
 *  on its plays, the history as the backend reads it while it can, and
 *  what it answers for a play of the next episode on the row's own
 *  listing, by whether it could read the history. */
interface Card {
	card: string;
	url: Record<string, string>;
	history: HistoryEntry[];
	answer: (readable: boolean) => Partial<CreateSessionResponse>;
}
const CARDS: Card[] = [
	{
		card: 'a guessed card',
		url: { guess: '1', row: ROW },
		// The row records no show: the card stands for it as a guess.
		history: [{ id: ROW, ep_no: '3', title: TITLE, watched_at: 1_700_000_000_000 }],
		answer: (readable) => (readable ? { own_listing: true } : {})
	},
	{
		card: 'a card no guess opened',
		url: { row: ROW },
		// The row records the show the user named for it.
		history: [
			{
				id: ROW,
				ep_no: '3',
				title: TITLE,
				watched_at: 1_700_000_000_000,
				kitsu_id: KITSU_ID,
				named: true
			}
		],
		answer: (readable) => (readable ? {} : { line_kept: true })
	}
];
/** The card the case at hand opened its session from. */
let opened: Card;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	recordedPlays.length = 0;
	__resetPlayCacheForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	writes = [];
	marked = [];
	historyReadable = true;
	historyReads = 0;
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	setParams({ id: KITSU_ID });
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	// The write-back fans out to every connected tracker; seed the store
	// the way the layout's hydrate would.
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
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	for (const provider of TRACKERS) accountStore.setDisconnected(provider);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	(window as unknown as FlagsBridge).aniGui = bridge;
	vi.useRealTimers();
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

function serve() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('sub'))),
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
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		// The whole history, which the player of a session a card opened
		// reads as it mounts: out of reach, the backend answers its file
		// error.
		http.get(`${API_BASE}/api/history`, () => {
			historyReads += 1;
			return historyReadable
				? HttpResponse.json<HistoryEntry[]>(opened.history)
				: errorAnswer(500, { kind: 'io', key: 'error.io.generic' });
		}),
		// What the player resolves a guessed card's row to, from the
		// history it read: no mapping stored for the row's listing, and the
		// title remembered as the show the session plays, as the guess was.
		http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, () =>
			HttpResponse.json<string | null>(null)
		),
		http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId/played`, () =>
			HttpResponse.json<string | null>(null)
		),
		http.get(`${API_BASE}/api/title-match`, () => HttpResponse.json<string | null>(KITSU_ID)),
		http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string };
			marked.push(String(body.episode));
			if (!historyReadable) return errorAnswer(500, { kind: 'io', key: 'error.io.generic' });
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null)),
		http.post(`${API_BASE}/api/account/update/:provider`, async ({ request, params }) => {
			writes.push({
				provider: String(params.provider),
				body: (await request.json()) as Record<string, unknown>
			});
			return HttpResponse.json<ListEntry | null>(null);
		})
	);
}

/** The page's stream for `episode` not yet landed, if it has one: the
 *  change of episode's own, or the warm of a neighbour it took over. */
function openStreamFor(episode: number): FakeEventSource | undefined {
	return FakeEventSource.instances
		.filter((i) => !i.landed && new URL(i.url).searchParams.get('episode') === `${episode}`)
		.at(-1);
}

function land(es: FakeEventSource, episode: number, extra: Partial<CreateSessionResponse>) {
	es.landed = true;
	const n = FakeEventSource.instances.length;
	es.dispatch(
		'done',
		wire<CreateSessionResponse>(
			sessionAnswer({
				session_id: `session-${episode}-${n}`,
				media_url: `${API_BASE}/s/session-${episode}-${n}/master.m3u8`,
				media_kind: 'hls',
				episode: `${episode}`,
				...extra
			})
		)
	);
}

/** Open `entry`'s session on episode 3, as its Continue card does, and
 *  change it to episode 4, landed as the backend answers it. Returns
 *  once the strip shows episode 4 playing, the page has asked for the
 *  record of it, and nothing the page sent is still out or unread. */
async function nextEpisode(entry: Card, readable: boolean) {
	opened = entry;
	historyReadable = readable;
	setUrl(`/play/${KITSU_ID}`, { episode: '3', ...entry.url });
	serve();
	app = mount(PlayPage, { target });
	await until(() => card(4) !== null && !card(4)!.disabled, 'the card for episode 4');
	card(4)!.click();
	let asked: URL | null = null;
	await until(() => {
		const es = openStreamFor(4);
		if (es) {
			asked = new URL(es.url);
			land(es, 4, entry.answer(readable));
		}
		return card(4)?.classList.contains('ep-card-current') === true;
	}, 'episode 4 playing');
	await until(
		() => recordedPlays.some((p) => p.episode === 4),
		'the record of episode 4 asked for'
	);
	await until(() => marked.includes('4'), 'the watch of episode 4 sent');
	await fetches.settled('the page to settle');
	await afterRead();
	return asked as unknown as URL;
}

const writesFor = (episode: number) =>
	writes
		.filter((w) => w.body.progress === episode)
		.map((w) => w.provider)
		.sort();

for (const on of [false, true]) {
	for (const entry of CARDS) {
		describe(`play route — ${entry.card}'s session, with the switch ${on ? 'on' : 'off'}`, () => {
			beforeEach(() => {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: on } };
			});

			it('writes both trackers for the next episode while the history answers', async () => {
				const asked = await nextEpisode(entry, true);
				expect(historyReads, 'the history the page read, answered').toBeGreaterThan(0);
				expect(asked.searchParams.get(entry.url.guess ? 'guess_row' : 'card_row')).toBe(ROW);
				// Asked at the same moment the silent case asks: the writes are
				// in by then.
				expect(writesFor(4)).toEqual([...TRACKERS].sort());
				expect(toastStore.items.map((t) => t.message)).toEqual([]);
			});

			it('plays the next episode, the history takes nothing, and writes no tracker with the history out of reach', async () => {
				// The watch is tried again over a minute; the clock is stepped
				// through it, and runs on by itself meanwhile.
				vi.useFakeTimers({
					shouldAdvanceTime: true,
					toFake: ['setTimeout', 'clearTimeout', 'performance']
				});
				const asked = await nextEpisode(entry, false);
				expect(historyReads, 'the history the page read, failed').toBeGreaterThan(0);
				expect(asked.searchParams.get(entry.url.guess ? 'guess_row' : 'card_row')).toBe(ROW);
				expect(card(4)!.classList.contains('ep-card-current'), 'episode 4 plays').toBe(true);
				expect(writes, 'no tracker is written').toEqual([]);
				await until(
					() =>
						toastStore.items.some(
							(t) => t.message === m.play_watch_retrying({ episode: 4, title: TITLE })
						),
					'the notice that the watch is tried again'
				);

				await vi.advanceTimersByTimeAsync(WATCH_WINDOW_MS);
				await until(
					() =>
						toastStore.items.some(
							(t) => t.message === m.play_watch_failed({ episode: 4, title: TITLE })
						),
					'the notice that the watch was not saved'
				);
				await fetches.settled('every try of the watch to be answered');
				expect(
					marked.filter((e) => e === '4'),
					'every try of the watch went'
				).toHaveLength(DROP_RETRY_GAPS_S.length + 1);
				expect(writes, 'still no tracker is written').toEqual([]);
			});
		});
	}
}
