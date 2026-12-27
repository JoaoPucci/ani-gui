// Acceptance: every episode Kitsu lists has a card in the player's strip.
//
// The strip's pager ended at the source's or the announced count, and with
// neither it was there only while the first five were listed. A list that
// went on past the count, or left out one of the first five, had episodes
// with no card: 1 and 3-20 showed 1, 3, 4 and 5 and no pager. The strip
// now goes on to the last episode listed that is out, by the show page's
// rules ($lib/detail/episode-pager), and asks Kitsu for as little.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { setParams, setUrl, page } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { fakeSteps } from '../../src/test/steps-fake';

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

import PlayRoute from './PlayRoute.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { availabilityAnswer, errorAnswer } from '../answers';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { ShowOffer } from '../../src/lib/availability/offer';

const KITSU_ID = '7402';
const KITSU_PAGE = 20;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	setParams({ id: KITSU_ID });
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
	factsSeen(`strip-listed-${on}-before`);
	factsSeen(`strip-listed-${on}`);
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

interface Show {
	/** The numbers Kitsu's list holds, in its order. */
	listed: number[];
	/** The announced total and the source's count. */
	announced?: number | null;
	count?: number | null;
	/** For a show still on air: the last episode the schedule has out. */
	aired?: number;
	/** The last row whose date is gone by, where it is not `aired`. */
	datedTo?: number;
	/** The episode playing. */
	playing?: number;
	/** A page of Kitsu's list that answers only once `until` does. */
	late?: { page: number; until: Promise<void> };
	/** Rows Kitsu gives neither title nor date, which are not served. */
	bare?: number[];
	/** A page of it that fails, each time or the first. */
	fails?: number;
	failsOnce?: number;
}

/** The pages of Kitsu's list asked for, each time one was. */
let asks: number[] = [];

