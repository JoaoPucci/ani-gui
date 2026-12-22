// Acceptance: the show page's watch-order strip.
//
// A show that belongs to a run of seasons shows, under its masthead,
// what comes before it and what comes after, its place ("03 of 04"
// in the masthead eyebrow where the run is one line), and a card for
// the entry the viewer is part-way through elsewhere in the run. The
// order setting decides the neighbours. A franchise that cannot be
// read leaves the page as it was, with no strip and no error. Where
// the strip shows, the franchise it links to is left out of "Similar
// titles", and nothing else is. A show with no strip whose franchise
// page still lists other titles gets the strip's franchise link on its
// own, and "Similar titles" leaves those titles out the same way.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { answerResponse, type ScenarioInputs } from './watch-order-answers';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { availabilityAnswer } from '../answers';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import {
	__resetApiBaseForTests,
	type AiringStatus,
	type AvailabilityBatchResponse,
	type AvailabilityResponse,
	type Config,
	type Franchise,
	type HistoryRowByKitsu,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type FranchiseEntry,
	type LinkOutcome
} from '../../src/lib/api';
import { appLinkDeps } from '../../src/lib/history/link-deps';

const KITSU_ID = '42';

const entry = (id: string, title: string, subtype: string, start: string): FranchiseEntry => ({
	id,
	title,
	subtype,
	start,
	episodes: 12,
	status: 'finished',
	poster: null,
	cover: null
});

// Link order: Origins → Saga → Second Arc → Final Arc. Origins is a
// prequel story released after Second Arc, so release order puts it
// between Second Arc and Final Arc.
const ORIGINS = entry('5', 'Saga: Origins', 'OVA', '2013-04-01');
const SAGA = entry('10', 'Saga', 'TV', '2010-01-01');
const SECOND = entry('42', 'Saga: Second Arc', 'TV', '2012-01-01');
const FINAL = entry('50', 'Saga: Final Arc', 'TV', '2014-01-01');

const FRANCHISE: Franchise = {
	anchor: KITSU_ID,
	name: 'Saga',
	name_from: '10',
	entries: [SAGA, SECOND, ORIGINS, FINAL],
	links: [
		['10', '42'],
		['42', '50'],
		['5', '10']
	],
	versions: [],
	films: [],
	sides: [],
	recaps: [],
	parents: {},
	complete: true
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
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

type HistoryRowFixture = { ep_no: string; id: string; title: string; kitsu_id?: string };

/** The walk's answer: a franchise, one held until it lands, or a failure. */
type Walk = Franchise | Promise<Franchise> | 'fail';

interface ShowOptions {
	order?: Config['watch_order'];
	settings?: () => Response | Promise<Response>;
	franchise?: Walk;
	/** Null: the history read fails. */
	history?: HistoryRowFixture[] | null;
	/**
	 * The row the backend names for an id where it is not the row that
	 * recorded it (`history_claim::names`): a row whose recorded entry
	 * Kitsu deleted, named by its stored mapping or title match.
	 */
	named?: Record<string, HistoryRowFixture>;
	similar?: string[];
}

/**
 * What the resume lookup names for each id: the row that recorded it,
 * or the one the backend names for it where that is another; none when
 * the history cannot be read.
 */
function resumesOf(
	history: HistoryRowFixture[] | null | undefined,
	named: Record<string, HistoryRowFixture> = {}
): Record<string, string> | null {
	if (history === null) return null;
	const out: Record<string, string> = {};
	for (const r of history ?? []) if (r.kitsu_id) out[r.kitsu_id] = r.ep_no;
	for (const [id, r] of Object.entries(named)) out[id] = r.ep_no;
	return out;
}

/**
 * The show route for `id`: the backend's answer recorded for the walk
 * `walk` answers, the history `opts` describes and the order setting.
 */
function showRoute(id: string, walk: () => Walk, opts: ShowOptions, onRead?: () => void) {
	return http.post(`${API_BASE}/api/watch-order/${id}/show`, async () => {
		onRead?.();
		const w = walk();
		if (w === 'fail') return new HttpResponse(null, { status: 503 });
		const inputs: ScenarioInputs = {
			route: 'show',
			id,
			order: opts.order ?? 'linked',
			franchise: await w,
			resumes: resumesOf(opts.history, opts.named)
		};
		return answerResponse('detail-watch-order-strip', inputs);
	});
}

/** The page's reads, with the franchise answered by `franchise`. */
function useShow(opts: ShowOptions = {}) {
	const calls = { franchise: 0 };
	const similar = (opts.similar ?? []).map((id) => kitsuRef(id, `Similar ${id}`, 12));
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			opts.settings
				? opts.settings()
				: HttpResponse.json<Config>({ ...appConfig(), watch_order: opts.order ?? 'linked' })
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Saga: Second Arc', 12),
				subtype: 'TV'
			})
		),
		showRoute(
			KITSU_ID,
			() => opts.franchise ?? FRANCHISE,
			opts,
			() => calls.franchise++
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>(similar)),
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({
				cached: Object.fromEntries(similar.map((s) => [s.id, true])),
				playable_episode_counts: {}
			})
		),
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
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({}))
	);
	return calls;
}

