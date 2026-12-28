// Acceptance: a Continue card for a show still airing offers what the
// show's own page offers for the same history row.
//
// The show page caps its Continue at the episodes aired so far — the
// schedule's aired count, raised by the episodes the anime database
// dates as out — so a viewer who has watched every aired episode gets
// Replay of the last one there. The Home card has to reach the same
// answer from the same rule, or the two surfaces disagree about one
// row: Home offering an episode that has not aired, whose play can
// only fail.
//
// The case that matters is the one with no source count: the probe
// found nothing, so the card falls back to the anime database's
// announced total, which for an airing show counts episodes still to
// come.
//
// Both states of the video sources' switch hold the rule. With it on,
// the card asks where it goes with a count raised through the episodes
// a source's check holds back; the aired count stops that raised count
// too, so a held episode that has not aired is never named.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import { watchPageFetches } from './page-fetches';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
/** How long a sent check may stay out before the site counts as
 *  stalled: the app's own, but where a case shortens it. */
const stall = vi.hoisted(() => ({ ms: 5000 }));
vi.mock('$lib/history/site-stall', () => ({
	get STALL_MS() {
		return stall.ms;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AiringStatus,
	AvailabilityResponse,
	HistoryEntry,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { fakeSteps } from '../../src/test/steps-fake';
import { availabilityAnswer, episodeAnswer, errorAnswer } from '../answers';
import { savePosition } from '../../src/lib/play/watch-position';

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

const SHOW = 'Frieren';
/** The show's Kitsu id, another for each case: what Home learned of a
 *  show's airing lasts the session, and no case may start from what an
 *  earlier one taught it. */
let KITSU_ID = '';
let cases = 0;
const ANNOUNCED = 12;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
/** Every episode the card offered since it mounted. */
let offered: Set<number>;
/** How often the card was seen offering no episode at all. */
let blankDraws = 0;
/** Each text the card was seen with since it mounted, in turn. */
let drawnTexts: string[] = [];
let stopWatching = () => {};
/** Read what the card offers now. */
let look = () => {};
/** Every episode offered, the card as it is now among them: it can have
 *  been drawn since the last timed look. */
function offeredSoFar(): number[] {
	look();
	return [...offered];
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	fetches = watchPageFetches();
	offered = new Set();
	drawnTexts = [];
	stall.ms = 5000;
	KITSU_ID = String(46474 + cases++);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	stopWatching();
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

const card = () =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ?? null;
/** Whether `text` holds `label` with no digit after it: "Episode 2"
 *  is not in "Episode 21". */
function holdsLabel(text: string, label: string): boolean {
	for (let at = text.indexOf(label); at !== -1; at = text.indexOf(label, at + 1)) {
		if (!/\d/.test(text.charAt(at + label.length))) return true;
	}
	return false;
}

/** The episode the card offers: the number on its artwork, or its
 *  "Episode N" line. */
const offers = (episode: number) =>
	card()?.querySelector('.resume-ep-num')?.textContent?.trim() === String(episode) ||
	holdsLabel(card()?.textContent ?? '', m.home_resume_episode_label({ episode }));

/** The episode rows the anime database holds for the show, a page of
 *  them at a time: `dated` of them carry an air date that is over. */
const PAGE = 20;
const ORDINALS = [
	'first',
	'second',
	'third',
	'fourth',
	'fifth',
	'sixth',
	'seventh',
	'eighth',
	'ninth',
	'tenth',
	'eleventh',
	'twelfth'
];

function episodeRows(dated: number, announced: number, page: number, from = 1): KitsuEpisode[] {
	const first = (page - 1) * PAGE;
	return Array.from({ length: Math.max(0, Math.min(PAGE, announced - first)) }, (_, k) => {
		const i = first + k;
		return episodeAnswer({
			id: `ep-${from + i}`,
			number: from + i,
			canonical_title: `The ${ORDINALS[i] ?? `#${i + 1}`} episode`,
			relative_number: i + 1,
			// Weekly from an autumn long past, for the dated ones.
			airdate: i < dated ? `2020-10-${String(1 + 7 * (i % 4)).padStart(2, '0')}` : null
		});
	});
}

/**
 * Mount Home for one row of an airing show: `watched` episodes in,
 * the schedule saying `aired` are out, the probe finding `probed`
 * (null: no count), the anime database dating `dated` episodes.
 */
async function mountRow(opts: {
	watched: number;
	aired: number;
	probed: number | null;
	dated?: number;
	status?: string;
	/** How long the schedule takes to answer. */
	airingMs?: number;
	/** How long the episode pages take to answer. */
	episodesMs?: number;
	/** How long the second episode page takes to answer. */
	secondPageMs?: number;
	/** The anime database's announced count; 12 when omitted. */
	announced?: number;
	/** How long the click's own count lookup takes to answer. */
	lookupMs?: number;
	/** How long a history read after Home's first takes to answer: the
	 *  picker's check of the card reads it. */
	checkMs?: number;
	/** Whether to wait for Home to finish reading; a case that clicks
	 *  while a read is out does not. */
	settle?: boolean;
	/** Episodes the source's check holds back, past `probed`: what a
	 *  check says with the video sources on. */
	held?: { from: number; to: number };
	/** The number the anime database gives the season's first episode:
	 *  past 1 for a season it numbers on from the one before. */
	numberedFrom?: number;
	/** The show's count as the anime database gives it, where it is not
	 *  `announced`: null for none. */
	episodeCount?: number | null;
	/** The anime database's rows on each page, in place of the ones
	 *  `dated`, `announced` and `numberedFrom` make. */
	rows?: (page: number) => KitsuEpisode[];
	/** How long the availability probe takes to answer. */
	probeMs?: number;
	/** The site refuses the availability probe. */
	probeRefused?: boolean;
	/** The availability probe never answers. */
	probeStalls?: boolean;
	/** An episode left part-way, its position kept. */
	partWay?: number;
	/** The count the click's own lookup finds, where it is not `probed`. */
	lookedUp?: number | null;
	/** How long each episode page read after Home's first takes to answer. */
	laterReadsMs?: number;
	/** The episode the backend sends the card to at `cap`, where it
	 *  answers otherwise than by its rule: undefined for its rule. */
	resumeAt?: (cap: number | null) => number | undefined;
	/** How long the backend takes to answer a question asked at `cap`,
	 *  with `resumeAt`. */
	stepsMs?: (cap: number | null) => number;
}) {
	let probeAnswered = false;
	const show: KitsuAnimeRef = {
		...kitsuRef(KITSU_ID, SHOW, opts.announced ?? ANNOUNCED),
		...(opts.episodeCount !== undefined ? { episode_count: opts.episodeCount } : {}),
		status: opts.status ?? 'current'
	};
	if (opts.partWay !== undefined) savePosition(KITSU_ID, opts.partWay, 600, 1420);
	const history = [{ ep_no: String(opts.watched), id: 'listing:frieren-1', title: SHOW }];
	let historyReads = 0;
	let episodeReads = 0;
	server.use(
		...homeHandlers({ history }, [
			http.get(`${API_BASE}/api/history`, async () => {
				if (historyReads++ > 0 && opts.checkMs)
					await new Promise((r) => setTimeout(r, opts.checkMs));
				return HttpResponse.json<HistoryEntry[]>(history);
			}),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([show])),
			http.get(`${API_BASE}/api/kitsu/episodes/${KITSU_ID}`, async ({ request }) => {
				const page = Number(new URL(request.url).searchParams.get('page') ?? '1');
				const later = episodeReads++ > 0 ? opts.laterReadsMs : undefined;
				const ms = later ?? (page === 2 && opts.secondPageMs ? opts.secondPageMs : opts.episodesMs);
				if (ms) await new Promise((r) => setTimeout(r, ms));
				return HttpResponse.json<KitsuEpisode[]>(
					opts.rows?.(page) ??
						episodeRows(opts.dated ?? 0, opts.announced ?? ANNOUNCED, page, opts.numberedFrom)
				);
			}),
			...(opts.resumeAt
				? [
						http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
							const { asks } = (await request.json()) as StepsAsks;
							const ms = Math.max(0, ...asks.map((a) => opts.stepsMs?.(a.cap ?? null) ?? 0));
							if (ms) await new Promise((r) => setTimeout(r, ms));
							const steps = fakeSteps(asks).map((step, i) => {
								const at = opts.resumeAt?.(asks[i].cap ?? null);
								return at === undefined ? step : { ...step, resume: { episode: at } };
							});
							return HttpResponse.json<{ steps: Steps[] }>({ steps });
						})
					]
				: []),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, async () => {
				if (opts.airingMs) await new Promise((r) => setTimeout(r, opts.airingMs));
				return HttpResponse.json<AiringStatus>({
					aired: opts.aired,
					next_episode: opts.aired + 1,
					next_airing_at: 4_000_000_000,
					upcoming: []
				});
			}),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { background?: boolean };
				if (body.background === false && opts.lookupMs)
					await new Promise((r) => setTimeout(r, opts.lookupMs));
				if (body.background !== false && opts.probeMs)
					await new Promise((r) => setTimeout(r, opts.probeMs));
				probeAnswered = true;
				if (body.background !== false && opts.probeRefused) return errorAnswer(503);
				if (body.background !== false && opts.probeStalls) await new Promise(() => {});
				if (opts.held)
					return HttpResponse.json<ShowOffer | AvailabilityResponse>({
						available: true,
						episode_count: opts.probed,
						extra_episodes: [],
						known_upto: opts.held.to,
						also_playable: [],
						withheld: [{ ...opts.held, reason: 'not_hosted_yet' }],
						joined: [],
						pending: false,
						revision: `held-${opts.held.to}`
					});
				const counted =
					body.background === false && opts.lookedUp !== undefined ? opts.lookedUp : opts.probed;
				return HttpResponse.json<ShowOffer | AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: counted })
				);
			})
		])
	);
	app = mount(HomePage, { target });
	// Every episode the card offers on its way, read as it draws.
	look = () => {
		const text = card()?.textContent ?? '';
		if (text !== '' && text !== drawnTexts.at(-1)) drawnTexts.push(text);
		let any = false;
		for (let n = 1; n <= ANNOUNCED; n++)
			if (offers(n)) {
				offered.add(n);
				any = true;
			}
		if (card() && !any) blankDraws++;
	};
	const watch = setInterval(look, 5);
	stopWatching = () => clearInterval(watch);
	await until(() => card() !== null, 'the Continue card');
	if (!opts.probeStalls) await until(() => probeAnswered, 'the availability probe to be answered');
	if (opts.settle !== false && !opts.probeStalls) await fetches.settled('Home to finish reading');
}

