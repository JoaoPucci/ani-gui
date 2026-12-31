// Acceptance: every episode Kitsu lists has a tile on the show page.
//
// The pager took its end from the announced or the source's count, or,
// with neither, from a first page Kitsu lists in full. A list that went
// on past that count, or left out one of its first twelve, ended the
// pager with episodes still listed: 1 and 3-20 showed one page, and
// 13-20 had no tile. The pager now goes on to the last episode listed. A
// page of episodes not out yet stays away where the count kept it away,
// and no page is there with nothing on it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
import { m } from '../../src/lib/paraglide/messages';
import { fakeSteps } from '../../src/test/steps-fake';
import { watchPageFetches, type PageFetch } from './page-fetches';
import { animationsInFlight } from './stubs/element-animate';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (to: string) => {
		const url = new URL(to, 'http://app.test');
		setUrl(url.pathname, Object.fromEntries(url.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { rememberChoice } from '../../src/lib/versions/version-choice';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	VersionInfo
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { RefillEnded } from '../../src/lib/refill/refill';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '7401';
const TITLE = 'Listed Show';
const KITSU_PAGE = 20;
const OUT = '2019-01-01';
const NOT_OUT = '2199-01-01';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/anime/${KITSU_ID}`);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

function switchState(on: boolean) {
	factsSeen(`pager-listed-${on}-before`);
	factsSeen(`pager-listed-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await pause(5);
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const seq = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** What the page has asked of the network in this case. */
let fetches: ReturnType<typeof watchPageFetches>;
/** The requests the case holds on purpose, while it holds them, by
 *  path and the page of Kitsu's list asked. */
let holds = new Map<string, number>();
const holdKey = (path: string, query: URLSearchParams) => `${path}?${query.get('page') ?? ''}`;
const heldOnPurpose = (f: PageFetch) => holds.has(holdKey(f.path, f.query));
/** Waits for `until`, marking `request` held by the case meanwhile;
 *  the handler answers it after. */
async function holding(request: Request, until: Promise<unknown>) {
	const mine = holds;
	const { pathname, searchParams } = new URL(request.url);
	const key = holdKey(pathname, searchParams);
	mine.set(key, (mine.get(key) ?? 0) + 1);
	try {
		await until;
	} finally {
		const left = mine.get(key)! - 1;
		if (left > 0) mine.set(key, left);
		else mine.delete(key);
	}
}

/**
 * Waits for the page to come to rest: every request it sent is
 * answered and read, but for those the case holds, and nothing on the
 * page is moving, the tiles a change of page draws in or takes out
 * among them. An outgoing tile stays in the grid until its exit motion
 * ends, so the grid read before that holds two pages at once; and a
 * page whose read lands late is not on screen yet. Nothing here waits
 * a fixed time: under load a sleep ends first.
 */
async function atRest(what: string) {
	const deadline = Date.now() + 8000;
	for (;;) {
		await fetches.settled(what, { except: heldOnPurpose });
		await until(() => animationsInFlight() === 0, `${what} to stop moving`);
		// Anything sent while the motion was waited for is answered too.
		await fetches.settled(what, { except: heldOnPurpose });
		if (animationsInFlight() === 0) return;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what} to come to rest`);
	}
}

function answer(
	on: boolean,
	count: number | null,
	joined?: Show['joined']
): AvailabilityResponse | ShowOffer {
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return released;
	return {
		...released,
		known_upto: count ?? 0,
		also_playable: [],
		withheld: [],
		...(joined && { joined }),
		pending: false,
		revision: `r${count}`
	};
}

interface Show {
	/** The numbers Kitsu's list holds, in its order. */
	listed: number[];
	/** Ones Kitsu lists with neither title nor date, which the app leaves out
	 *  of the page that holds them. */
	bare?: number[];
	/** The announced total and the source's count. */
	announced?: number | null;
	count?: number | null;
	/** For a show still on air: the last episode the schedule has out.
	 *  Rows past it carry a date to come. */
	aired?: number;
	/** The last row whose date is gone by, where it is not `aired`. */
	datedTo?: number;
	/** Files that hold several episodes, drawn as one tile each with the
	 *  video sources on. */
	joined?: { first: number; last: number; secs: number }[];
	/** What the source's answer waits on. */
	held?: Promise<void>;
	/** The pages of Kitsu's list that fail, and what one waits on. */
	fails?: number[];
	/** A page of it served without its stills, and what they wait on. */
	stills?: { page: number; until: Promise<void> };
	late?: { page: number; until: Promise<void> };
	/** The show's copies. The answer names them with a reading behind it
	 *  that stays out. */
	versions?: VersionInfo[];
}

const STILLS = 71;

/** The pages of Kitsu's list asked for, each time one was. */
let asks: number[] = [];
const inOrder = (pages: number[]) => [...pages].sort((a, b) => a - b);

/** Opens the page and answers it for `show`. Returns the pages of
 *  Kitsu's list that were asked for. */
async function open(on: boolean, show: Show): Promise<Set<number>> {
	switchState(on);
	const asked = new Set<number>();
	const { listed, announced = null, count = null, aired, joined, held, versions, bare } = show;
	const datedTo = show.datedTo ?? aired;
	const { fails = [], late, stills } = show;
	asks = [];
	holds = new Map();
	fetches = watchPageFetches();
	const rows = listed.map((n) => ({
		id: `ep-${n}`,
		number: n,
		relative_number: n,
		canonical_title: `Episode ${n}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: datedTo !== undefined && n > datedTo ? NOT_OUT : OUT,
		season_number: null
	}));
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: announced,
				status: aired === undefined ? 'finished' : 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: aired ?? null,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
			const p = Number(new URL(request.url).searchParams.get('page') ?? '1');
			asked.add(p);
			asks.push(p);
			if (late?.page === p) await holding(request, late.until);
			if (fails.includes(p)) return errorAnswer(503);
			const served = rows
				.slice((p - 1) * KITSU_PAGE, p * KITSU_PAGE)
				.filter((r) => !bare?.includes(r.number));
			if (stills?.page !== p) return HttpResponse.json<KitsuEpisode[]>(served);
			if (asks.filter((q) => q === p).length === 1)
				return HttpResponse.json<KitsuEpisode[]>(served, {
					headers: { 'x-ani-gui-refill': String(STILLS) }
				});
			return HttpResponse.json<KitsuEpisode[]>(
				served.map((r) => ({
					...r,
					thumbnail: { original: `https://img1.ak.crunchyroll.com/still-${r.number}.jpg` }
				}))
			);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			if (held) await holding(request, held);
			return HttpResponse.json<AvailabilityResponse | ShowOffer>(
				{ ...answer(on, count, joined), ...(versions && { versions, pending: true }) },
				{ headers: versions ? { 'x-ani-gui-refill': '9' } : {} }
			);
		}),
		http.post(`${API_BASE}/api/refills/wait`, async ({ request }) => {
			await holding(request, stills?.until ?? new Promise<never>(() => {}));
			return HttpResponse.json<RefillEnded[]>([{ ticket: STILLS, landed: true }]);
		}),
		http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	app = mount(DetailPage, { target });
	// A page past the end draws none, and leads back.
	await until(() => tiles().length > 0 || previous()?.disabled === false, 'the episodes');
	await atRest('the episodes');
	return asked;
}

