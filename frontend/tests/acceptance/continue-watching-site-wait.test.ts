// Acceptance: Continue cards while the video site is slow, stalled or
// refusing.
//
// A card names the episode its click plays only once nothing can move
// it, and its show's availability check is what says how many episodes
// the site carries. The checks go a few at a time, so a site that
// stalled or refused held every card on Home for up to a minute. Now:
//
// - a row whose count the backend kept is checked from it at once, and
//   its card is complete without asking the site (switch off);
// - a row whose episode that count cannot move asks at once (switch
//   off);
// - once a check has failed, or one has been out past a few seconds,
//   the site is down for the launch: a card still waiting is drawn with
//   its show's art and "Next episode", no number, and stays so; its
//   click works the episode out then.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse, type HttpHandler } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
import { fakeSteps } from '../../src/test/steps-fake';

const stall = vi.hoisted(() => ({ ms: 300 }));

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
vi.mock('$lib/history/site-stall', () => ({
	get STALL_MS() {
		return stall.ms;
	}
}));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { savePosition } from '../../src/lib/play/watch-position';
import { launchSite } from '../../src/lib/history/site-wait.svelte';

import type {
	AiringStatus,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	HistoryEntry,
	HistoryNumber,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { tick } from 'svelte';

const POSTER = 'https://media.kitsu.app/anime/1/poster/medium.jpg';
/** Kitsu's episode list, each titled by its number. */
const TITLED: KitsuEpisode[] = Array.from({ length: 12 }, (_, i) => ({
	id: `e${i + 1}`,
	canonical_title: `Title ${i + 1}`,
	season_number: 1,
	number: i + 1,
	relative_number: i + 1,
	length: 24,
	synopsis: null,
	airdate: null,
	thumbnail: null
}));

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

beforeEach(() => {
	stall.ms = 300;
	forgetNavigationListeners();
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.innerHTML.slice(0, 4000)}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = <T>() => new Promise<T>(() => {});

function show(id: string, title: string, episodes: number, status = 'finished'): KitsuAnimeRef {
	return {
		id,
		canonical_title: title,
		titles: {},
		abbreviated_titles: [],
		slug: title.toLowerCase().replace(/\s+/g, '-'),
		synopsis: null,
		poster_image: { tiny: null, small: null, medium: POSTER, large: null, original: null },
		cover_image: null,
		episode_count: episodes,
		status,
		subtype: 'TV',
		start_date: '2019-01-01',
		average_rating: null,
		end_date: null,
		age_rating: null,
		popularity_rank: null
	};
}

const cell = (id: string) => target.querySelector<HTMLElement>(`[data-entry-id="${id}"]`);
const button = (id: string) => cell(id)?.querySelector<HTMLButtonElement>('button.resume-card');
const text = (id: string) => cell(id)?.textContent ?? '';
const imageSource = (id: string) => {
	const src = cell(id)?.querySelector('.resume-poster img')?.getAttribute('src');
	return src ? new URL(src).searchParams.get('url') : null;
};
const tag = (id: string) => cell(id)?.querySelector('.resume-ep-tag') ?? null;

/** Whether the card is drawn without a number: its show's poster, the
 *  show's name, "Next episode", no badge, and done loading. */
const unsure = (id: string, title: string) =>
	text(id).includes(m.home_resume_next_episode()) &&
	text(id).includes(title) &&
	tag(id) === null &&
	imageSource(id) === POSTER &&
	button(id)?.getAttribute('aria-busy') === 'false';

/** Whether the card names `episode`: the badge and the line. */
const names = (id: string, episode: number) =>
	tag(id)?.textContent?.includes(String(episode)) === true &&
	text(id).includes(m.home_resume_episode_label({ episode })) &&
	button(id)?.getAttribute('aria-busy') === 'false';

interface Scenario {
	rows: HistoryEntry[];
	shows: Record<string, KitsuAnimeRef>;
	/** What the batch read kept, by Kitsu id. */
	kept?: Record<string, number>;
	/** The answer to a row's background check, by Kitsu id. */
	check: (kitsuId: string) => Promise<Response | null>;
	/** The answer to a click's lookup, by Kitsu id. */
	lookup?: (kitsuId: string) => Promise<Response | null>;
	airing?: Record<string, AiringStatus>;
	/** Handlers asked before the scenario's own. */
	extra?: HttpHandler[];
}

/** Home with the scenario's rows; returns the checks sent, the
 *  episodes played, and the steps asked, by show. */
function mountHome(s: Scenario) {
	const checked: string[] = [];
	const ended: string[] = [];
	const played: string[] = [];
	server.use(
		...homeHandlers({ history: s.rows, mode: 'sub' }, [
			...(s.extra ?? []),
			http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
				const body = (await request.json()) as { query?: string };
				const hit = Object.values(s.shows).find((sh) => body.query?.includes(sh.canonical_title));
				return HttpResponse.json<KitsuAnimeRef[]>(hit ? [hit] : []);
			}),
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				const body = (await request.json()) as { kitsu_ids: string[] };
				const kept = s.kept ?? {};
				const ids = body.kitsu_ids.filter((id) => Object.hasOwn(kept, id));
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: Object.fromEntries(ids.map((id) => [id, true])),
					playable_episode_counts: Object.fromEntries(ids.map((id) => [id, kept[id] ?? 0]))
				});
			}),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { kitsu_id?: string; background?: boolean };
				const id = body.kitsu_id ?? '';
				if (body.background === false && s.lookup) {
					const answer = await s.lookup(id);
					if (answer) return answer;
				}
				checked.push(id);
				request.signal.addEventListener('abort', () => ended.push(id));
				const answer = await s.check(id);
				return answer ?? errorAnswer(503);
			}),
			http.get(`${API_BASE}/api/kitsu/airing/:id`, ({ params }) =>
				HttpResponse.json<AiringStatus>(
					s.airing?.[String(params.id)] ?? {
						aired: null,
						next_episode: null,
						next_airing_at: null,
						upcoming: []
					}
				)
			),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			}),
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				const body = (await request.json()) as { episode?: string; prefetch?: boolean };
				if (body.prefetch !== true) played.push(body.episode ?? '');
				return new HttpResponse(null, { status: 500 });
			})
		])
	);
	app = mount(HomePage, { target });
	return { checked, ended, played };
}