/** The episode the card's click asked the backend to play. */
async function playedEpisode(): Promise<string | null> {
	card()!.click();
	await until(() => FakeEventSource.instances.length > 0, "the card's play stream");
	return new URL(FakeEventSource.instances[0].url).searchParams.get('episode');
}

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names, and a
 *  backend launched in it: no steps answer kept from another case is
 *  taken again. */
function switchState(on: boolean) {
	factsSeen(`aired-cap-${KITSU_ID}-${on}-before`);
	factsSeen(`aired-cap-${KITSU_ID}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

afterEach(() => {
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

for (const on of [false, true])
	describe(`a Continue card for a show still airing, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		it('offers the last aired episode again once every aired one is watched', async () => {
			await mountRow({ watched: 5, aired: 5, probed: null });
			await until(() => offers(5), 'the card to offer episode 5 again');
			expect(offers(6)).toBe(false);
			expect(await playedEpisode()).toBe('5');
		});

		it('stops a source count past the aired count too', async () => {
			await mountRow({ watched: 5, aired: 5, probed: 7 });
			await until(() => offers(5), 'the card to offer episode 5 again');
			expect(offers(6)).toBe(false);
			expect(await playedEpisode()).toBe('5');
		});

		it('goes on to the next episode while aired ones are left', async () => {
			await mountRow({ watched: 3, aired: 5, probed: null });
			await until(() => offers(4), 'the card to offer episode 4');
			expect(await playedEpisode()).toBe('4');
		});

		it('never offers the unaired episode while the schedule is on its way', async () => {
			// The schedule answers after the card is matched: the card waits
			// for it rather than offer 6 and then 5.
			await mountRow({ watched: 5, aired: 5, probed: null, airingMs: 300 });
			await until(() => offers(5), 'the card to offer episode 5 again');
			await until(() => card()?.textContent?.includes('The fifth episode') ?? false, 'its title');
			expect(offeredSoFar()).toEqual([5]);
			expect(await playedEpisode()).toBe('5');
		});

		it('asks nothing about where the card goes while it waits for the schedule', async () => {
			// Every question about the card is asked with the aired count:
			// none goes out with the show's 12 while the schedule is out.
			await mountRow({ watched: 5, aired: 5, probed: null, airingMs: 300 });
			await until(() => offers(5), 'the card to offer episode 5 again');
			const caps = fetches.sent
				.filter((f) => f.method === 'POST' && f.path === '/api/availability/steps')
				.flatMap((f) => (f.body as unknown as StepsAsks).asks.map((a) => a.cap));
			expect(caps.length).toBeGreaterThan(0);
			expect(caps.every((cap) => cap === 5)).toBe(true);
		});

		it('offers the aired episode from its first draw on a later visit, however slow the schedule', async () => {
			await mountRow({ watched: 5, aired: 5, probed: null });
			await until(() => offers(5), 'the card to offer episode 5 again');
			stopWatching();
			unmount(app!);
			app = null;
			// Back to Home: the schedule now takes longer than a card waits.
			offered = new Set();
			await mountRow({ watched: 5, aired: 5, probed: null, airingMs: 1500 });
			await until(() => offers(5), 'the card to offer episode 5 again');
			await new Promise((r) => setTimeout(r, 1700));
			expect(offeredSoFar()).toEqual([5]);
		});

		it('goes on past a stale schedule to an episode the anime database dates as out', async () => {
			// The schedule maps to an entry that stopped at 5; the anime
			// database dates 7 as aired. The show page goes on to 6, and so
			// does the card.
			await mountRow({ watched: 5, aired: 5, probed: null, dated: 7 });
			await until(() => offers(6), 'the card to offer episode 6');
			// The card's details follow it to the episode it moved to.
			await until(() => card()?.textContent?.includes('The sixth episode') ?? false, 'its title');
			expect(await playedEpisode()).toBe('6');
		});

		it('plays the episode the card moved to while the click was still settling', async () => {
			// Clicked at Replay of 20, the schedule's count. The page after
			// it, read for the card the count stopped, lands while the click's
			// own count lookup is out, dates 22 as aired, and moves the card
			// to 21. The click plays what the card offers by then.
			await mountRow({
				watched: 20,
				aired: 20,
				probed: null,
				announced: 24,
				dated: 22,
				secondPageMs: 400,
				lookupMs: 1200,
				settle: false
			});
			await until(() => offers(20), 'the card to offer episode 20 again');
			const played = playedEpisode();
			await until(() => offers(21), 'the card to move on to episode 21');
			expect(await played).toBe('21');
		});

		it("names, in the card's picker, the episode the card moved to while the picker checked it", async () => {
			// The card is a guess, so its pill opens the picker after checking
			// the card again. The page after 20 lands during that check, dates
			// 22 as aired, and moves the card to 21. The picker names 21.
			await mountRow({
				watched: 20,
				aired: 20,
				probed: null,
				announced: 24,
				dated: 22,
				secondPageMs: 400,
				checkMs: 1200,
				settle: false
			});
			await until(() => offers(20), 'the card to offer episode 20 again');
			const pill = () => target.querySelector<HTMLButtonElement>('.resume-link');
			await until(() => pill() !== null, "the card's pill");
			// Still at 20 as the pill is clicked: a page that landed first
			// would leave nothing for the check to race.
			expect(offers(20)).toBe(true);
			pill()!.click();
			await until(() => offers(21), 'the card to move on to episode 21');
			await until(() => target.querySelector('dialog')?.open === true, 'the picker');
			expect(target.querySelector('dialog')!.textContent).toContain(
				m.detail_link_dialog_body({ episode: '21', title: SHOW })
			);
		});

		it('offers the episode the anime database dated from its first draw on a later visit', async () => {
			await mountRow({ watched: 5, aired: 5, probed: null, dated: 7 });
			await until(() => offers(6), 'the card to offer episode 6');
			stopWatching();
			unmount(app!);
			app = null;
			// Back to Home: what the last visit's pages dated still stands,
			// before this visit's pages answer: the card draws as it was left,
			// and never falls back to a skeleton on its way.
			offered = new Set();
			blankDraws = 0;
			await mountRow({ watched: 5, aired: 5, probed: null, dated: 7, episodesMs: 300 });
			await until(() => offers(6), 'the card to offer episode 6');
			await new Promise((r) => setTimeout(r, 300));
			expect(offeredSoFar()).toEqual([6]);
			expect(blankDraws).toBe(0);
		});

		it('asks nothing about airing for a finished show', async () => {
			await mountRow({ watched: 5, aired: 5, probed: null, status: 'finished' });
			await until(() => offers(6), 'the card to offer episode 6');
			expect(fetches.sent.some((f) => f.path.startsWith('/api/kitsu/airing/'))).toBe(false);
		});
	});