/** The strip: the section headed "Watch order". */
const strip = (): HTMLElement | null =>
	[...target.querySelectorAll('section')].find(
		(s) => s.querySelector('h2 .eyebrow-key')?.textContent === m.watchorder_strip_eyebrow()
	) ?? null;
const tile = (id: string) => strip()?.querySelector(`a[href="/anime/${id}"]`) ?? null;
const eyebrow = () => target.querySelector('.masthead-text .eyebrow')?.textContent ?? '';
const title = () => target.querySelector('h1.title')?.textContent ?? '';
/** What a screen reader reads for `el`: its text outside `aria-hidden` parts. */
function spoken(el: Element): string {
	const out: string[] = [];
	const walk = (n: Node) => {
		if (n instanceof Element && n.getAttribute('aria-hidden') === 'true') return;
		if (n.nodeType === Node.TEXT_NODE) out.push(n.textContent ?? '');
		n.childNodes.forEach(walk);
	};
	walk(el);
	return out.join(' ').replace(/\s+/g, ' ').trim();
}
const similarCard = (id: string) =>
	target.querySelector(`section.similar a[href="/anime/${id}"]`) ?? null;

describe('detail route — the watch-order strip', () => {
	it('shows what comes before and after, and the place in the run', async () => {
		useShow();
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		expect(tile('10')).not.toBeNull();
		expect(tile('50')).not.toBeNull();
		// Each tile by the title the rest of the app shows for it: the
		// words it shares with the run are not cut.
		expect(tile('50')!.querySelector('.tile-title')?.textContent).toBe('Saga: Final Arc');
		expect(tile('50')!.getAttribute('title')).toBe('Saga: Final Arc');
		expect(strip()!.textContent).toContain(m.watchorder_strip_word_prequel());
		expect(strip()!.textContent).toContain(m.watchorder_strip_word_sequel());
		// The page's own entry is marked, not linked.
		expect(tile(KITSU_ID)).toBeNull();
		expect(eyebrow()).toContain(m.watchorder_strip_position({ position: '03', total: '04' }));
	});

	it("links to the whole franchise from the strip's footer", async () => {
		useShow();
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		const link = strip()!.querySelector(`a[href="/anime/${KITSU_ID}/franchise"]`);
		expect(link).not.toBeNull();
		expect(link!.textContent).toContain(m.watchorder_strip_franchise_stack_title());
		expect(link!.textContent).toContain(m.watchorder_strip_franchise_stack_main({ count: 4 }));
	});

	it('keeps the franchise link beside the card for the entry being watched', async () => {
		useShow({
			history: [{ id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '5' }]
		});
		app = mount(DetailPage, { target });
		await until(() => tile('5') !== null, 'the watching card');
		expect(strip()!.querySelector(`a[href="/anime/${KITSU_ID}/franchise"]`)).not.toBeNull();
	});

	it('shows no strip and no error when the franchise cannot be read', async () => {
		const calls = useShow({ franchise: 'fail' });
		app = mount(DetailPage, { target });
		await until(() => title() !== '' && calls.franchise > 0, 'the page and the franchise read');
		await new Promise((r) => setTimeout(r, 100));
		expect(strip()).toBeNull();
		expect(eyebrow()).not.toContain(m.watchorder_strip_position({ position: '03', total: '04' }));
		expect(target.querySelector('[role="alert"]')).toBeNull();
		expect(title()).toBe('Saga: Second Arc');
	});

	it('takes its neighbours and its place from the order setting', async () => {
		useShow({ order: 'released' });
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		// By release date, Origins (2013) follows Second Arc (2012).
		expect(tile('10')).not.toBeNull();
		expect(tile('5')).not.toBeNull();
		expect(tile('50')).toBeNull();
		expect(strip()!.textContent).toContain(m.watchorder_strip_word_released_after());
		expect(eyebrow()).toContain(m.watchorder_strip_position({ position: '02', total: '04' }));
	});

	it('names the entry being watched elsewhere in the run, as a link to its page', async () => {
		useShow({
			history: [{ id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '5' }]
		});
		app = mount(DetailPage, { target });
		await until(() => tile('5') !== null, 'the watching card');
		expect(tile('5')!.textContent).toContain(m.watchorder_strip_watching_key());
		expect(tile('5')!.textContent).toContain(m.watchorder_meta_progress_open({ episode: 3 }));
	});

	it("follows a link's rows: the strip's progress is read again once a link answers", async () => {
		// A link made anywhere (here, Home or the player) rewrites which
		// show a history row belongs to. The page reads the show's resume
		// again then, and the strip must count the rows the link wrote too,
		// not the ones the visit began with.
		const history: HistoryRowFixture[] = [];
		const calls = useShow({ history });
		server.use(
			http.post(`${API_BASE}/api/history/link`, () =>
				HttpResponse.json<LinkOutcome>({ kitsu_id: '5', linked: [] })
			)
		);
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		// Origins is no neighbour of this entry: only a watching card draws it.
		expect(tile('5')).toBeNull();
		history.push({ id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '5' });
		await appLinkDeps().link('hianime:saga-origins', ['hianime:saga-origins'], '5');
		await until(
			() => tile('5')?.textContent?.includes(m.watchorder_strip_watching_key()) ?? false,
			'the watching card from the linked row'
		);
		expect(tile('5')!.textContent).toContain(m.watchorder_meta_progress_open({ episode: 3 }));
		// The show is read again once, for the link: its first read and the one after.
		expect(calls.franchise).toBe(2);
	});

	it('remembers the rows a link wrote for the next visit of the show', async () => {
		// A show visited again draws its remembered answer in its first
		// frame ($lib/watch-order/session-memo), before its walk answers:
		// that answer has the rows the link wrote, not the ones before it.
		const history: HistoryRowFixture[] = [];
		useShow({ history });
		server.use(
			http.post(`${API_BASE}/api/history/link`, () =>
				HttpResponse.json<LinkOutcome>({ kitsu_id: '5', linked: [] })
			)
		);
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		history.push({ id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '5' });
		await appLinkDeps().link('hianime:saga-origins', ['hianime:saga-origins'], '5');
		await until(() => tile('5') !== null, 'the watching card from the linked row');
		unmount(app);
		app = null;

		// The second visit's walk never answers: only the remembered answer draws.
		useShow({ history, franchise: new Promise<Franchise>(() => {}) });
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the remembered strip');
		expect(tile('5')).not.toBeNull();
		expect(tile('5')!.textContent).toContain(m.watchorder_meta_progress_open({ episode: 3 }));
	});

	it("gives a row's progress to the entry the backend names it for, when Kitsu deleted the recorded one", async () => {
		// The row recorded entry 4, which Kitsu has since deleted; the
		// backend names it for Origins (5), the entry its Continue
		// Watching card was matched to, as the resume lookup does.
		const ROW = { id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '4' };
		useShow({ history: [ROW], named: { '5': ROW } });
		app = mount(DetailPage, { target });
		await until(() => tile('5') !== null, 'the watching card');
		expect(tile('5')!.textContent).toContain(m.watchorder_strip_watching_key());
		expect(tile('5')!.textContent).toContain(m.watchorder_meta_progress_open({ episode: 3 }));
	});

	it('leaves the whole franchise out of Similar titles, and only the franchise', async () => {
		// The strip links to the franchise page, which lists all of it:
		// Origins is in the run but not on the strip, and the film is
		// beside the run, yet neither is a similar title.
		const FILM = entry('60', 'Saga: The Movie', 'movie', '2015-01-01');
		useShow({
			similar: ['10', '50', '5', '60', '77'],
			franchise: { ...FRANCHISE, films: [FILM] }
		});
		app = mount(DetailPage, { target });
		await until(() => strip() !== null && similarCard('77') !== null, 'the strip and Similar');
		expect(similarCard('10')).toBeNull();
		expect(similarCard('50')).toBeNull();
		expect(similarCard('5')).toBeNull();
		expect(similarCard('60')).toBeNull();
	});

	it("leaves the watching card's entry out of Similar titles too", async () => {
		useShow({
			similar: ['5', '77'],
			history: [{ id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '5' }]
		});
		app = mount(DetailPage, { target });
		await until(() => tile('5') !== null && similarCard('77') !== null, 'the card and Similar');
		expect(similarCard('5')).toBeNull();
	});

	it('names each tile and the watching card by the full title, once', async () => {
		useShow({
			history: [{ id: 'hianime:saga-origins', title: 'Saga Origins', ep_no: '3', kitsu_id: '5' }]
		});
		app = mount(DetailPage, { target });
		await until(() => tile('5') !== null, 'the watching card');
		expect(spoken(tile('50')!).startsWith('Saga: Final Arc')).toBe(true);
		expect(spoken(tile('50')!)).not.toMatch(/^Final Arc/);
		expect(spoken(tile('5')!)).toContain('Saga: Origins');
		expect(spoken(tile('5')!).split('Origins').length).toBe(2);
		// What is drawn is the whole title too, not a shortened one.
		expect(tile('5')!.querySelector('.chip-title')?.textContent).toBe('Saga: Origins');
	});

	it('shows no Similar titles card that the strip then takes away', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		useShow({ similar: ['50', '77'], franchise: held.then(() => FRANCHISE) });
		app = mount(DetailPage, { target });
		let sawFifty = false;
		const deadline = Date.now() + 1500;
		while (Date.now() < deadline) {
			if (similarCard('50') !== null) sawFifty = true;
			await new Promise((r) => setTimeout(r, 10));
		}
		release();
		await until(() => strip() !== null && similarCard('77') !== null, 'the strip and Similar');
		expect(sawFifty).toBe(false);
		expect(similarCard('50')).toBeNull();
	});

	it('draws in link order when the settings cannot be read', async () => {
		useShow({ settings: () => new HttpResponse(null, { status: 503 }) });
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		expect(tile('50')).not.toBeNull();
		expect(eyebrow()).toContain(m.watchorder_strip_position({ position: '03', total: '04' }));
	});

	it('shows the strip without progress when the history cannot be read', async () => {
		useShow({ history: null });
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		expect(tile('10')).not.toBeNull();
		expect(strip()!.textContent).not.toContain(m.watchorder_strip_watching_key());
	});

	it('claims no place, total or end for a franchise the backend read only in part', async () => {
		// The walk stopped at its bound: Second Arc is the last entry it
		// reached, which says nothing about whether another follows.
		useShow({
			franchise: { ...FRANCHISE, entries: [SAGA, SECOND], links: [['10', '42']], complete: false }
		});
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		expect(tile('10')).not.toBeNull();
		const text = strip()!.textContent ?? '';
		// No number: Origins, the first entry, is missing from this read,
		// so Second Arc's "02" would be wrong (it is "03").
		expect(text).not.toMatch(/\b0\d\b/);
		expect(text).not.toContain(m.watchorder_strip_position_open({ position: '02' }));
		expect(text).not.toContain(m.watchorder_strip_last());
		expect(text).not.toContain(m.watchorder_strip_first());
		expect(eyebrow()).not.toMatch(/\b\d{2}\b/);
		// The way to the franchise page stays, without counts it may get wrong.
		expect(text).toContain(m.watchorder_strip_franchise_stack_title());
		expect(text).not.toContain(m.watchorder_strip_franchise_stack_main({ count: 2 }));
	});

	it("names a side story's parent stories, and nothing after it", async () => {
		useShow({
			franchise: {
				...FRANCHISE,
				entries: [SAGA, FINAL],
				links: [['10', '50']],
				sides: [SECOND],
				parents: { [KITSU_ID]: ['10', '50'] }
			}
		});
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		expect(tile('10')).not.toBeNull();
		expect(tile('50')).not.toBeNull();
		expect(strip()!.textContent).toContain(m.watchorder_strip_word_parents());
		expect(strip()!.textContent).toContain(m.watchorder_strip_last());
		expect(strip()!.textContent).not.toContain(m.watchorder_strip_join({ count: 2 }));
		expect(eyebrow()).not.toContain(m.watchorder_strip_position({ position: '03', total: '04' }));
	});

	it('keeps no strip or place from the show before, moving to one without a run', async () => {
		useShow();
		const OTHER = '99';
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(OTHER, 'Lone Film', 1), subtype: 'movie' })
			),
			showRoute(OTHER, () => ({ ...FRANCHISE, anchor: OTHER, entries: [], links: [] }), {}),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 1,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${OTHER}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>(null)
			)
		);
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, "the first show's strip");
		setParams({ id: OTHER });
		await until(() => title() === 'Lone Film', 'the second show');
		await new Promise((r) => setTimeout(r, 100));
		expect(strip()).toBeNull();
		expect(eyebrow()).not.toContain(m.watchorder_strip_position({ position: '03', total: '04' }));
	});

	it("shows no strip from a show's franchise that answers after leaving it", async () => {
		// From Second Arc to Final Arc, a member of the same run whose
		// own franchise read fails: Second Arc's answer, arriving late,
		// would place Final Arc at "04 of 04" if the page took it.
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let answered = false;
		useShow({
			franchise: held.then(() => {
				answered = true;
				return FRANCHISE;
			})
		});
		const OTHER = '50';
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER, 'Saga: Final Arc', 12),
					subtype: 'TV'
				})
			),
			showRoute(OTHER, () => 'fail', {}),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 12,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${OTHER}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>(null)
			)
		);
		app = mount(DetailPage, { target });
		await until(() => title() === 'Saga: Second Arc', 'the first show');
		setParams({ id: OTHER });
		await until(() => title() === 'Saga: Final Arc', 'the second show');
		release();
		await until(() => answered, "the first show's franchise answer");
		await new Promise((r) => setTimeout(r, 150));
		expect(strip()).toBeNull();
		expect(eyebrow()).not.toContain(m.watchorder_strip_position({ position: '04', total: '04' }));
	});
});

