// Acceptance: the detail page's Continue on a recap left part-way
// while extras cannot play.
//
// An extra plays only through hianime. While hianime is down
// (`GET /api/extras` answers unreachable) Continue on the recap could
// only fail: it offers the regular episode after it instead, and goes
// back to the recap once extras play again.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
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
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { savePosition } from '../../src/lib/play/watch-position';
import { readExtrasReach } from '../../src/lib/availability/extras-reach.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	ExtrasView,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Ongoing Show';
/** The last episode the history records as watched. */
const LAST = 7.5;

/** Whether the backend answers that extras cannot play. */
let unreachable = false;

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	closed = false;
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

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(async () => {
	show = { kitsu: 12, aired: 12, provider: 12, last: String(LAST), status: 'finished' };
	extrasAsked = 0;
	airingAsked = 0;
	availabilityAnswered = 0;
	await readExtrasReach(async () => ({ unreachable: false }));
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

/** How many times the page asked whether extras can play. */
let extrasAsked = 0;

/** The show's counts and the episode its history stands at. */

let show = {
	kitsu: 12 as number | null,
	aired: 12,
	provider: 12,
	last: String(LAST),
	status: 'finished' as 'finished' | 'current'
};

/** How many availability answers the page was sent. */
let availabilityAnswered = 0;

/** How many times the page read the airing schedule. */
let airingAsked = 0;

function useShowHandlers() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: show.kitsu,
				status: show.status
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () => {
			airingAsked += 1;
			return HttpResponse.json<AiringStatus>({
				aired: show.aired,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			});
		}),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () => {
			availabilityAnswered += 1;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: show.provider,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/extras`, () => {
			extrasAsked += 1;
			return HttpResponse.json<ExtrasView>({ unreachable });
		}),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>({
				id: 'show-1',
				ep_no: show.last,
				title: TITLE
			})
		),
		// The row read again once the lookup answers reads as it did.
		http.get(`${API_BASE}/api/history/show-1/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: show.last })
		)
	);
}

/** The page's primary action, found by what it says. */
const playButton = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').includes(label)
	) ?? null;

describe('detail route — Continue on a recap while extras cannot play', () => {
	it('offers the regular episode after the recap', async () => {
		unreachable = true;
		savePosition(KITSU_ID, LAST, 600, 1420);
		useShowHandlers();
		app = mount(DetailPage, { target });
		const label = m.detail_play_button_resume({ episode: '8' });
		await until(() => playButton(label) !== null, 'the Play button naming episode 8');
		expect(playButton(m.detail_play_button_resume({ episode: '7.5' }))).toBeNull();
	});

	it('goes back to the recap once extras can play', async () => {
		// The last answer said they cannot: this one flips it back.
		await readExtrasReach(async () => ({ unreachable: true }));
		unreachable = false;
		savePosition(KITSU_ID, LAST, 600, 1420);
		useShowHandlers();
		app = mount(DetailPage, { target });
		const label = m.detail_play_button_resume({ episode: '7.5' });
		await until(() => playButton(label) !== null, 'the Play button naming the recap');
	});
});

describe('detail route — Continue past the count while extras cannot play', () => {
	it('offers the last regular episode for one past the count', async () => {
		// Episode 13 of a show Kitsu counts 12, left part-way; hianime
		// lists 14.
		unreachable = true;
		show = { kitsu: 12, aired: 12, provider: 14, last: '13', status: 'finished' };
		savePosition(KITSU_ID, 13, 600, 1420);
		useShowHandlers();
		app = mount(DetailPage, { target });
		await until(() => extrasAsked > 0, 'the extras question');
		const label = m.detail_play_button_resume({ episode: '12' });
		await until(() => playButton(label) !== null, 'the Play button naming episode 12');
	});

	it("reads the count as the route does: Kitsu's, for a show not on air", async () => {
		// A show Kitsu calls current with nothing scheduled: AniList has
		// 12 aired of Kitsu's 24, and the route lists Kitsu's 24, so
		// episode 20 is a regular one and Continue goes back to it.
		unreachable = true;
		show = { kitsu: 24, aired: 12, provider: 24, last: '20', status: 'current' };
		savePosition(KITSU_ID, 20, 600, 1420);
		useShowHandlers();
		app = mount(DetailPage, { target });
		await until(() => extrasAsked > 0 && airingAsked > 0, 'the extras question and the airing');
		// The schedule lands after its request: let the page draw it.
		await new Promise((r) => setTimeout(r, 300));
		const label = m.detail_play_button_resume({ episode: '20' });
		await until(() => playButton(label) !== null, 'the Play button naming episode 20');
		expect(playButton(m.detail_play_button_resume({ episode: '12' }))).toBeNull();
	});
});

describe('detail route — tiles past the count while extras cannot play', () => {
	it('hides the episodes hianime lists past the count, and shows them once extras play', async () => {
		// Kitsu counts 12; hianime lists 14. Episodes 13 and 14 play only
		// through hianime.
		unreachable = true;
		show = { kitsu: 12, aired: 12, provider: 14, last: '5', status: 'finished' };
		useShowHandlers();
		app = mount(DetailPage, { target });
		await until(() => extrasAsked > 0 && availabilityAnswered > 0, 'the answers');
		await until(() => target.querySelector('li[data-ep-num="12"]') !== null, 'the grid');
		await new Promise((r) => setTimeout(r, 200));
		// The grid pages by twelve: 13 and 14 would make a second page,
		// which the range line names.
		const paged = m.detail_episodes_range_pagination({ epStart: '1', epEnd: '12', total: '12' });
		expect(target.textContent ?? '').toContain(m.detail_episodes_range_all({ count: '12' }));
		expect(target.textContent ?? '').not.toContain(paged);
		unmount(app);
		app = null;
		unreachable = false;
		await readExtrasReach(async () => ({ unreachable: false }));
		extrasAsked = 0;
		useShowHandlers();
		app = mount(DetailPage, { target });
		await until(() => extrasAsked > 0, 'the extras question again');
		await until(() => (target.textContent ?? '').includes(paged), 'the second page of 13 and 14');
	});
});