for (const on of [false, true])
	describe(`a Continue card for a season numbered on from the one before, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		it("takes no air date from the season's rows, which the database numbers on", async () => {
			// Six of twelve out, and the database's 13 to 24, all dated,
			// are those twelve.
			await mountRow({ watched: 6, aired: 6, probed: null, dated: 12, numberedFrom: 13 });
			await until(() => offers(6), 'the card to offer episode 6 again');
			expect(offers(7)).toBe(false);
			expect(await playedEpisode()).toBe('6');
		});

		it("names the card's episode by its number within the season", async () => {
			// Kitsu's 13 is the season's first episode, its 25 the thirteenth.
			await mountRow({
				watched: 12,
				aired: 13,
				probed: 13,
				announced: 13,
				status: 'finished',
				numberedFrom: 13
			});
			await until(() => offers(13), 'the card to offer episode 13');
			await until(() => card()!.textContent!.includes('The #13 episode'), "the thirteenth's title");
			expect(card()!.textContent).not.toContain('The first episode');
		});
	});

describe('a Continue card for a show still airing, its check holding episodes back, with the switch on', () => {
	beforeEach(() => switchState(true));

	it('stops at the aired count, past which the held episodes reach', async () => {
		// The source plays 5; its check holds 6–8 back, which the card's
		// count reaches through. Only 5 have aired: the card replays 5,
		// and never names 6, held back and not yet aired.
		await mountRow({ watched: 5, aired: 5, probed: 5, held: { from: 6, to: 8 } });
		await until(() => offers(5), 'the card to offer episode 5 again');
		expect(offers(6)).toBe(false);
		expect(offeredSoFar()).not.toContain(6);
		expect(await playedEpisode()).toBe('5');
	});

	it('names a held episode that has aired, as the show page does', async () => {
		// 7 have aired: the card goes on to 6, held back, and says so.
		await mountRow({ watched: 5, aired: 7, probed: 5, held: { from: 6, to: 8 } });
		await until(() => offers(6), 'the card to name episode 6');
		expect(card()?.classList.contains('resume-card-held')).toBe(true);
	});

	it("names the held episode its click plays when the check counted nothing, on from the show's count", async () => {
		// The check counts nothing, but holds 6–8 back past the anime
		// database's 5; 7 have aired. The card asks on from 5 through the
		// held run, as its click does, and both name 6.
		await mountRow({ watched: 5, aired: 7, probed: null, announced: 5, held: { from: 6, to: 8 } });
		await until(() => offers(6), 'the card to name episode 6');
		expect(offeredSoFar()).not.toContain(5);
		expect(card()?.classList.contains('resume-card-held')).toBe(true);
	});
});

/** Kitsu's rows `a` to `b` of a list numbered from 1 that leaves out the
 *  rows before `a` (rows the app drops for want of a title and a date),
 *  with no number within a season, as Kitsu seldom gives one. */
function leftOutRows(a: number, b: number): KitsuEpisode[] {
	return Array.from({ length: b - a + 1 }, (_, i) =>
		episodeAnswer({
			id: `ep-${a + i}`,
			number: a + i,
			canonical_title: `Kitsu's row ${a + i}`,
			relative_number: null,
			airdate: null
		})
	);
}