describe('detail route — the franchise link without a strip', () => {
	// Second Arc as its run alone: nothing comes before or after it, so
	// there is no strip, but the franchise page lists a film and a side
	// story beside it.
	const FILM = entry('60', 'Saga: The Movie', 'movie', '2015-01-01');
	const SIDE = entry('61', 'Saga: Side Story', 'OVA', '2013-01-01');
	const ONE_MAIN = {
		...FRANCHISE,
		entries: [SECOND],
		links: [],
		films: [FILM],
		sides: [SIDE]
	};
	const ALONE = { ...ONE_MAIN, films: [], sides: [] };
	const link = () => target.querySelector(`a[href="/anime/${KITSU_ID}/franchise"]`);

	it('links to the franchise page from a show that is its main story alone', async () => {
		useShow({
			similar: ['60', '61', '77'],
			franchise: ONE_MAIN
		});
		app = mount(DetailPage, { target });
		await until(() => link() !== null && similarCard('77') !== null, 'the link and Similar');
		expect(strip()).toBeNull();
		expect(link()!.textContent).toContain(m.watchorder_strip_franchise_stack_title());
		expect(link()!.textContent).toContain(m.watchorder_strip_franchise_stack_main({ count: 1 }));
		expect(link()!.textContent).toContain(m.watchorder_strip_franchise_stack_films({ count: 1 }));
		// The franchise page lists the film and the side story, so Similar
		// titles leaves them out, as it does beside a strip.
		expect(similarCard('60')).toBeNull();
		expect(similarCard('61')).toBeNull();
		// No place is claimed for a show with nothing before or after it.
		expect(eyebrow()).not.toContain(m.watchorder_strip_position({ position: '01', total: '01' }));
	});

	it('links there without counts from a franchise read in part', async () => {
		useShow({ franchise: { ...ONE_MAIN, complete: false } });
		app = mount(DetailPage, { target });
		await until(() => link() !== null, 'the link');
		expect(strip()).toBeNull();
		expect(link()!.textContent).toContain(m.watchorder_strip_franchise_stack_title());
		expect(link()!.textContent).not.toContain(
			m.watchorder_strip_franchise_stack_main({ count: 1 })
		);
	});

	for (const complete of [true, false]) {
		it(`gives no link for a show that is the franchise alone (read ${complete ? 'whole' : 'in part'})`, async () => {
			const calls = useShow({
				similar: ['77'],
				franchise: { ...ALONE, complete }
			});
			app = mount(DetailPage, { target });
			await until(
				() => calls.franchise > 0 && similarCard('77') !== null,
				'the franchise read and Similar'
			);
			await new Promise((r) => setTimeout(r, 100));
			expect(link()).toBeNull();
			expect(strip()).toBeNull();
		});
	}

	it('keeps the one link in the strip where there is a strip', async () => {
		useShow();
		app = mount(DetailPage, { target });
		await until(() => strip() !== null, 'the strip');
		expect(target.querySelectorAll(`a[href="/anime/${KITSU_ID}/franchise"]`).length).toBe(1);
	});
});

