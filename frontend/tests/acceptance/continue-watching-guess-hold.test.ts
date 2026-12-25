// Acceptance: the hold of a guessed Continue card's slip while the card's
// quiet settle reads, with the video sources switched on, and its
// absence with them off.
//
// A guessed card's play in the video sources answers at once and says
// where the quiet settle stands (`guess_settle`): settled, nothing
// settles it, or still reading, with a ticket the page waits on through
// the refill wait. While it reads the player's slip keeps its room
// empty; it asks once the read ends unsettled or the hold passes, and a
// read that lands — within the hold or after it — settles the guess:
// the question is withdrawn, the episode is recorded again as the show,
// and the trackers are written. Until then nothing reaches the
// trackers. With the switch off the play carries no settle, and the
// slip is the released one: it asks.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { openPlayerAt } from './navigation';
import { appConfig, homeHandlers, kitsuRef } from './home-handlers';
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
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { __resetHiddenRowsForTests } from '../../src/lib/history/in-place-link.svelte';
import { HOLD_MS } from '../../src/lib/play/guess-hold';
import { __resetGuessSettlesForTests } from '../../src/lib/play/guess-session';
import { accountStore } from '../../src/lib/account/store.svelte';
import type { Provider } from '../../src/lib/account/types';
import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	GuessSettle,
	HistoryEntry,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	SkipInterval
} from '../../src/lib/api';
import type { EntryView, ListEntry } from '../../src/lib/account/types';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';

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

const TITLE = 'Gintama Season 5';
const GUESS = '12553';
const GUESS_TITLE = 'Gintama.';
const CARD = 'listing:gintama-season-5-1385';
const TICKET = 7;
const TRACKERS: Provider[] = ['mal', 'anilist'];

let rows: { ep_no: string; id: string; title: string; kitsu_id?: string }[];
let stamps: Record<string, unknown>[];
let fetches: ReturnType<typeof watchPageFetches>;
let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
/** Answers the page's wait on the settle's ticket. A read that lands
 *  taught the source the row's listing, so what is known then settles
 *  the guess. */
let endRead: (landed: boolean) => void;
/** Answers the page's wait on the settle's ticket, and nothing else. */
let landRead: (landed: boolean) => void;
/** While set, the show's Kitsu detail answers once it resolves. */
let detailHeld: Promise<void> | null = null;
/** What the backend says is known of the guess once its read ended
 *  unlanded, and what it was asked. */
let knownNow: GuessSettle;
let knownAsks: Record<string, unknown>[];

beforeEach(() => {
	vi.mocked(goto).mockClear();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	__resetHiddenRowsForTests();
	__resetGuessSettlesForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	fetches = watchPageFetches();
	rows = [{ ep_no: '1', id: CARD, title: TITLE }];
	stamps = [];
	detailHeld = null;
	knownNow = { state: 'ask' };
	knownAsks = [];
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
	serve();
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

const show = () => ({
	...kitsuRef(GUESS, GUESS_TITLE, 51),
	titles: { en_us: TITLE },
	slug: 'gintama-2017',
	status: 'finished'
});

function serve() {
	const read = new Promise<boolean>((resolve) => {
		landRead = resolve;
		endRead = (landed) => {
			if (landed) knownNow = { state: 'settled' };
			resolve(landed);
		};
	});
	server.use(
		...homeHandlers({}, [
			http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>(rows)),
			http.get(`${API_BASE}/api/history/:id/number`, ({ params }) => {
				const row = rows.find((r) => r.id === params.id);
				return HttpResponse.json<HistoryNumber | null>(row ? { ep_no: row.ep_no } : null);
			}),
			http.get(`${API_BASE}/api/history/by-kitsu/:id`, ({ params }) =>
				HttpResponse.json<HistoryRowByKitsu | null>(
					rows.find((r) => r.kitsu_id === params.id) ?? null
				)
			),
			http.get(`${API_BASE}/api/title-match`, ({ request }) =>
				HttpResponse.json<string | null>(
					new URL(request.url).searchParams.get('title') === TITLE ? GUESS : null
				)
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([show()])),
			http.get(`${API_BASE}/api/kitsu/anime/:id`, async () => {
				if (detailHeld) await detailHeld;
				return HttpResponse.json<KitsuAnimeRef>(show());
			}),
			http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 51,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 51,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.post(`${API_BASE}/api/history/link-group`, async ({ request }) => {
				const body = (await request.json()) as { card: string };
				return HttpResponse.json<string[]>([body.card]);
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				stamps.push((await request.json()) as Record<string, unknown>);
				return new HttpResponse(null, { status: 204 });
			}),
			// The settle's read, answered when the test ends it.
			http.post(`${API_BASE}/api/refills/wait`, async ({ request }) => {
				const body = (await request.json()) as { tickets: number[] };
				expect(body.tickets).toEqual([TICKET]);
				const landed = await read;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 })),
			http.post(`${API_BASE}/api/play/guess-settle`, async ({ request }) => {
				knownAsks.push((await request.json()) as Record<string, unknown>);
				return HttpResponse.json<GuessSettle>(knownNow);
			}),
			http.post(`${API_BASE}/api/account/update/:provider`, () =>
				HttpResponse.json<ListEntry | null>(null)
			),
			http.get(`${API_BASE}/api/account/entry/:provider`, () =>
				HttpResponse.json<EntryView | null>(null)
			),
			http.get(`${API_BASE}/api/account/list/:provider/cached`, () =>
				HttpResponse.json<ListEntry[]>([])
			),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
				HttpResponse.json<SkipInterval[]>(null)
			),
			http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null))
		])
	);
}