const counted = (count: number) =>
	Promise.resolve(
		HttpResponse.json<AvailabilityResponse>(
			availabilityAnswer({ available: true, episode_count: count })
		) as Response
	);

const ROW = { id: 'row-1', ep_no: '9', title: 'Slow Site Show' };
const SHOW = show('101', 'Slow Site Show', 12);

for (const on of [false, true]) {
	describe(`Continue cards on a slow or down video site, with the switch ${on ? 'on' : 'off'}`, () => {
		it('a card whose check never answers is drawn without a number past the stall: the show\'s poster, its name, "Next episode"', async () => {
			switchState(on, 'site-wait-stall');
			mountHome({ rows: [ROW], shows: { a: SHOW }, check: never });
			await until(() => unsure(ROW.id, SHOW.canonical_title), 'the card drawn without a number');
			expect(text(ROW.id)).not.toContain(m.detail_play_unchecked());
		});

		it('a refused check gives up every card still waiting at once, the stall or not', async () => {
			switchState(on, 'site-wait-refused');
			stall.ms = 60_000;
			const rows = [ROW, { id: 'row-2', ep_no: '4', title: 'Second Show' }];
			const second = show('102', 'Second Show', 24);
			// The first show's check is refused; the second's never answers.
			mountHome({
				rows,
				shows: { a: SHOW, b: second },
				check: (id) => (id === '101' ? Promise.resolve(errorAnswer(503) as Response) : never())
			});
			await until(
				() => unsure(ROW.id, SHOW.canonical_title) && unsure('row-2', 'Second Show'),
				'both cards drawn without a number'
			);
		});

		it('a check that lands after the card was drawn without a number leaves it so', async () => {
			switchState(on, 'site-wait-late');
			let release!: () => void;
			const late = new Promise<void>((r) => (release = r));
			mountHome({
				rows: [ROW],
				shows: { a: SHOW },
				check: () => late.then(() => counted(10))
			});
			await until(() => unsure(ROW.id, SHOW.canonical_title), 'the card drawn without a number');
			release();
			await sleep(400);
			expect(unsure(ROW.id, SHOW.canonical_title)).toBe(true);
			expect(text(ROW.id)).not.toContain(m.home_resume_episode_label({ episode: 10 }));
		});

		it('pressing a card drawn without a number plays the episode the click works out', async () => {
			switchState(on, 'site-wait-press');
			const { played } = mountHome({
				rows: [ROW],
				shows: { a: SHOW },
				check: never,
				// The site answers the click's own lookup: it carries 10.
				lookup: () => counted(10)
			});
			await until(() => unsure(ROW.id, SHOW.canonical_title), 'the card drawn without a number');
			button(ROW.id)?.click();
			await until(() => played.length > 0, 'the play');
			expect(played).toEqual(['10']);
		});

		it('a card whose check answers in time names its episode as before', async () => {
			switchState(on, 'site-wait-in-time');
			stall.ms = 60_000;
			mountHome({ rows: [ROW], shows: { a: SHOW }, check: () => counted(10) });
			await until(() => names(ROW.id, 10), 'the card naming episode 10');
		});
	});
}