async function open(on: boolean, show: Show) {
	switchState(on);
	asks = [];
	const { listed, announced = null, count = null, aired, playing = 1, late, fails, bare } = show;
	const { failsOnce } = show;
	const datedTo = show.datedTo ?? aired;
	const rows: KitsuEpisode[] = listed.map((n) => ({
		id: `ep-${n}`,
		number: n,
		relative_number: n,
		canonical_title: `Title ${n}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: datedTo !== undefined && n > datedTo ? '2199-01-01' : '2019-01-01',
		season_number: null
	}));
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	const answer: AvailabilityResponse | ShowOffer = on
		? {
				...released,
				known_upto: count ?? 0,
				also_playable: [],
				withheld: [],
				pending: false,
				revision: `r${count}`
			}
		: released;
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: String(playing), kind: 'mp4' });
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Listed Show', 12),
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
			asks.push(p);
			const first = asks.filter((q) => q === p).length === 1;
			if (late?.page === p) await late.until;
			if (fails === p || (failsOnce === p && first)) return errorAnswer(503);
			return HttpResponse.json<KitsuEpisode[]>(
				rows
					.slice((p - 1) * KITSU_PAGE, p * KITSU_PAGE)
					.filter((r) => !bare?.includes(r.number ?? 0))
			);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse | ShowOffer>(answer)
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	app = mount(PlayRoute, { target });
	// None is drawn while the page that brings them waits.
	await until(() => cards().length > 0 || (!!late && asks.includes(late.page)), 'the cards');
	await pause(200);
}

const cards = () =>
	Array.from(target.querySelectorAll('li[data-ep-num]')).map((e) =>
		Number(e.getAttribute('data-ep-num'))
	);
/** The cards with what Kitsu lists of their episode, its title. */
const titled = () =>
	Array.from(target.querySelectorAll('li[data-ep-num]'))
		.filter((e) => e.textContent?.includes('Title '))
		.map((e) => Number(e.getAttribute('data-ep-num')));
const pagerButton = (label: string) =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const next = () => pagerButton(m.play_episodes_pager_next_aria_label());
const previous = () => pagerButton(m.play_episodes_pager_previous_aria_label());
const range = () => (target.querySelector('.ep-range')?.textContent ?? '').trim();
const jumpBox = () => target.querySelector<HTMLInputElement>('.jump-input')!;
/** A browser puts the viewer in the box it refuses. */
const refusesAsBrowsersDo = () =>
	vi.spyOn(jumpBox(), 'reportValidity').mockImplementation(function (this: HTMLInputElement) {
		if (this.checkValidity()) return true;
		this.focus();
		return false;
	});
const jumpGo = () => jumpBox().form!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
function type(to: string) {
	jumpBox().value = to;
	jumpBox().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}
/** A jump as the viewer sends it: the browser holds back one the form
 *  refuses. */
async function jump(to: string) {
	type(to);
	jumpGo().click();
	flushSync();
	await pause(400);
}
async function press(button: HTMLButtonElement | null) {
	expect(button?.disabled).toBe(false);
	button!.click();
	flushSync();
	await pause(80);
}
/** Every page there is, pressing Next until it is off or gone. */
async function everyPage(): Promise<number[][]> {
	const out = [cards()];
	while (next() && !next()!.disabled && out.length < 40) {
		await press(next());
		out.push(cards());
	}
	return out;
}

for (const on of [false, true]) {
	describe(`the player's strip, with the switch ${on ? 'on' : 'off'}`, () => {
		it('goes on past a gap in the first cards, with nothing counting the list', async () => {
			await open(on, { listed: [1, ...seq(3, 20)] });
			expect(await everyPage()).toEqual([[1, 3, 4, 5], seq(6, 10), seq(11, 15), seq(16, 20)]);
		});

		it.each([
			['announced', { announced: 12 }],
			['the source has', { count: 12 }]
		])('goes on past the count of what is %s', async (_what, count) => {
			await open(on, { listed: seq(1, 24), ...count });
			expect((await everyPage()).flat()).toEqual(seq(1, 24));
		});

		it('finds the episode listed after a count that ends with a page of the list', async () => {
			await open(on, { listed: seq(1, 21), announced: 20, playing: 18 });
			expect(cards()).toEqual(seq(16, 20));
			await press(next());
			expect(cards()).toEqual([21]);
			expect(asks).toEqual([1, 2]);
		});

		it('finds it where the last rows before it are bare', async () => {
			await open(on, { listed: seq(1, 21), announced: 20, count: 20, playing: 18, bare: [19, 20] });
			await press(next());
			expect(titled()).toEqual([21]);
		});

		it.each([
			['12', 12, 1, [1]],
			['18, at its end', 18, 18, [1]],
			['24', 24, 3, [1]],
			['24, past its middle', 24, 22, [2, 1]]
		])('asks for no more of a show of %s', async (_what, length, playing, pages) => {
			await open(on, { listed: seq(1, length), announced: length, count: length, playing });
			await pause(200);
			expect(asks).toEqual(pages);
		});

		it('brings the episodes a wide gap put earlier in the list', async () => {
			await open(on, { listed: [...seq(1, 12), ...seq(60, 100)], playing: 73 });
			await pause(300);
			expect(titled()).toEqual(seq(71, 75));
			expect(asks.length).toBeLessThanOrEqual(10);
			expect(new Set(asks).size).toBe(asks.length);
		});

		it('brings them where the count draws the page', async () => {
			const listed = [...seq(1, 12), ...seq(60, 100)];
			await open(on, { listed, announced: 84, count: 84, playing: 73 });
			await pause(300);
			expect(titled()).toEqual(seq(71, 75));
		});

		it('adds no page for a list numbered on from a season one shorter', async () => {
			await open(on, { listed: seq(13, 25), announced: 13, count: 13 });
			expect(await everyPage()).toEqual([seq(1, 5), seq(6, 10), seq(11, 13)]);
			expect(titled()).toEqual([]);
		});

		it("names the episode playing by none of a list numbered on's rows", async () => {
			// Kitsu's row of the episode names it where the list is numbered from 1.
			await open(on, { listed: seq(1, 13), announced: 13, count: 13, playing: 13 });
			expect(target.textContent).toContain('Title 13');
			expect(document.title).toContain('Title 13');
			unmount(app!);
			app = null;
			await open(on, { listed: seq(13, 25), announced: 13, count: 13, playing: 13 });
			expect(cards()).toContain(13);
			expect(target.textContent).not.toContain('Title 13');
			expect(document.title).not.toContain('Title 13');
		});

		it('takes no air date from a list numbered on, as Kitsu dates its own episodes', async () => {
			await open(on, { listed: seq(13, 18), datedTo: 18, aired: 6, announced: 12, count: 6 });
			await press(next());
			const cardsNotOut = Array.from(target.querySelectorAll('li[data-ep-num]'))
				.filter((e) => e.querySelector('.ep-card-unaired'))
				.map((e) => Number(e.getAttribute('data-ep-num')));
			expect(cardsNotOut).toEqual(seq(7, 10));
		});

		it('takes no air date from a list numbered on, opened on a later page of it', async () => {
			// Thirty-six counted, numbered on from 37: the strip at 28 reads
			// Kitsu's second page, 57 to 72, all dated as out. Its first page
			// is slow, and the second says what the list is by itself.
			let firstPage = () => {};
			const held = new Promise<void>((r) => (firstPage = r));
			await open(on, {
				listed: seq(37, 72),
				datedTo: 72,
				aired: 28,
				announced: 36,
				count: 36,
				playing: 28,
				late: { page: 1, until: held }
			});
			const notOut = () =>
				Array.from(target.querySelectorAll('li[data-ep-num]'))
					.filter((e) => e.querySelector('.ep-card-unaired'))
					.map((e) => Number(e.getAttribute('data-ep-num')));
			await until(() => cards().length > 0, 'the cards');
			expect(cards()).toEqual(seq(26, 30));
			expect(notOut()).toEqual([29, 30]);
			firstPage();
			await pause(200);
			expect(notOut()).toEqual([29, 30]);
		});

		it('has no page of episodes that are not out past a count', async () => {
			await open(on, { listed: seq(1, 24), count: 8, aired: 9 });
			expect((await everyPage()).map((p) => p[0])).toEqual([1, 6]);
		});

		it('has no page with nothing on it, with nothing counting the list', async () => {
			await open(on, { listed: seq(1, 20) });
			expect(await everyPage()).toEqual([seq(1, 5), seq(6, 10), seq(11, 15), seq(16, 20)]);
			await press(previous());
			expect(cards()).toEqual(seq(11, 15));
		});

		it('names no total the list goes past', async () => {
			await open(on, { listed: [1, ...seq(3, 24)], announced: 12 });
			expect(range()).toBe(m.play_episodes_range_page({ page: '1' }));
		});

		it('jumps to an episode listed further on than was read', async () => {
			await open(on, { listed: seq(1, 100), announced: 48 });
			await jump('70');
			expect(cards()).toEqual(seq(66, 70));
		});

		it('refuses a jump past the end once the list has no such episode', async () => {
			await open(on, { listed: seq(1, 48), announced: 48 });
			await jump('70');
			expect(cards()).toEqual(seq(1, 5));
			expect(jumpBox().validity.rangeOverflow).toBe(true);
			expect(asks.length).toBeLessThanOrEqual(10);
		});

		describe('while a jump looks for its episode', () => {
			let land: () => void;
			const looking = async () => {
				const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
				await open(on, { listed: seq(1, 100), announced: 48, late });
				await jump('70');
			};

			it('takes no second one of it', async () => {
				await looking();
				expect(jumpGo().disabled).toBe(true);
				land();
				await pause(300);
				expect(cards()).toEqual(seq(66, 70));
				expect(asks.filter((p) => p === 4)).toEqual([4]);
			});

			it('goes by the later jump', async () => {
				await looking();
				await jump('5');
				land();
				await pause(300);
				expect(cards()).toEqual(seq(1, 5));
			});

			it('drops it for another number typed, and keeps that one', async () => {
				await looking();
				type('3');
				expect(jumpGo().disabled).toBe(false);
				land();
				await pause(300);
				expect(cards()).toEqual(seq(1, 5));
				expect(jumpBox().value).toBe('3');
			});

			it('keeps it as playback goes on to the next cards', async () => {
				const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
				await open(on, { listed: seq(1, 100), announced: 48, late, playing: 5 });
				await jump('70');
				setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '6', kind: 'mp4' });
				flushSync();
				await pause(200);
				expect(cards()).toEqual(seq(6, 10));
				land();
				await pause(300);
				expect(cards()).toEqual(seq(66, 70));
			});
		});

		it.each(['70.5', '99999', '0', '-5'])('refuses %s without a look', async (to) => {
			await open(on, { listed: seq(1, 48), announced: 48 });
			const before = [...asks];
			await jump(to);
			expect(cards()).toEqual(seq(1, 5));
			expect(jumpBox().value).toBe(to);
			expect(asks).toEqual(before);
		});

		it('takes no focus back to refuse a jump the viewer has moved on from', async () => {
			let land!: () => void;
			const late = { page: 4, until: new Promise<void>((r) => (land = r)) };
			await open(on, { listed: seq(1, 48), announced: 48, late });
			await jump('70');
			refusesAsBrowsersDo();
			next()!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
			next()!.focus();
			land();
			await pause(300);
			expect(document.activeElement).toBe(next()!);
			expect(jumpBox().value).toBe('70');
			expect(cards()).toEqual(seq(1, 5));
		});

		it('leaves the keys to the page while it looks', async () => {
			const late = { page: 4, until: new Promise<void>(() => {}) };
			await open(on, { listed: seq(1, 48), announced: 48, late });
			jumpGo().focus();
			await jump('70');
			expect(jumpGo().disabled).toBe(true);
			expect(document.activeElement).not.toBe(jumpBox());
		});

		it('puts the viewer back in the box to refuse a jump they wait for', async () => {
			await open(on, { listed: seq(1, 48), announced: 48 });
			refusesAsBrowsersDo();
			jumpGo().focus();
			await jump('70');
			await pause(300);
			expect(document.activeElement).toBe(jumpBox());
		});

		it('finds them on a page turned to while a read of the one before is out', async () => {
			let land!: () => void;
			const late = { page: 3, until: new Promise<void>((r) => (land = r)) };
			await open(on, { listed: [...seq(1, 12), ...seq(60, 300)], playing: 78, late });
			expect(asks).toContain(3);
			expect(titled()).toEqual([]);
			await press(previous());
			await pause(200);
			land();
			await pause(400);
			expect(titled()).toEqual(seq(71, 75));
		});

		it('reads a page again that failed while playback went on, and on past it', async () => {
			let land!: () => void;
			const late = { page: 11, until: new Promise<void>((r) => (land = r)) };
			const listed = [...seq(1, 12), ...seq(60, 300)];
			await open(on, { listed, playing: 78, late, failsOnce: 11 });
			for (const [i, episode] of ['201', '202'].entries()) {
				setUrl(`/play/${KITSU_ID}`, { session: `session-${i + 2}`, episode, kind: 'mp4' });
				flushSync();
				await pause(100);
			}
			land();
			await pause(500);
			expect(asks.filter((p) => p === 11)).toEqual([11, 11]);
			expect(target.textContent).not.toContain(m.detail_episodes_error_message());
			expect(titled()).toEqual(seq(201, 205));
		});

		it('still reads on for the cards kept after a page that failed', async () => {
			let land!: () => void;
			const late = { page: 6, until: new Promise<void>((r) => (land = r)) };
			const listed = seq(1, 104);
			await open(on, { listed, announced: 100, count: 100, playing: 100, late, fails: 1 });
			await jump('1');
			land();
			await pause(300);
			expect(cards()).toEqual(seq(96, 100));
			expect(next()?.disabled).toBe(false);
		});
	});
}