const pagerButton = (label: string) =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const next = () => pagerButton(m.detail_episodes_pager_next_aria_label());
const previous = () => pagerButton(m.detail_episodes_pager_previous_aria_label());
/** The episodes with a tile, as they stand on the page. */
const tiles = () =>
	Array.from(target.querySelectorAll('[data-ep-num]')).map((e) =>
		Number(e.getAttribute('data-ep-num'))
	);
/** The tiles with what Kitsu lists of their episode, its length. */
const titled = () =>
	Array.from(target.querySelectorAll('[data-ep-num]'))
		.filter((e) => e.textContent?.includes('24m'))
		.map((e) => Number(e.getAttribute('data-ep-num')));
/** The tiles that show a still. */
const pictured = () =>
	Array.from(target.querySelectorAll('[data-ep-num]'))
		.filter((e) => e.querySelector('img'))
		.map((e) => Number(e.getAttribute('data-ep-num')));
/** The tiles of episodes not out yet. */
const unaired = () =>
	Array.from(target.querySelectorAll('[data-ep-num]'))
		.filter((e) => e.querySelector('.ep-tile-unaired'))
		.map((e) => Number(e.getAttribute('data-ep-num')));
/** The tiles drawn dimmed, as an episode to check again. */
const dimmed = () =>
	Array.from(target.querySelectorAll('[data-ep-num]'))
		.filter((e) => e.querySelector('.ep-tile-recheck'))
		.map((e) => Number(e.getAttribute('data-ep-num')));
