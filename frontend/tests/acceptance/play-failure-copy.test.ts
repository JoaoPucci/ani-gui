// Acceptance: the rewired play-failure surfaces render the shared
// copy — including the one per-surface override.
//
// The unification retired the home and detail pages' inline mappers
// onto the shared one; these cases mount those routes, fail a real
// play through the typed SSE payload, and assert the rendered
// message, so a dropped call or a wrong option at either Svelte
// adapter cannot hide behind green unit tests.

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

import HomePage from '../../src/routes/+page.svelte';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AiringStatus,
	AniErrorPayload,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryNumber,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, wire } from '../answers';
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

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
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

const UPSTREAM_503 = wire<AniErrorPayload>({
	kind: 'upstream',
	status: 503,
	key: 'error.network.upstream'
});

describe('home — a resume failure renders the shared copy', () => {
	it('a provider 503 names the source as down', async () => {
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/history`, () =>
				HttpResponse.json<HistoryEntry[]>([{ ep_no: '3', id: 'provider-1', title: 'Cowboy Bebop' }])
			),
			// The row read again before it resumes reads as it did.
			http.get(`${API_BASE}/api/history/provider-1/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '3' })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([
					{ ...kitsuRef('1', 'Cowboy Bebop', 26), status: 'finished' }
				])
			),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 26,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([])
			),
			http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({})),
			http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, () =>
				HttpResponse.json<string | null>(null)
			),
			http.get(`${API_BASE}/api/title-match`, () => HttpResponse.json<string | null>(null)),
			http.put(`${API_BASE}/api/title-match`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([]))
		);

		app = mount(HomePage, { target });
		const resumeButton = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				b.textContent?.includes('Cowboy Bebop')
			) ?? null;
		await until(() => resumeButton() !== null, 'the resolved Continue card');

		const streamsBefore = FakeEventSource.instances.length;
		resumeButton()!.click();
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the resume resolve stream'
		);
		FakeEventSource.instances[FakeEventSource.instances.length - 1].dispatch('error', UPSTREAM_503);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_source_down()),
			'the source-down copy on the resume failure overlay'
		);
	});
});

