// Acceptance: a show that cannot be read, whose failure's wording
// throws, still shows that it could not be read.
//
// The show page and the player read the show as they open and word a
// failed read in the read's catch. A throw while wording left the page
// on its loading look with nothing said, and rejected out of a read
// nobody holds. Each case breaks the wording of the read's own failure
// once and asks that the page says the show could not be read, in plain
// words, with the throw logged once and nothing escaping.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';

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
vi.mock('$lib/account/push-watched', () => ({
	syncWatchedToTrackers: vi.fn(async () => {})
}));
// Wording the show read's failure (it carries MARK) throws once.
const MARK = 'the show read failed';
const broken = vi.hoisted(() => ({ wording: null as Error | null }));
vi.mock('$lib/play/error-copy', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/error-copy')>();
	return {
		...real,
		describeError: (...a: Parameters<typeof real.describeError>) => {
			const e = a[0] as { detail?: unknown } | null;
			const thrown = broken.wording;
			if (thrown && e?.detail === 'the show read failed') {
				broken.wording = null;
				throw thrown;
			}
			return real.describeError(...a);
		}
	};
});

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';

import type { Config, HistoryRowByKitsu, KitsuAnimeRef, KitsuEpisode } from '../../src/lib/api';
import { errorAnswer } from '../answers';

const KITSU_ID = '42';

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	constructor(url: string) {
		this.url = url;
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	window.localStorage.clear();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	g.EventSource = FakeEventSource;
	broken.wording = null;
	escaped = [];
	process.on('unhandledRejection', note);
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			errorAnswer(502, { kind: 'metadata', key: 'error.metadata.source', detail: MARK })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([]))
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	process.off('unhandledRejection', note);
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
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
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('a show read that fails, whose wording throws', () => {
	it('the show page says the show could not be read, in plain words', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		app = mount(DetailPage, { target });
		const alert = () => target.querySelector('[role="alert"]');
		await until(() => alert()?.querySelector('.state-detail') != null, 'the load failure');
		expect(alert()!.querySelector('.state-headline')?.textContent?.trim()).toBe(
			m.detail_error_load_headline()
		);
		expect(alert()!.querySelector('.state-detail')?.textContent?.trim()).toBe(
			m.errors_reason_generic()
		);
		await new Promise((r) => setTimeout(r, 50));
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('the player says the show could not be read, in plain words', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		setUrl(`/play/${KITSU_ID}`, { episode: '3' });
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		app = mount(PlayPage, { target });
		const said = m.play_error_load_failed({ reason: m.errors_reason_generic() });
		await until(
			() =>
				Array.from(target.querySelectorAll('.player-empty')).some(
					(p) => p.textContent?.trim() === said
				),
			'the load failure'
		);
		await new Promise((r) => setTimeout(r, 50));
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it("the player's episode strip says its page could not be read, in plain words", async () => {
		// The show reads; the strip's episodes do not, and wording that
		// failure throws.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'Strip Show', 12),
					// No count to pad the strip with: what it shows is what it read.
					episode_count: null
				})
			),
			http.post(`${API_BASE}/api/availability`, () =>
				errorAnswer(502, { kind: 'network', key: 'error.network', detail: 'down' })
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				errorAnswer(502, { kind: 'metadata', key: 'error.metadata.source', detail: MARK })
			)
		);
		setUrl(`/play/${KITSU_ID}`, { episode: '3' });
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		app = mount(PlayPage, { target });
		const said = m.play_episodes_error_message({ reason: m.errors_reason_generic() });
		await until(
			() =>
				Array.from(target.querySelectorAll('.ep-list-empty')).some(
					(p) => p.textContent?.trim() === said
				),
			'the strip failure'
		);
		await new Promise((r) => setTimeout(r, 50));
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it("the show page's episode grid says its page could not be read", async () => {
		// The show reads; the grid's episodes do not, and wording that
		// failure throws.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, 'Grid Show', 12))
			),
			http.post(`${API_BASE}/api/availability`, () =>
				errorAnswer(502, { kind: 'network', key: 'error.network', detail: 'down' })
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				errorAnswer(502, { kind: 'metadata', key: 'error.metadata.source', detail: MARK })
			)
		);
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		app = mount(DetailPage, { target });
		await until(
			() =>
				target.querySelector('.ep-grid-foot-warn')?.textContent?.trim() ===
				m.detail_episodes_error_message(),
			'the grid failure'
		);
		await new Promise((r) => setTimeout(r, 50));
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it("the show page's episode grid keeps the titles Kitsu did answer", async () => {
		// Grid page 2 (episodes 13 to 24) spans two of Kitsu's pages. The
		// first answers, the second fails, and wording that failure throws.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const answered = Array.from({ length: 20 }, (_, i) => ({
			id: `ep-${i + 1}`,
			number: i + 1,
			relative_number: i + 1,
			season_number: 1,
			canonical_title: `Kitsu title ${i + 1}`,
			synopsis: null,
			airdate: '2020-01-01',
			length: 24,
			thumbnail: null
		})) as KitsuEpisode[];
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, 'Grid Show', 24))
			),
			http.post(`${API_BASE}/api/availability`, () =>
				errorAnswer(502, { kind: 'network', key: 'error.network', detail: 'down' })
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) =>
				new URL(request.url).searchParams.get('page') === '2'
					? errorAnswer(502, { kind: 'metadata', key: 'error.metadata.source', detail: MARK })
					: HttpResponse.json<KitsuEpisode[]>(answered)
			)
		);
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		app = mount(DetailPage, { target });
		await until(
			() =>
				target.querySelector('.ep-grid-foot-warn')?.textContent?.trim() ===
				m.detail_episodes_error_message(),
			'the grid failure'
		);
		expect(target.querySelector('li[data-ep-num="13"]')?.textContent).toContain('Kitsu title 13');
		await new Promise((r) => setTimeout(r, 50));
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});
});