const card = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
		(b.textContent ?? '').includes(GUESS_TITLE)
	) ?? null;
const slip = () => target.querySelector<HTMLElement>('[data-testid="guess-slip"]');
const slipState = () => slip()?.dataset.state ?? 'gone';
const asks = () => (slip()?.textContent ?? '').includes(m.play_link_guess_note({ title: TITLE }));
const trackerWrites = () =>
	fetches.sent.filter((f) => f.method === 'POST' && f.path.startsWith('/api/account/update/'));
const recordedAsShow = () => stamps.filter((s) => s.kitsu_id === GUESS);

/** Home's guessed card clicked, its play answered with `answer`, then
 *  the player at the URL Home opened, once its reads have answered;
 *  `beforePlayer` runs as the player is about to open, and with
 *  `opened: false` the player is not waited for. */
async function playFromHome(
	answer: { own_listing?: boolean; guess_settle?: GuessSettle; episode_unverified?: boolean },
	{ beforePlayer, opened = true }: { beforePlayer?: () => void; opened?: boolean } = {}
) {
	setUrl('/');
	app = mount(HomePage, { target });
	await until(() => card() !== null, 'the Continue card');
	// Home's navigation lands on the player, which opens on the session:
	// Home records the watch only then.
	vi.mocked(goto).mockImplementationOnce(async (href) => openPlayerAt(href));
	card()!.click();
	await until(() => FakeEventSource.instances.length > 0, "the card's play");
	FakeEventSource.instances[0].dispatch(
		'done',
		wire<CreateSessionResponse>(
			sessionAnswer({
				session_id: 's-1',
				media_url: `${API_BASE}/s/s-1/file.mp4`,
				media_kind: 'mp4',
				...answer
			})
		)
	);
	await until(() => vi.mocked(goto).mock.calls.length > 0, 'the player to open');
	await until(() => stamps.length > 0, "Home's record of the watch");
	const href = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://127.0.0.1:31337');
	unmount(app);
	app = null;
	FakeEventSource.instances.length = 0;
	setParams({ id: href.pathname.split('/').at(-1)! });
	setUrl(href.pathname, Object.fromEntries(href.searchParams));
	beforePlayer?.();
	app = mount(PlayPage, { target });
	if (!opened) return;
	await openedPlayer();
}

/** The player mounted, once every read it makes has answered but the
 *  wait on the settle's read, which the case ends itself. */
async function openedPlayer() {
	await until(() => target.querySelector('a.np-link') !== null, 'the player');
	await fetches.settled('the player to settle', {
		except: (f) => f.path === '/api/refills/wait'
	});
}