describe('detail — play failures render the shared copy with the override', () => {
	const KITSU_ID = '42';
	const TITLE = 'Ongoing Show';

	function useDetailHandlers() {
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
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
				HttpResponse.json<KitsuEpisode[]>(
					Array.from({ length: 12 }, (_, i) => ({
						id: `ep-${i + 1}`,
						number: i + 1,
						relative_number: i + 1,
						canonical_title: `Episode ${i + 1}`,
						season_number: null,
						synopsis: null,
						thumbnail: null,
						length: 24,
						airdate: '2019-01-01'
					}))
				)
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
			// The episode verdict asks the availability cache about the
			// other audio; here it holds no answer.
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([])),
			http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({}))
		);
	}

	const tile = (n: number) =>
		(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;

	async function mountAndFailEpisode(episode: number, payload: string) {
		setParams({ id: KITSU_ID });
		app = mount(DetailPage, { target });
		await until(() => tile(episode) !== null, `the tile for episode ${episode}`);
		tile(episode)!.click();
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => i.url.includes(`episode=${episode}`) && !i.url.includes('prefetch=1')
				),
			"the click's interactive stream"
		);
		const interactive = FakeEventSource.instances
			.filter((i) => i.url.includes(`episode=${episode}`) && !i.url.includes('prefetch=1'))
			.pop()!;
		interactive.dispatch('error', payload);
	}

	it('a provider 503 names the source as down', async () => {
		useDetailHandlers();
		await mountAndFailEpisode(3, UPSTREAM_503);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_source_down()),
			'the source-down copy on the play failure overlay'
		);
	});

	it('an episode the source does not carry names the episode, not the title', async () => {
		// The override above is for a title the catalogue lacks; a show
		// that was found without this episode must not fall into it.
		useDetailHandlers();
		await mountAndFailEpisode(
			5,
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_episode_unavailable()),
			'the episode-unavailable copy on the play failure overlay'
		);
	});

	it('an episode with no dub says so and points at the subtitles', async () => {
		// Every file served as the dub held the original audio. The
		// episode is there, so neither the missing-episode copy nor the
		// retry copy fits, whether or not a source was seen serving the
		// sub.
		useDetailHandlers();
		await mountAndFailEpisode(
			4,
			wire<AniErrorPayload>({ kind: 'no_dub', key: 'error.play.no_dub', sub_served: true })
		);
		await until(
			() => (target.textContent ?? '').includes(m.backend_error_play_no_dub()),
			'the no-dub copy on the play failure overlay'
		);
		expect(target.textContent).not.toContain(m.play_play_failure_episode_unavailable());
		expect(target.textContent).not.toContain(m.play_play_failure_generic());
	});

	it("a stream server that did not serve names the source's video server, not the connection", async () => {
		// The chain's verdict for a host that did not answer, or
		// answered nothing playable, past searches that answered. The
		// payload carries the stage and host for the backend log;
		// neither reaches the overlay, and nor does the connection copy
		// the same failure used to be shown as.
		useDetailHandlers();
		await mountAndFailEpisode(
			6,
			wire<AniErrorPayload>({
				kind: 'stream_server_failed',
				key: 'error.play.stream_server_failed',
				stage: 'embed',
				host: 'video-host.example'
			})
		);
		await until(
			() => (target.textContent ?? '').includes(m.backend_error_play_stream_server_failed()),
			'the stream-server copy on the play failure overlay'
		);
		expect(target.textContent).not.toContain('video-host.example');
		expect(target.textContent).not.toContain(m.play_play_failure_network());
	});

	it('a host whose name did not resolve is named, with the DNS or VPN settings to check', async () => {
		// The provider's host did not resolve on this machine — a DNS
		// filter or a VPN's resolver answering no address for it. The
		// overlay names the host so the user knows what to unblock,
		// not the connection copy that would send them to a working
		// connection.
		useDetailHandlers();
		await mountAndFailEpisode(
			8,
			wire<AniErrorPayload>({
				kind: 'dns_failed',
				key: 'error.network.dns_failed',
				host: 'listing.invalid'
			})
		);
		await until(
			() =>
				(target.textContent ?? '').includes(
					m.backend_error_network_dns_failed({ host: 'listing.invalid' })
				),
			'the lookup-failure copy on the play failure overlay'
		);
		expect(target.textContent).toContain('listing.invalid');
		expect(target.textContent).not.toContain(m.play_play_failure_network());
	});

	it('a source answer the resolver could not read says so, and that an update may fix it', async () => {
		// The provider answered with a page this version no longer
		// reads. The detail is for the backend log; the overlay says
		// what happened instead of the generic try-again-later.
		useDetailHandlers();
		await mountAndFailEpisode(
			7,
			wire<AniErrorPayload>({
				kind: 'parse_failed',
				key: 'error.scraper.parse_failed',
				detail: 'the page is not the search shape'
			})
		);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_unreadable()),
			'the unreadable-answer copy on the play failure overlay'
		);
		expect(target.textContent).not.toContain(m.play_play_failure_generic());
		expect(target.textContent).not.toContain('search shape');
	});

	it("a catalogue miss keeps this surface's definitive phrasing", async () => {
		// The one per-surface override the unification preserved: the
		// detail page states the miss definitively instead of the
		// other surfaces' hedge.
		useDetailHandlers();
		await mountAndFailEpisode(
			4,
			wire<AniErrorPayload>({ kind: 'no_results', key: 'error.search.no_results' })
		);
		await until(
			() => (target.textContent ?? '').includes(m.detail_error_play_no_results()),
			'the definitive catalogue-miss copy'
		);
	});
});