const range = () => (target.querySelector('.ep-range')?.textContent ?? '').trim();
async function press(button: HTMLButtonElement | null) {
	expect(button?.disabled).toBe(false);
	button!.click();
	flushSync();
	await atRest('the page turned to');
}
const jumpBox = () => target.querySelector<HTMLInputElement>('.jump-input')!;
async function jump(to: string) {
	jumpBox().value = to;
	jumpBox().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	jumpBox().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
	flushSync();
	await atRest(`the jump to ${to}`);
}
/** A browser puts the viewer in the box it refuses. */
const refusesAsBrowsersDo = () =>
	vi.spyOn(jumpBox(), 'reportValidity').mockImplementation(function (this: HTMLInputElement) {
		if (this.checkValidity()) return true;
		this.focus();
		return false;
	});
const audioButton = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
const jumpGo = () => jumpBox().form!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
function type(to: string) {
	jumpBox().value = to;
	jumpBox().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}
/** A jump as the viewer sends it: the browser holds back one the box's
 *  own limits refuse. */
async function submitJump(to: string) {
	type(to);
	jumpGo().click();
	flushSync();
	await atRest(`the jump to ${to}`);
}
/** Every page there is, pressing Next to the end. */
async function everyPage(): Promise<number[][]> {
	const pages = [tiles()];
	while (next() && !next()!.disabled) {
		await press(next());
		pages.push(tiles());
		if (pages.length > 30) throw new Error('the pager never ends');
	}
	return pages;
}