for (const on of [false, true])
	describe(`a Continue card whose count changes, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		// Twenty-four announced, thirteen out and counted by the source,
		// and Kitsu's list from 13: the rows before it left out. Until the
		// schedule is in, the count the show page draws its list with is the
		// source's 13, and a list starting on it reads as numbered on from
		// an earlier season. Once the schedule is in, it is the 24, and the
		// list reads as one that leaves out its first twelve: the show page
		// then names tile 13 by Kitsu's row 13.
		const lateSchedule = {
			watched: 12,
			aired: 13,
			probed: 13,
			announced: 24,
			airingMs: 1500,
			rows: (page: number) => (page === 1 ? leftOutRows(13, 24) : [])
		};

		it('names its episode as the show page does when the schedule lands while its details are out', async () => {
			// The card's wait for the schedule runs out at a second; its page
			// is out when the schedule lands at a second and a half.
			await mountRow({ ...lateSchedule, episodesMs: 1500 });
			await until(() => offers(13), 'the card to offer episode 13');
			await until(
				() => card()?.textContent?.includes("Kitsu's row 13") ?? false,
				"Kitsu's row 13's title"
			);
		});

		it('keeps what it named when the schedule lands after its details', async () => {
			// Its page in before the schedule, read against the 13, the card
			// names no title. Drawn, it keeps that once the schedule lands.
			// A positive control: it held before the fix too, since a known
			// count's change read nothing again.
			await mountRow(lateSchedule);
			await until(() => offers(13), 'the card to offer episode 13');
			// What the schedule's landing asks again is answered.
			await new Promise((r) => setTimeout(r, 300));
			await fetches.settled('the asks the schedule moved');
			expect(card()?.textContent).not.toContain("Kitsu's row");
			expect(offers(13)).toBe(true);
		});

		it('leaves a later visit no floor from a page read before the count, which the count reads numbered on', async () => {
			// Six out by the schedule, eight counted by the source, no count
			// from the anime database, and its 13 to 24 numbered on from a
			// season of twelve, the first eight dated: those are the eight.
			// Left part-way through 6, the card asks at once without the
			// count, with the switch off, and its page is read before any
			// count tells the list numbered on.
			const show = {
				aired: 6,
				probed: 8,
				episodeCount: null,
				rows: (page: number) => episodeRows(8, 12, page, 13)
			};
			await mountRow({ ...show, watched: 6, partWay: 6, probeMs: 1500 });
			await until(() => offers(6), 'the card to offer episode 6');
			stopWatching();
			unmount(app!);
			app = null;
			// Back to Home, episode 6 finished: the show page's Continue
			// replays 6, the last out, and so does the card. A floor from that
			// page would take the card on to 7.
			window.localStorage.clear();
			offered = new Set();
			await mountRow({ ...show, watched: 6 });
			await until(() => offers(6), 'the card to offer episode 6 again');
			expect(offeredSoFar()).not.toContain(7);
			expect(await playedEpisode()).toBe('6');
		});

		it('plays the episode it names when its click learns a count that reads its page numbered on', async () => {
			// No count from the source or the anime database, so nothing
			// tells Kitsu's 13 to 24 numbered on: its eight dated rows take
			// the card on to 7, as they take the show page's Continue. The
			// click's own lookup then counts 8, which reads the list numbered
			// on. Drawn naming 7, the card keeps its floor for the visit, and
			// the click plays 7.
			await mountRow({
				watched: 6,
				aired: 6,
				probed: null,
				lookedUp: 8,
				lookupMs: 300,
				episodeCount: null,
				rows: (page) => episodeRows(8, 12, page, 13)
			});
			await until(() => offers(7), 'the card to offer episode 7');
			expect(await playedEpisode()).toBe('7');
			expect(offers(7)).toBe(true);
		});

		it('draws a later visit on the episode it named, which the count its click learned reads past the aired count', async () => {
			// As above: drawn naming 7, the card keeps its floor once the
			// click counts 8. Back to Home with nothing watched since, the
			// card is drawn from memory naming 7, and keeps it: the count
			// does not move a card drawn once, on this visit or the next.
			const show = {
				watched: 6,
				aired: 6,
				probed: null,
				lookedUp: 8,
				lookupMs: 300,
				episodeCount: null,
				rows: (page: number) => episodeRows(8, 12, page, 13)
			};
			await mountRow(show);
			await until(() => offers(7), 'the card to offer episode 7');
			expect(await playedEpisode()).toBe('7');
			stopWatching();
			unmount(app!);
			app = null;
			FakeEventSource.instances.length = 0;
			offered = new Set();
			await mountRow(show);
			await until(() => offers(7), 'the card to offer episode 7 again');
			await new Promise((r) => setTimeout(r, 300));
			expect(offeredSoFar()).toEqual([7]);
		});

		it('never names the episode a floor it lets go of takes back', async () => {
			// Drawn on 9 before the schedule, which is slower than the
			// card's wait: with no count, Kitsu's dated 13 to 20 read as
			// aired, and the schedule's 6 then stops nothing. Nothing has
			// been asked at the cap of 6. The click's lookup counts 7, which
			// reads that list as numbered on from an earlier season. The
			// drawn card's floor holds, and the backend sends the card to 7
			// at the cap of 7. The card moves, so it lets go of the floor,
			// whose pages prove only the schedule's 6: asked again at 6, the
			// card goes to 8. The backend's own rule answers 8 at both caps;
			// this one answers 7 at the first, so the card is taken off an
			// episode before it draws it. It never names it, though 7's page
			// lands while the question at 6 is out.
			let clicked = false;
			await mountRow({
				watched: 8,
				aired: 6,
				probed: null,
				lookedUp: 7,
				lookupMs: 300,
				airingMs: 1500,
				episodeCount: null,
				rows: (page) => episodeRows(8, 12, page, 13),
				laterReadsMs: 300,
				resumeAt: (cap) => (cap === 7 ? 7 : undefined),
				stepsMs: (cap) => (clicked && cap === 6 ? 800 : 0)
			});
			await until(() => offers(9), 'the card to offer episode 9');
			const before = fetches.sent.length;
			const askedBefore = (cap: number) =>
				fetches.sent
					.slice(0, before)
					.some(
						(f) =>
							f.method === 'POST' &&
							f.path === '/api/availability/steps' &&
							(f.body as unknown as StepsAsks).asks.some((a) => a.cap === cap)
					);
			// The schedule is in before the click: the floor of 20 keeps
			// its 6 from stopping anything, and only the release brings it
			// down.
			expect(fetches.read.some((f) => f.path === `/api/kitsu/airing/${KITSU_ID}`)).toBe(true);
			expect(askedBefore(6)).toBe(false);
			const askedAt = (cap: number) =>
				fetches.sent
					.slice(before)
					.some(
						(f) =>
							f.method === 'POST' &&
							f.path === '/api/availability/steps' &&
							(f.body as unknown as StepsAsks).asks.some((a) => a.cap === cap)
					);
			clicked = true;
			card()!.click();
			await until(() => askedAt(6), 'the card to be asked again at the floor it let go of');
			await until(() => offers(8), 'the card to offer episode 8');
			await new Promise((r) => setTimeout(r, 300));
			expect(askedAt(7)).toBe(true);
			expect(offeredSoFar()).toEqual([9, 8]);
		});
	});

describe('a Continue card asked without the count, whose count comes or changes, with the switch off', () => {
	beforeEach(() => switchState(false));

	it('names its episode by the count the source gives while its details are out', async () => {
		// Twenty-four announced for a season numbered on from one of
		// twelve, listed 13 to 36. Against the 24, the list leaves out its
		// first twelve; against the source's 13, which lands while the
		// card's page is out, it is numbered on, and Kitsu's 13 is the
		// season's first. The card names the season's thirteenth.
		await mountRow({
			watched: 13,
			partWay: 13,
			aired: 13,
			probed: 13,
			announced: 24,
			status: 'finished',
			probeMs: 400,
			episodesMs: 1200,
			rows: (page) => episodeRows(0, 24, page, 13)
		});
		await until(() => offers(13), 'the card to offer episode 13');
		await until(
			() => card()?.textContent?.includes('The #13 episode') ?? false,
			"the season's thirteenth's title"
		);
		expect(card()?.textContent).not.toContain('The first episode');
	});
});

/** Kitsu's 13 to 25, numbered on from a season of twelve, each with its
 *  own still: the season's first is Kitsu's 13, its thirteenth Kitsu's 25. */
const numberedOnRows = (page: number) =>
	episodeRows(0, 13, page, 13).map((ep) => ({
		...ep,
		thumbnail: { original: `https://media.kitsu.test/${ep.id}.jpg` }
	}));