for (const on of [false, true]) {
	describe(`what was kept, read after a refused check, with the switch ${on ? 'on' : 'off'}`, () => {
		it('still names the episode it keeps, rather than "Next episode"', async () => {
			switchState(on, 'site-wait-kept-after-refused');
			stall.ms = 60_000;
			let drawnUnsure = false;
			const watch = setInterval(() => {
				if (unsure(ROW.id, SHOW.canonical_title)) drawnUnsure = true;
			}, 5);
			try {
				mountHome({
					rows: [ROW],
					shows: { a: SHOW },
					check: () => Promise.resolve(errorAnswer(503) as Response),
					extra: [
						// What was kept answers well after the refusal.
						http.post(`${API_BASE}/api/availability/batch`, async () => {
							await sleep(150);
							return HttpResponse.json<AvailabilityBatchResponse>({
								cached: { '101': true },
								playable_episode_counts: { '101': 10 }
							});
						})
					]
				});
				await until(() => names(ROW.id, 10), 'the card naming episode 10, from what was kept');
				expect(drawnUnsure).toBe(false);
			} finally {
				clearInterval(watch);
			}
		});
	});
}

describe('Continue cards on a slow or down video site, with the switch off', () => {
	it('a card whose count the backend kept is complete at once, its check ended if it was sent', async () => {
		switchState(false, 'site-wait-kept');
		stall.ms = 60_000;
		const { checked, ended } = mountHome({
			rows: [ROW],
			shows: { a: SHOW },
			kept: { '101': 10 },
			check: never
		});
		await until(() => names(ROW.id, 10), 'the card naming episode 10, from what was kept');
		// Sent beside the read, the check is ended once what was kept
		// answers for the row.
		await until(
			() =>
				checked.filter((id) => id === '101').length === ended.filter((id) => id === '101').length,
			'the check sent for the row ended'
		);
	});

	it('a card whose episode the count cannot move names it at once while its check never answers', async () => {
		switchState(false, 'site-wait-independent');
		stall.ms = 60_000;
		// Left part-way through 10: episode 10 again whatever the site
		// lists.
		savePosition('103', 10, 600, 1420);
		const airing = show('103', 'Airing Show', 12, 'current');
		mountHome({
			rows: [{ id: 'row-3', ep_no: '10', title: 'Airing Show' }],
			shows: { a: airing },
			check: never,
			airing: {
				'103': { aired: 10, next_episode: 11, next_airing_at: null, upcoming: [] }
			}
		});
		await until(() => names('row-3', 10), 'the card naming episode 10');
	});

	it("a card whose count was kept while its row's read was out names its episode with the episode's details", async () => {
		switchState(false, 'site-wait-kept-during-read');
		stall.ms = 60_000;
		// Left part-way through 10: the card asks without the count, and
		// the kept count lands while its row's read, and its first ask,
		// are out.
		savePosition('103', 10, 600, 1420);
		let releaseRead!: () => void;
		const read = new Promise<void>((r) => (releaseRead = r));
		let reads = 0;
		let batched = false;
		mountHome({
			rows: [{ id: 'row-3', ep_no: '10', title: 'Airing Show' }],
			shows: { a: show('103', 'Airing Show', 12) },
			kept: { '103': 12 },
			check: never,
			extra: [
				http.get(`${API_BASE}/api/history/:id/number`, async () => {
					reads += 1;
					await read;
					return HttpResponse.json<HistoryNumber | null>({ ep_no: '10' });
				}),
				http.post(`${API_BASE}/api/availability/batch`, async () => {
					batched = true;
					return HttpResponse.json<AvailabilityBatchResponse>({
						cached: { '103': true },
						playable_episode_counts: { '103': 12 }
					});
				}),
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
					HttpResponse.json<KitsuEpisode[]>(TITLED)
				),
				// The card's first ask, made as it was matched, is still out
				// when the kept count lands.
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					await read;
					return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
				})
			]
		});
		await until(() => reads > 0 && batched, "the row's read out and the kept count read");
		// What was kept lands, and the page hears of it, while the read
		// is still out.
		await sleep(100);
		releaseRead();
		// Episode 10, drawn with its details: its title in place of the
		// bare "Episode 10" line.
		await until(
			() =>
				tag('row-3')?.textContent?.includes('10') === true &&
				text('row-3').includes('Title 10') &&
				button('row-3')?.getAttribute('aria-busy') === 'false',
			"the card naming episode 10 with the episode's title"
		);
	});

	it('a card watched to the aired count waits for its check, never naming an episode first, since what has aired can still move', async () => {
		switchState(false, 'site-wait-aired-edge');
		// Airing, 10 aired, watched to 10: the card reads the episodes
		// after 10 too, which can raise what has aired, so episode 10
		// again is not known until then.
		const airing = show('103', 'Airing Show', 12, 'current');
		mountHome({
			rows: [{ id: 'row-3', ep_no: '10', title: 'Airing Show' }],
			shows: { a: airing },
			check: never,
			airing: {
				'103': { aired: 10, next_episode: 11, next_airing_at: null, upcoming: [] }
			}
		});
		let named = false;
		const watch = setInterval(() => {
			if (
				tag('row-3') !== null ||
				text('row-3').includes(m.home_resume_episode_label({ episode: 10 }))
			)
				named = true;
		}, 5);
		try {
			await until(() => unsure('row-3', 'Airing Show'), 'the card drawn without a number');
		} finally {
			clearInterval(watch);
		}
		expect(named).toBe(false);
	});
});