for (const on of [false, true]) {
	describe(`the show page's pager, with the switch ${on ? 'on' : 'off'}`, () => {
		it.each<[string, Show]>([
			['a gap on page 1', { listed: [1, ...seq(3, 20)] }],
			['a gap on page 2', { listed: [...seq(1, 12), ...seq(14, 40)] }],
			['a gap in a long list', { listed: [1, ...seq(3, 61), ...seq(63, 70)] }],
			['a gap wider than a page', { listed: [1, 2, ...seq(40, 45)] }],
			['more than was announced', { listed: seq(1, 24), announced: 12 }],
			["more than the source's count", { listed: seq(1, 24), announced: 24, count: 12 }],
			['more than either', { listed: seq(1, 45), announced: 5, count: 12 }],
			['far more than was announced', { listed: seq(1, 130), announced: 12 }]
		])('reaches every episode listed: %s', async (_what, show) => {
			const asked = await open(on, show);
			const pages = await everyPage();
			const seen = new Set(pages.flat());
			expect(show.listed.filter((n) => !seen.has(n))).toEqual([]);
			// In order on each page, whichever read brought them.
			for (const there of pages) expect(there).toEqual([...there].sort((a, b) => a - b));
			// No page is empty, the last one included.
			expect(pages.filter((tilesThere) => tilesThere.length === 0)).toEqual([]);
			// Kitsu is asked for the pages these hold, and the one a turn
			// reads ahead.
			const lastPage = Math.ceil(Math.max(...show.listed) / 12);
			expect(Math.max(...asked)).toBeLessThanOrEqual(Math.ceil(((lastPage + 1) * 12) / KITSU_PAGE));
		});

		it("dims the tiles past the source's count, and none within it", async () => {
			await open(on, { listed: seq(1, 24), announced: 24, count: 12 });
			expect(tiles()).toEqual(seq(1, 12));
			expect(dimmed()).toEqual([]);
			await press(next());
			expect(tiles()).toEqual(seq(13, 24));
			expect(dimmed()).toEqual(seq(13, 24));
			await press(previous());
			expect(tiles()).toEqual(seq(1, 12));
			expect(dimmed()).toEqual([]);
		});

		it('ends at the last episode of a list no count is known for', async () => {
			await open(on, { listed: seq(1, 12) });
			await until(() => next() === null || next()!.disabled, 'the end of the list');
			expect(tiles()).toEqual(seq(1, 12));
		});

		it('goes past the pages a stray number leaves empty, and back', async () => {
			await open(on, { listed: [...seq(1, 8), 99] });
			await press(next());
			expect(tiles()).toEqual([99]);
			expect(next()!.disabled).toBe(true);
			await press(previous());
			expect(tiles()).toEqual(seq(1, 8));
		});

		it('has no page for episodes that are not out, past the count that ended it', async () => {
			// 60 listed, 12 out, on air. Twelve is all the source plays.
			await open(on, { listed: seq(1, 60), count: 12, aired: 12 });
			expect(await everyPage()).toEqual([seq(1, 12)]);
		});

		it('ends with the page of the last episode out of a long show on air', async () => {
			// The source is behind: 26 out, 12 play, 100 listed.
			await open(on, { listed: seq(1, 100), count: 12, aired: 26 });
			expect(await everyPage()).toEqual([seq(1, 12), seq(13, 24), seq(25, 36)]);
		});

		it('keeps the announced pages of a show on air', async () => {
			await open(on, { listed: seq(1, 60), announced: 24, count: 12, aired: 12 });
			expect(await everyPage()).toEqual([seq(1, 12), seq(13, 24)]);
		});

		it("adds none for a list numbered on from an earlier season's", async () => {
			await open(on, { listed: seq(13, 24), announced: 12, count: 12 });
			expect(await everyPage()).toEqual([seq(1, 12)]);
		});

		it.each([13, null])(
			'adds none for one numbered on from a season one shorter, the source having %s',
			async (count) => {
				await open(on, { listed: seq(13, 25), announced: 13, count });
				expect(await everyPage()).toEqual([seq(1, 12), [13]]);
			}
		);

		it('takes no air date from a list numbered on, as Kitsu dates its own episodes', async () => {
			// Six of twelve out. Kitsu's 13 to 18, all dated, are those six.
			await open(on, { listed: seq(13, 18), datedTo: 18, aired: 6, announced: 12, count: 6 });
			expect(tiles()).toEqual(seq(1, 12));
			expect(unaired()).toEqual(seq(7, 12));
		});

		it.each([
			[12, 10],
			[null, 10],
			[24, 12]
		])('adds none for one with %s announced where the source has %s', async (announced, count) => {
			await open(on, { listed: seq(13, 36), announced, count });
			expect((await everyPage()).length).toBe(1);
		});

		it('reaches the last episode of a list that leaves out the first', async () => {
			await open(on, { listed: seq(2, 13), announced: 12 });
			expect(await everyPage()).toEqual([seq(1, 12), [13]]);
		});

		it('goes back to the last page there is from one past the end', async () => {
			setUrl(`/anime/${KITSU_ID}`, { page: '50' });
			await open(on, { listed: seq(1, 24), announced: 24 });
			await press(previous());
			expect(tiles()).toEqual(seq(13, 24));
		});

		it('has no page for episodes that are not out, past a gap in a list nothing counts', async () => {
			await open(on, { listed: [1, ...seq(3, 24)], aired: 8 });
			expect(await everyPage()).toEqual([[1, ...seq(3, 12)]]);
		});

		it('has no page for episodes that are not out, where the last one out is not listed', async () => {
			await open(on, { listed: [...seq(1, 48), ...seq(56, 76)], count: 21, aired: 50 });
			expect(await everyPage()).toEqual([seq(1, 12), seq(13, 24), seq(25, 36), seq(37, 48)]);
		});

		it('refuses a jump past every episode listed', async () => {
			await open(on, { listed: seq(1, 130), announced: 12 });
			expect(Number(jumpBox().max)).toBe(40);
			await jump('500');
			expect(jumpBox().validity.rangeOverflow).toBe(true);
			expect(tiles()).toEqual(seq(1, 12));
		});

		it('names no total the list goes past', async () => {
			await open(on, { listed: seq(1, 24), announced: 12 });
			await press(next());
			expect(range()).toBe(m.detail_episodes_range_page({ page: '2' }));
		});

		it('follows a jump held back once the source says the show goes on', async () => {
			let land!: () => void;
			const held = new Promise<void>((r) => (land = r));
			await open(on, { listed: [1, ...seq(3, 30)], count: 60, held });
			await jump('50');
			expect(tiles()).toEqual(seq(25, 30));
			land();
			// The page left behind goes once the new one is in.
			await until(() => tiles().includes(50) && !tiles().includes(25), "episode 50's tile");
			expect(tiles()).toEqual(seq(49, 60));
		});

		it.each([null, 12])(
			"stays on the episode a jump found when the source's answer has %s",
			async (count) => {
				let land!: () => void;
				const held = new Promise<void>((r) => (land = r));
				const asked = await open(on, { listed: [1, ...seq(3, 130)], count, held });
				await jump('100');
				expect(tiles()).toEqual(seq(97, 108));
				const before = [...asked];
				land();
				await atRest('the read held back');
				expect(tiles()).toEqual(seq(97, 108));
				expect([...asked]).toEqual(before);
			}
		);

		it('jumps past a page of the list that lacks an episode', async () => {
			await open(on, { listed: seq(1, 130), bare: [15] });
			await jump('100');
			expect(tiles()).toEqual(seq(97, 108));
		});

		it('goes back to the list from a page past its end, with nothing counting it', async () => {
			setUrl(`/anime/${KITSU_ID}`, { page: '50' });
			await open(on, { listed: seq(1, 24) });
			await press(previous());
			expect(tiles()).toEqual(seq(13, 24));
		});

		it("names no total the source's count goes past", async () => {
			await open(on, { listed: seq(1, 12), announced: 12, count: 24 });
			await press(next());
			expect(range()).toBe(m.detail_episodes_range_page({ page: '2' }));
		});
	});
}