/** Whether the card shows one of the list's stills. */
const showsAStill = () =>
	Array.from(card()?.querySelectorAll('img') ?? []).some((img) =>
		/ep-\d+/.test(decodeURIComponent(img.getAttribute('src') ?? ''))
	);

/** Whether the card was ever seen with `text` since it mounted, the
 *  card as it is now included. */
function everShown(text: string): boolean {
	look();
	return drawnTexts.some((t) => t.includes(text));
}

for (const on of [false, true])
	describe(`a Continue card on a list numbered on, with no count from the anime database, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		// Left part-way through 13 of a season Kitsu lists as 13 to 25 and
		// gives no count for: read by number, Kitsu's 13 is the season's
		// first. Only a count tells the list numbered on, so the card
		// names no row before one comes.
		const partWayThrough13 = {
			watched: 13,
			partWay: 13,
			aired: 13,
			episodeCount: null,
			rows: numberedOnRows
		};

		it("waits for the source's count and names the thirteenth, never the season's first", async () => {
			await mountRow({ ...partWayThrough13, probed: 13, probeMs: 1500 });
			await until(
				() => card()?.textContent?.includes('The #13 episode') ?? false,
				"the season's thirteenth's title"
			);
			expect(offers(13)).toBe(true);
			expect(everShown('The first episode')).toBe(false);
		});

		it('draws nothing while it waits for the count, past the wait for its details', async () => {
			// The count comes past the second a card's details are waited
			// for before it draws its show's poster: drawn then, the card
			// would name its episode untitled and take the title after.
			await mountRow({ ...partWayThrough13, probed: 13, probeMs: 1800 });
			await until(
				() => card()?.textContent?.includes('The #13 episode') ?? false,
				"the season's thirteenth's title"
			);
			const named = drawnTexts.filter((t) =>
				holdsLabel(t, m.home_resume_episode_label({ episode: 13 }))
			);
			expect(named.filter((t) => !t.includes('The #13 episode'))).toEqual([]);
		});

		it('names no row when the site refuses its check: no title, no still', async () => {
			await mountRow({ ...partWayThrough13, probed: 13, probeRefused: true });
			// With the switch off the card still knows its episode, the one
			// left part-way: it names it, untitled. With it on, a card whose
			// check is given up names no number.
			await until(
				() =>
					on ? (card()?.textContent?.includes(m.home_resume_next_episode()) ?? false) : offers(13),
				on ? 'the card drawn without a number' : 'the card drawn naming episode 13'
			);
			await new Promise((r) => setTimeout(r, 600));
			expect(everShown('The first episode')).toBe(false);
			expect(everShown('The #13 episode')).toBe(false);
			expect(showsAStill()).toBe(false);
			if (!on) expect(offers(13)).toBe(true);
		});

		it('names no row when its check stalls: no title, no still', async () => {
			stall.ms = 300;
			await mountRow({ ...partWayThrough13, probed: 13, probeStalls: true });
			await until(
				() =>
					on ? (card()?.textContent?.includes(m.home_resume_next_episode()) ?? false) : offers(13),
				on ? 'the card drawn without a number' : 'the card drawn naming episode 13'
			);
			await new Promise((r) => setTimeout(r, 300));
			expect(everShown('The first episode')).toBe(false);
			expect(everShown('The #13 episode')).toBe(false);
			expect(showsAStill()).toBe(false);
			if (!on) expect(offers(13)).toBe(true);
		});

		it('names no row when the source answers with no count: no title, no still', async () => {
			await mountRow({ ...partWayThrough13, probed: null, probeMs: 300 });
			await until(() => offers(13), 'the card naming episode 13');
			await new Promise((r) => setTimeout(r, 600));
			expect(everShown('The first episode')).toBe(false);
			expect(everShown('The #13 episode')).toBe(false);
			expect(showsAStill()).toBe(false);
			expect(offers(13)).toBe(true);
		});

		/** Back to Home after a visit that named the thirteenth by the
		 *  source's count: the card is remembered with that title. */
		async function visitAgain(opts: Partial<Parameters<typeof mountRow>[0]>) {
			await mountRow({ ...partWayThrough13, probed: 13 });
			await until(
				() => card()?.textContent?.includes('The #13 episode') ?? false,
				"the season's thirteenth's title"
			);
			stopWatching();
			unmount(app!);
			app = null;
			window.localStorage.clear();
			offered = new Set();
			drawnTexts = [];
			await mountRow({ ...partWayThrough13, probed: 13, ...opts });
		}

		/** The card names the thirteenth by its title whenever it names an
		 *  episode at all, now included. (With the switch on it names its
		 *  show alone first, while its check is out.) */
		const keptTheTitle = () => {
			look();
			const untitled = drawnTexts.filter(
				(t) =>
					holdsLabel(t, m.home_resume_episode_label({ episode: 13 })) &&
					!t.includes('The #13 episode')
			);
			return untitled.length === 0 && (card()?.textContent?.includes('The #13 episode') ?? false);
		};

		it('keeps the title a remembered card was drawn with when this visit gets no count', async () => {
			await visitAgain({ probed: null, probeMs: 300 });
			await until(() => offers(13), 'the card naming episode 13');
			await new Promise((r) => setTimeout(r, 1500));
			expect(keptTheTitle()).toBe(true);
			expect(everShown('The first episode')).toBe(false);
		});

		if (!on)
			it('keeps the title a remembered card was drawn with when the site refuses its check', async () => {
				await visitAgain({ probeRefused: true });
				await until(() => offers(13), 'the card naming episode 13');
				await new Promise((r) => setTimeout(r, 1500));
				expect(keptTheTitle()).toBe(true);
				expect(everShown('The first episode')).toBe(false);
			});
	});