describe('detail route — similar titles before the settings arrive', () => {
	// The strip lists other shows by what the source has in the Settings
	// default. Before the settings answered it filtered in Sub, so a
	// viewer whose default is Dub got shows the source has no dub of. It
	// waits for them, or for their read to fail, and draws nothing first
	// that it would then take back.
	const ONLY_SUB = '88';
	const BOTH = '77';

	/** The batch answers, recording each audio it was asked in: both
	 *  shows in Sub, only one in Dub. */
	function serveBatch(asked: string[]) {
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				const { mode } = (await request.json()) as { mode: string };
				asked.push(mode);
				const cached: Record<string, boolean> =
					mode === 'dub' ? { [BOTH]: true, [ONLY_SUB]: false } : { [BOTH]: true, [ONLY_SUB]: true };
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached,
					playable_episode_counts: {}
				});
			})
		);
	}

	it('filters in the Dub the settings name once they are in, showing nothing before', async () => {
		let answer!: () => void;
		const held = new Promise<void>((r) => (answer = r));
		useShow({
			similar: [BOTH, ONLY_SUB],
			settings: async () => {
				await held;
				return HttpResponse.json<Config>({ ...appConfig('dub'), watch_order: 'linked' });
			}
		});
		const asked: string[] = [];
		serveBatch(asked);
		const fetches = watchPageFetches();
		let sawOnlySub = false;
		let sawAny = false;
		const watch = setInterval(() => {
			if (similarCard(ONLY_SUB) !== null) sawOnlySub = true;
			if (similarCard(BOTH) !== null) sawAny = true;
		}, 5);
		try {
			app = mount(DetailPage, { target });
			await until(() => title() !== '', 'the show');
			await fetches.settled('the page to settle', {
				except: (f) => f.path === '/api/settings'
			});
			expect(sawAny).toBe(false);
			expect(asked).toEqual([]);
			answer();
			await until(() => similarCard(BOTH) !== null, 'Similar');
			expect(asked).toEqual(['dub']);
			expect(sawOnlySub).toBe(false);
			expect(similarCard(ONLY_SUB)).toBeNull();
		} finally {
			clearInterval(watch);
		}
	});

	it('filters in Sub once the settings read has failed', async () => {
		useShow({
			similar: [BOTH, ONLY_SUB],
			settings: () => new HttpResponse(null, { status: 503 })
		});
		const asked: string[] = [];
		serveBatch(asked);
		app = mount(DetailPage, { target });
		await until(
			() => similarCard(BOTH) !== null && similarCard(ONLY_SUB) !== null,
			'Similar, filtered in Sub'
		);
		expect(asked).toEqual(['sub']);
	});
});