for (const on of [false, true]) {
	describe(`the show page's jump box, with the switch ${on ? 'on' : 'off'}`, () => {
		it.each([
			['what is announced', { announced: 48 }],
			['what the source has', { count: 48 }]
		])('takes an episode listed further on than was read, past %s', async (_what, count) => {
			await open(on, { listed: seq(1, 100), ...count });
			await submitJump('70');
			expect(tiles()).toEqual(seq(61, 72));
		});

		it('finds one a gap put earlier in the list', async () => {
			await open(on, { listed: [...seq(1, 20), ...seq(60, 100)], announced: 48 });
			await submitJump('90');
			expect(tiles()).toEqual(seq(85, 96));
		});

		it('refuses one the list does not have, as the box did', async () => {
			await open(on, { listed: seq(1, 48), announced: 48 });
			await submitJump('70');
			expect(tiles()).toEqual(seq(1, 12));
			expect(jumpBox().validity.rangeOverflow).toBe(true);
			expect(jumpBox().value).toBe('70');
			expect(asks.length).toBeLessThanOrEqual(10);
		});

		it('turns to the last page for one past the end of a list nothing counts', async () => {
			await open(on, { listed: seq(1, 130) });
			await submitJump('500');
			expect(titled()).toEqual(seq(121, 130));
		});

		describe('while a jump looks for its episode', () => {
			let land: () => void;
			beforeEach(async () => {
				const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
				await open(on, { listed: seq(1, 100), announced: 48, late });
				await submitJump('70');
			});

			it('drops it when the page is turned', async () => {
				await press(next());
				land();
				await atRest('the read held back');
				expect(tiles()).toEqual(seq(13, 24));
			});

			it('takes no second one of it', async () => {
				expect(jumpGo().disabled).toBe(true);
				land();
				await atRest('the read held back');
				expect(tiles()).toEqual(seq(61, 72));
				expect(asks.filter((p) => p === 4)).toEqual([4]);
			});

			it('goes by the later jump', async () => {
				await submitJump('5');
				land();
				await atRest('the read held back');
				expect(tiles()).toEqual(seq(1, 12));
			});

			it('drops it for another number typed, and keeps that one', async () => {
				type('3');
				expect(jumpGo().disabled).toBe(false);
				land();
				await atRest('the read held back');
				expect(tiles()).toEqual(seq(1, 12));
				expect(jumpBox().value).toBe('3');
			});
		});

		it('takes no focus back to refuse a jump the viewer has moved on from', async () => {
			let land!: () => void;
			const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
			await open(on, { listed: seq(1, 48), announced: 48, late });
			await submitJump('70');
			refusesAsBrowsersDo();
			next()!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
			next()!.focus();
			land();
			await atRest('the read held back');
			expect(document.activeElement).toBe(next()!);
			expect(jumpBox().value).toBe('70');
			expect(tiles()).toEqual(seq(1, 12));
		});

		it('leaves the keys to the page while it looks', async () => {
			const late = { page: 4, until: new Promise<void>(() => {}) };
			await open(on, { listed: seq(1, 48), announced: 48, late });
			jumpGo().focus();
			await submitJump('70');
			expect(jumpGo().disabled).toBe(true);
			expect(document.activeElement).not.toBe(jumpBox());
		});

		it('puts the viewer back in the box to refuse a jump they wait for', async () => {
			await open(on, { listed: seq(1, 48), announced: 48 });
			refusesAsBrowsersDo();
			jumpGo().focus();
			await submitJump('70');
			expect(document.activeElement).toBe(jumpBox());
		});

		it('goes by the later jump as the answer the first waits for lands', async () => {
			let land!: () => void;
			let answerNow!: () => void;
			const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
			const held = new Promise<void>((r) => (answerNow = r));
			const joined = [{ first: 24, last: 25, secs: 2868 }];
			await open(on, { listed: seq(1, 100), announced: 48, count: 48, joined, late, held });
			await submitJump('25');
			await submitJump('70');
			answerNow();
			await atRest("the source's answer");
			land();
			await atRest('the read held back');
			expect(tiles()).toEqual(seq(61, 72));
		});

		it.runIf(on)('goes back to an earlier jump once the later is refused', async () => {
			let answerNow!: () => void;
			const held = new Promise<void>((r) => (answerNow = r));
			const joined = [{ first: 24, last: 25, secs: 2868 }];
			await open(on, { listed: seq(1, 48), announced: 48, count: 48, joined, held });
			await submitJump('25');
			await submitJump('70');
			expect(tiles()[0]).toBe(25);
			answerNow();
			await atRest("the source's answer");
			expect(tiles()[0]).toBe(13);
		});

		it.runIf(on)(
			'goes back to an earlier jump after another audio is picked meanwhile',
			async () => {
				let answerNow!: () => void;
				let land!: () => void;
				const held = new Promise<void>((r) => (answerNow = r));
				const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
				const joined = [{ first: 24, last: 25, secs: 2868 }];
				await open(on, { listed: seq(1, 48), announced: 48, count: 48, joined, held, late });
				await submitJump('25');
				await submitJump('70');
				audioButton('DUB').click();
				flushSync();
				await atRest('the page');
				answerNow();
				await atRest("the source's answer");
				land();
				await atRest('the read held back');
				expect(tiles()[0]).toBe(13);
			}
		);

		it.runIf(on)('turns for an earlier jump whose answer lands meanwhile', async () => {
			let answerNow!: () => void;
			let land!: () => void;
			const held = new Promise<void>((r) => (answerNow = r));
			const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
			const joined = [{ first: 24, last: 25, secs: 2868 }];
			await open(on, { listed: seq(1, 100), announced: 48, count: 48, joined, held, late });
			await submitJump('25');
			await submitJump('70');
			answerNow();
			await atRest("the source's answer");
			expect(tiles()[0]).toBe(13);
			// The later jump is still looked for.
			expect(jumpGo().disabled).toBe(true);
			land();
			await atRest('the read held back');
			expect(tiles()).toEqual(seq(61, 72));
		});

		it('drops a jump when the show is opened again meanwhile', async () => {
			let land!: () => void;
			const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
			await open(on, { listed: seq(1, 100), announced: 48, late });
			await submitJump('30');
			expect(tiles()).toEqual(seq(25, 36));
			await submitJump('70');
			setUrl(`/anime/${KITSU_ID}`);
			flushSync();
			await atRest('the page');
			expect(tiles()).toEqual(seq(1, 12));
			land();
			await atRest('the read held back');
			expect(tiles()).toEqual(seq(1, 12));
			expect(jumpGo().disabled).toBe(false);
		});

		it.each(['70.5', '99999', '0', '-5'])('refuses %s without a look', async (to) => {
			await open(on, { listed: seq(1, 48), announced: 48 });
			const before = [...asks];
			await submitJump(to);
			expect(tiles()).toEqual(seq(1, 12));
			expect(jumpBox().value).toBe(to);
			expect(asks).toEqual(before);
		});
	});

	describe(`the pages of Kitsu's list read past a page, with the switch ${on ? 'on' : 'off'}`, () => {
		const openAt = async (p: number, show: Show) => {
			setUrl(`/anime/${KITSU_ID}`, { page: String(p) });
			await open(on, show);
		};

		it.each([
			['is short of', 60, [58, 59, 60]],
			['goes past', 56, [60]],
			['has a hole before', 57, [45, 58, 59, 60]]
		])('finds the episode listed after a page that %s its count', async (_what, count, bare) => {
			await openAt(5, { listed: seq(1, 61), count, announced: count, bare });
			await press(next());
			expect(tiles()).toEqual([61]);
		});

		it.each([57, 60])('finds the episode listed after a count of %s', async (count) => {
			await openAt(5, { listed: seq(1, 61), announced: count, count });
			expect(inOrder(asks)).toEqual([2, 3, 4]);
			await press(next());
			expect(tiles()).toEqual([61]);
		});

		it('finds it when the count comes in after the page and goes past what was announced', async () => {
			let land!: () => void;
			const held = new Promise<void>((r) => (land = r));
			await openAt(5, { listed: seq(1, 61), announced: 48, count: 60, held });
			land();
			await atRest('the read held back');
			await press(next());
			expect(tiles()).toEqual([61]);
			expect(asks.filter((p) => p === 4)).toEqual([4]);
		});

		it('asks once for what is after the count, and shows no page for nothing', async () => {
			await openAt(5, { listed: seq(1, 60), announced: 60, count: 60 });
			expect(next()?.disabled).toBe(true);
			expect(inOrder(asks)).toEqual([2, 3, 4]);
		});

		it('asks again for what failed only when the page is opened again', async () => {
			await openAt(5, { listed: seq(1, 61), announced: 60, count: 60, fails: [4] });
			expect(next()?.disabled).toBe(true);
			expect(target.textContent).not.toContain(m.detail_episodes_error_message());
			expect(asks.filter((p) => p === 4)).toEqual([4]);
			await press(previous());
			await press(next());
			expect(asks.filter((p) => p === 4)).toEqual([4, 4]);
		});

		it('brings the episodes a wide gap put earlier in the list', async () => {
			await openAt(7, { listed: [...seq(1, 12), ...seq(60, 100)] });
			expect(titled()).toEqual(seq(73, 84));
		});

		it('brings them where the count draws the page', async () => {
			await openAt(7, { listed: [...seq(1, 12), ...seq(60, 100)], announced: 84, count: 84 });
			expect(tiles()).toEqual(seq(73, 84));
			expect(titled()).toEqual(seq(73, 84));
		});

		it('brings them where the count ends on the page, with none of its own listed', async () => {
			await openAt(9, { listed: [...seq(1, 20), ...seq(100, 120)], announced: 100, count: 100 });
			// Past the count a tile is drawn only for a row read, and says it
			// is not listed yet in place of its length.
			expect(tiles()).toEqual(seq(97, 108));
			expect(titled()).toEqual([100]);
		});

		it('adds them to the ones drawn, on the page opened', async () => {
			let land!: () => void;
			const late = { page: 2, until: new Promise<void>((r) => (land = r)) };
			await openAt(6, { listed: [...seq(1, 12), ...seq(40, 200)], late });
			expect(tiles()).toEqual(seq(68, 72));
			land();
			await until(() => tiles().includes(61), "episode 61's tile");
			expect(tiles()).toEqual(seq(61, 72));
			expect(page.url.searchParams.get('page')).toBe('6');
		});

		it('finds them on a page turned to while a read of the one before is out', async () => {
			let land!: () => void;
			const late = { page: 3, until: new Promise<void>((r) => (land = r)) };
			await openAt(8, { listed: [...seq(1, 12), ...seq(60, 300)], late });
			await press(previous());
			land();
			await atRest('the read held back');
			expect(titled()).toEqual(seq(73, 84));
		});

		it('shows the stills they were served without, once those land', async () => {
			let land!: () => void;
			const stills = { page: 2, until: new Promise<void>((r) => (land = r)) };
			await openAt(7, { listed: [...seq(1, 12), ...seq(60, 100)], stills });
			expect(pictured()).toEqual([]);
			land();
			await until(() => pictured().length > 0, 'a still', 1500);
			expect(pictured()).toEqual(seq(73, 84));
		});

		it('shows them on a page turned to before they land', async () => {
			let land!: () => void;
			const stills = { page: 4, until: new Promise<void>((r) => (land = r)) };
			await openAt(5, { listed: seq(1, 80), announced: 60, count: 60, stills });
			await press(next());
			land();
			await until(() => pictured().length > 0, 'a still', 1500);
			expect(pictured()).toEqual(seq(61, 72));
		});

		it('finds the first episode of a list numbered from 1001 in eight reads at most', async () => {
			await openAt(84, { listed: seq(1001, 1100) });
			expect(titled()).toEqual(seq(1001, 1008));
			// The page's own two and no more than eight, each asked once.
			expect(asks.length).toBeGreaterThan(2);
			expect(asks.length).toBeLessThanOrEqual(10);
			expect(new Set(asks).size).toBe(asks.length);
		});

		it('asks for nothing more for a list without gaps', async () => {
			await openAt(9, { listed: seq(1, 200) });
			expect(inOrder(asks)).toEqual([5, 6]);
		});

		it('finds nothing past the end of a list its count goes past, each page asked once', async () => {
			await openAt(14, { listed: seq(1, 106), count: 161 });
			expect(tiles()).toEqual(seq(157, 161));
			expect(titled()).toEqual([]);
			// The page's own two and no more than eight, each asked once.
			expect(asks.length).toBeLessThanOrEqual(10);
			expect(new Set(asks).size).toBe(asks.length);
		});
	});
}