describe('Continue cards on a slow or down video site, with the switch on', () => {
	/** Watches a card from now on: whether it was ever drawn without a
	 *  number. */
	function watchUnsure(id: string, title: string) {
		let seen = false;
		const timer = setInterval(() => {
			if (unsure(id, title)) seen = true;
		}, 5);
		return {
			seen: () => seen,
			stop: () => clearInterval(timer)
		};
	}

	it('once the site is found down, a card whose count was kept names its episode from it, never "Next episode" first, its check ended', async () => {
		switchState(true, 'site-wait-kept-down-on');
		const watch = watchUnsure(ROW.id, SHOW.canonical_title);
		try {
			const { checked, ended } = mountHome({
				rows: [ROW],
				shows: { a: SHOW },
				kept: { '101': 10 },
				check: never
			});
			await until(() => names(ROW.id, 10), 'the card naming episode 10, from what was kept');
			expect(watch.seen()).toBe(false);
			await until(
				() => checked.includes('101') && ended.includes('101'),
				'the check sent for the row ended'
			);
		} finally {
			watch.stop();
		}
	});

	it('a refused check: a card whose count was kept names it, and one with nothing kept says "Next episode"', async () => {
		switchState(true, 'site-wait-kept-refused-on');
		stall.ms = 60_000;
		const second = show('102', 'Second Show', 24);
		mountHome({
			rows: [ROW, { id: 'row-2', ep_no: '4', title: 'Second Show' }],
			shows: { a: SHOW, b: second },
			kept: { '101': 10 },
			check: (id) => (id === '102' ? Promise.resolve(errorAnswer(503) as Response) : never())
		});
		await until(
			() => names(ROW.id, 10) && unsure('row-2', 'Second Show'),
			'the kept card naming 10, the other drawn without a number'
		);
	});

	/** A card's check in the sources' mode that settled nothing, for
	 *  `why`: no source could be reached, or one answered and nothing
	 *  it said settles it. */
	const settledNothing = (why: 'unreachable' | 'unanswered') =>
		Promise.resolve(
			HttpResponse.json<ShowOffer>({
				available: false,
				episode_count: null,
				extra_episodes: [],
				unsettled: why,
				known_upto: null,
				also_playable: [],
				withheld: [],
				pending: false,
				revision: `nothing-${why}`
			}) as Response
		);

	it('a check that could reach no source gives up every card still waiting at once, the stall or not', async () => {
		switchState(true, 'site-wait-unreached-on');
		stall.ms = 60_000;
		const second = show('102', 'Second Show', 24);
		mountHome({
			rows: [ROW, { id: 'row-2', ep_no: '4', title: 'Second Show' }],
			shows: { a: SHOW, b: second },
			// The first show's check reached no source; the second's never answers.
			check: (id) => (id === '101' ? settledNothing('unreachable') : never())
		});
		// Inside the app's own five-second stall too, so the case holds
		// even if the stall's mock stopped reaching Home.
		await until(
			() => unsure(ROW.id, SHOW.canonical_title) && unsure('row-2', 'Second Show'),
			'both cards drawn without a number',
			2000
		);
	});

	it('a check that settled nothing from a site that answered gives up its own card alone', async () => {
		switchState(true, 'site-wait-unanswered-on');
		stall.ms = 60_000;
		const second = show('102', 'Second Show', 24);
		mountHome({
			rows: [ROW, { id: 'row-2', ep_no: '4', title: 'Second Show' }],
			shows: { a: SHOW, b: second },
			check: (id) => (id === '101' ? settledNothing('unanswered') : never())
		});
		await until(
			() => unsure(ROW.id, SHOW.canonical_title),
			'the first card drawn without a number'
		);
		// Found down, the second card would have been given up with it.
		await tick();
		expect(unsure('row-2', 'Second Show')).toBe(false);
		expect(button('row-2')?.getAttribute('aria-busy')).toBe('true');
	});

	it('a card named from what was kept keeps that episode when its check answers late', async () => {
		switchState(true, 'site-wait-kept-late-on');
		let release!: () => void;
		const late = new Promise<void>((r) => (release = r));
		mountHome({
			rows: [ROW],
			shows: { a: SHOW },
			kept: { '101': 10 },
			check: () => late.then(() => counted(8))
		});
		await until(() => names(ROW.id, 10), 'the card naming episode 10, from what was kept');
		release();
		await sleep(400);
		expect(names(ROW.id, 10)).toBe(true);
	});

	it('with the site found down earlier in the launch, a card whose count was kept names it at once', async () => {
		switchState(true, 'site-wait-kept-launch-down-on');
		stall.ms = 60_000;
		launchSite.down = true;
		const watch = watchUnsure(ROW.id, SHOW.canonical_title);
		try {
			mountHome({ rows: [ROW], shows: { a: SHOW }, kept: { '101': 10 }, check: never });
			await until(() => names(ROW.id, 10), 'the card naming episode 10, from what was kept');
			expect(watch.seen()).toBe(false);
		} finally {
			watch.stop();
		}
	});

	it('a kept count does not stand in for the check while the site answers: the card waits for it', async () => {
		switchState(true, 'site-wait-kept-on');
		stall.ms = 60_000;
		const { checked } = mountHome({
			rows: [ROW],
			shows: { a: SHOW },
			kept: { '101': 10 },
			check: never
		});
		await until(() => checked.includes('101'), 'the check sent');
		await sleep(300);
		expect(button(ROW.id)?.getAttribute('aria-busy')).toBe('true');
		expect(tag(ROW.id)).toBeNull();
	});

	it('a card whose episode the count cannot move still waits for its check', async () => {
		switchState(true, 'site-wait-independent-on');
		stall.ms = 60_000;
		const airing = show('103', 'Airing Show', 12, 'current');
		const { checked } = mountHome({
			rows: [{ id: 'row-3', ep_no: '10', title: 'Airing Show' }],
			shows: { a: airing },
			check: never,
			airing: {
				'103': { aired: 10, next_episode: 11, next_airing_at: null, upcoming: [] }
			}
		});
		await until(() => checked.includes('103'), 'the check sent');
		await sleep(300);
		expect(tag('row-3')).toBeNull();
		expect(text('row-3')).not.toContain(m.home_resume_episode_label({ episode: 10 }));
	});
});