describe('with the video sources switched off', () => {
	it('the play carries no settle, and the slip asks as it always has', async () => {
		await playFromHome({ own_listing: true });
		await until(asks, 'the slip asking');
		expect(fetches.sent.some((f) => f.path === '/api/refills/wait')).toBe(false);
	});
});

describe('with the video sources switched on', () => {
	it('a guess settled as the play answered asks nothing', async () => {
		await playFromHome({ own_listing: true, guess_settle: { state: 'settled' } });
		expect(slipState()).toBe('gone');
		// Home recorded the watch as the show.
		expect(recordedAsShow().length).toBeGreaterThan(0);
	});

	it('a guess nothing settles asks at once, writing nothing to the trackers', async () => {
		await playFromHome({ guess_settle: { state: 'ask' } });
		await until(asks, 'the slip asking', HOLD_MS / 2);
		expect(recordedAsShow()).toEqual([]);
		expect(trackerWrites()).toEqual([]);
	});

	it('holds the slip while the read runs; a read that lands withdraws the question and records the show', async () => {
		await playFromHome({ guess_settle: { state: 'settling', ticket: TICKET } });
		expect(slipState()).toBe('holding');
		expect(asks()).toBe(false);
		expect(recordedAsShow()).toEqual([]);
		expect(trackerWrites()).toEqual([]);

		endRead(true);
		await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
		// The episode the card played, as Home recorded it.
		expect(recordedAsShow()[0]).toMatchObject({ guess_row: CARD, episode: stamps[0].episode });
		await until(() => trackerWrites().length === TRACKERS.length, 'the trackers written');
		await until(() => slipState() === 'gone', 'the slip withdrawn');
	});

	it('records a settled episode playing with subtitles in place of the dub in the subtitles', async () => {
		// The show plays dubbed; this episode came with subtitles.
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('dub')))
		);
		await playFromHome(
			{ guess_settle: { state: 'settling', ticket: TICKET } },
			{
				beforePlayer: () =>
					setUrl(page.url.pathname, { ...Object.fromEntries(page.url.searchParams), audio: 'sub' })
			}
		);
		endRead(true);
		await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
		expect(recordedAsShow()[0]).toMatchObject({ mode: 'sub' });
	});

	it('a read that ends unsettled asks at once', async () => {
		await playFromHome({ guess_settle: { state: 'settling', ticket: TICKET } });
		expect(slipState()).toBe('holding');
		endRead(false);
		await until(asks, 'the slip asking', HOLD_MS / 2);
		// What is known was asked first, and said nothing.
		expect(knownAsks).toEqual([{ guess_row: CARD, kitsu_id: GUESS }]);
		expect(recordedAsShow()).toEqual([]);
		expect(trackerWrites()).toEqual([]);
	});

	it(
		'asks once the hold passes, and withdraws the question when the read lands late',
		async () => {
			await playFromHome({ guess_settle: { state: 'settling', ticket: TICKET } });
			const held = Date.now();
			await until(asks, 'the slip asking', HOLD_MS + 3000);
			expect(Date.now() - held).toBeGreaterThan(HOLD_MS / 2);
			expect(trackerWrites()).toEqual([]);

			endRead(true);
			await until(() => slipState() === 'gone', 'the slip withdrawn');
			await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
			await until(() => trackerWrites().length === TRACKERS.length, 'the trackers written');
		},
		HOLD_MS + 15_000
	);

	it('a read that landed before the show had loaded records the show once it has', async () => {
		let loaded: () => void = () => {};
		await playFromHome(
			{ guess_settle: { state: 'settling', ticket: TICKET } },
			{
				beforePlayer: () => {
					detailHeld = new Promise((resolve) => (loaded = resolve));
					endRead(true);
				},
				opened: false
			}
		);
		await until(
			() => fetches.sent.some((f) => f.path === '/api/refills/wait'),
			"the player's wait on the read"
		);
		await new Promise((r) => setTimeout(r, 50));
		expect(recordedAsShow()).toEqual([]);
		loaded();
		await openedPlayer();
		await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
		await until(() => trackerWrites().length === TRACKERS.length, 'the trackers written');
		expect(slipState()).toBe('gone');
	});

	it('a settle that landed before the show loaded is recorded when the viewer comes back to the session', async () => {
		let loaded: () => void = () => {};
		await playFromHome(
			{ guess_settle: { state: 'settling', ticket: TICKET } },
			{
				beforePlayer: () => {
					detailHeld = new Promise((resolve) => (loaded = resolve));
					endRead(true);
				},
				opened: false
			}
		);
		await until(
			() => fetches.sent.some((f) => f.path === '/api/play/guess-settle'),
			'the settle confirmed'
		);
		await new Promise((r) => setTimeout(r, 50));
		// The viewer leaves before the show loaded: nothing was recorded.
		unmount(app!);
		app = null;
		expect(recordedAsShow()).toEqual([]);
		loaded();
		detailHeld = null;

		// Back on the same session, the record is made.
		app = mount(PlayPage, { target });
		await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
		await until(() => trackerWrites().length === TRACKERS.length, 'the trackers written');
		await until(() => slipState() === 'gone', 'the slip withdrawn');
	});

	it('a due record is not made when the viewer comes back after the card was linked to another show', async () => {
		let loaded: () => void = () => {};
		await playFromHome(
			{ guess_settle: { state: 'settling', ticket: TICKET } },
			{
				beforePlayer: () => {
					detailHeld = new Promise((resolve) => (loaded = resolve));
					endRead(true);
				},
				opened: false
			}
		);
		await until(
			() => fetches.sent.some((f) => f.path === '/api/play/guess-settle'),
			'the settle confirmed'
		);
		await new Promise((r) => setTimeout(r, 50));
		unmount(app!);
		app = null;
		loaded();
		detailHeld = null;
		// Linked elsewhere meanwhile: the card's row records another show.
		knownNow = { state: 'ask' };
		knownAsks = [];

		app = mount(PlayPage, { target });
		await openedPlayer();
		await until(() => knownAsks.length > 0, 'what is known asked again');
		await fetches.settled('nothing more to send');
		expect(recordedAsShow()).toEqual([]);
		expect(trackerWrites()).toEqual([]);
	});

	it('a read the backend no longer remembers is settled by what is known, and records the show', async () => {
		await playFromHome({ guess_settle: { state: 'settling', ticket: TICKET } });
		knownNow = { state: 'settled' };
		endRead(false);
		await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
		await until(() => trackerWrites().length === TRACKERS.length, 'the trackers written');
		await until(() => slipState() === 'gone', 'the slip withdrawn');
		expect(asks()).toBe(false);
	});

	it('a read that lands after the card was linked to another show records nothing and asks', async () => {
		await playFromHome({ guess_settle: { state: 'settling', ticket: TICKET } });
		// The card's row records another show now: what is known says
		// nothing settles the guess.
		knownNow = { state: 'ask' };
		landRead(true);
		await until(asks, 'the slip asking', HOLD_MS / 2);
		expect(knownAsks).toEqual([{ guess_row: CARD, kitsu_id: GUESS }]);
		await fetches.settled('nothing more to send');
		expect(recordedAsShow()).toEqual([]);
		expect(trackerWrites()).toEqual([]);
	});

	it('a late settle of an episode the session could not verify writes no tracker', async () => {
		await playFromHome({
			guess_settle: { state: 'settling', ticket: TICKET },
			episode_unverified: true
		});
		endRead(true);
		await until(() => recordedAsShow().length > 0, 'the episode recorded as the show');
		await fetches.settled('the record to finish');
		expect(trackerWrites()).toEqual([]);
	});

	it('a player opened again on a settled session records nothing again', async () => {
		await playFromHome({ guess_settle: { state: 'settling', ticket: TICKET } });
		endRead(true);
		await until(() => trackerWrites().length === TRACKERS.length, 'the trackers written');
		const recorded = recordedAsShow().length;
		const written = trackerWrites().length;
		unmount(app!);
		app = mount(PlayPage, { target });
		await openedPlayer();
		await new Promise((r) => setTimeout(r, 50));
		expect(slipState()).toBe('gone');
		expect(recordedAsShow().length).toBe(recorded);
		expect(trackerWrites().length).toBe(written);
	});
});