describe("the show page's pager over a file that holds two episodes", () => {
	it('follows a jump to the tile the copy picked after it has', async () => {
		rememberChoice(KITSU_ID, 'standard');
		await open(true, {
			listed: seq(1, 30),
			count: 30,
			joined: [{ first: 12, last: 13, secs: 2868 }],
			versions: [
				{ kind: 'uncensored', show_key: 'listing:listed-uncensored-1' },
				{ kind: 'standard', show_key: 'listing:listed-2' }
			]
		});
		await jump('13');
		expect(tiles()).toEqual(seq(1, 12));
		const uncensored = Array.from(target.querySelectorAll<HTMLElement>('[role="radio"]')).find(
			(e) => e.textContent?.trim() === m.detail_version_uncensored()
		);
		uncensored!.click();
		flushSync();
		await until(() => tiles().includes(13) && !tiles().includes(1), "episode 13's tile", 1500);
		expect(tiles()).toEqual(seq(13, 24));
	});

	it('has no page for the second one alone, with no count known', async () => {
		const joined = [{ first: 24, last: 25, secs: 2868 }];
		await open(true, { listed: seq(1, 25), joined });
		expect(await everyPage()).toEqual([seq(1, 12), seq(13, 24)]);
	});

	it('has no page for the second one alone, whose tile is the first one', async () => {
		const joined = [{ first: 12, last: 13, secs: 2868 }];
		await open(true, { listed: seq(1, 13), count: 13, joined });
		expect(await everyPage()).toEqual([seq(1, 12)]);
	});
});
