// Acceptance: a show of one video is not called an episode by the
// failure copy of the show page's Watch, of a Continue card on Home, or
// of the player's own replay, and the player's trail ends at the show.
// Each case mounts the route, fails a real play through the typed SSE
// payload, and asserts the message the surface chose: every message
// reads as its own key here, so the film's copy is told from the
// episode copy even while the two hold the same words.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { playerVideo, playerVideoInSlot } from './player-video';
import { breadcrumb } from '../../src/lib/breadcrumb';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

// Every message reads as its own key, so a case tells which message a
// surface chose even while two keys hold the same words.
vi.mock('$lib/paraglide/messages', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/paraglide/messages')>();
	const keyed = Object.fromEntries(Object.keys(real.m).map((key) => [key, () => key]));
	return { ...keyed, m: keyed };
});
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
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AniErrorPayload,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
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

describe('a show of one video — the failure copy names no episode', () => {
	const KITSU_ID = '43';
	const TITLE = 'A Film';
	const VERDICT = wire<AniErrorPayload>({
		kind: 'episode_unavailable',
		key: 'error.play.episode_unavailable'
	});

	it("on the show page, a failed Watch says the film's own copy", async () => {
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, TITLE, 1),
					subtype: 'movie',
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 1,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([])),
			http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({}))
		);
		setParams({ id: KITSU_ID });
		app = mount(DetailPage, { target });
		const watch = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find(
				(b) => b.textContent?.includes(m.detail_play_button_watch()) && !b.disabled
			) ?? null;
		await until(() => watch() !== null, 'the Watch button');
		watch()!.click();
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => i.url.includes('episode=1') && !i.url.includes('prefetch=1')
				),
			"the Watch button's stream"
		);
		FakeEventSource.instances
			.filter((i) => i.url.includes('episode=1') && !i.url.includes('prefetch=1'))
			.pop()!
			.dispatch('error', VERDICT);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_episode_unavailable_single()),
			"the film's episode-verdict copy"
		);
	});

	it("on Home, a Continue card's failed play says the film's own copy", async () => {
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/history`, () =>
				HttpResponse.json<HistoryEntry[]>([{ ep_no: '1', id: 'provider-9', title: TITLE }])
			),
			http.get(`${API_BASE}/api/history/provider-9/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '1' })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([
					{ ...kitsuRef(KITSU_ID, TITLE, 1), subtype: 'movie', status: 'finished' }
				])
			),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 1,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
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
		const card = () =>
			Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(TITLE)) ??
			null;
		await until(() => card() !== null, 'the resolved Continue card');
		const streamsBefore = FakeEventSource.instances.length;
		card()!.click();
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the resume resolve stream'
		);
		FakeEventSource.instances[FakeEventSource.instances.length - 1].dispatch('error', VERDICT);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_episode_unavailable_single()),
			"the film's episode-verdict copy on the resume failure overlay"
		);
	});
});

describe("a film's player — its failure copy and its trail name no episode", () => {
	const VERDICT = wire<AniErrorPayload>({
		kind: 'episode_unavailable',
		key: 'error.play.episode_unavailable'
	});
	const KITSU_ID = '44';
	const TITLE = 'A Film In The Player';

	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;
	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});
	/** The video sources' rollout switch in the state `on` names, and a
	 *  backend launched in it. */
	function switchState(on: boolean, name: string) {
		factsSeen(`${name}-${on}-before`);
		factsSeen(`${name}-${on}`);
		if (!on) return;
		const w = window as unknown as FlagsBridge;
		bridge = w.aniGui;
		w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
	}

	for (const on of [false, true]) {
		it(`the replay after a mid-play failure finds no stream: the film's own copy, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'film-player');
			server.use(
				http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
				http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
					HttpResponse.json<KitsuAnimeRef>({
						...kitsuRef(KITSU_ID, TITLE, 1),
						subtype: 'movie',
						status: 'finished'
					})
				),
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
				http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
				// The film's check, as the sources answer it with the switch on.
				http.post(`${API_BASE}/api/availability`, () =>
					HttpResponse.json<AvailabilityResponse | ShowOffer>(
						on
							? {
									available: true,
									episode_count: 1,
									extra_episodes: [],
									known_upto: 1,
									also_playable: [],
									withheld: [],
									joined: [],
									pending: false,
									revision: 'r1'
								}
							: availabilityAnswer({
									available: true,
									episode_count: 1,
									extra_episodes: [],
									episode_count_approximate: false
								})
					)
				),
				http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
					HttpResponse.json<HistoryRowByKitsu | null>(null)
				),
				http.get(`${API_BASE}/api/download/default-dir`, () =>
					HttpResponse.json<string | null>('/dl')
				),
				http.post(
					`${API_BASE}/api/play/mark-watched`,
					() => new HttpResponse(null, { status: 204 })
				),
				http.post(
					`${API_BASE}/api/play/cache/evict`,
					() => new HttpResponse(null, { status: 204 })
				),
				http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
					HttpResponse.json<SkipInterval[]>([])
				)
			);
			setParams({ id: KITSU_ID });
			setUrl(`/play/${KITSU_ID}`, { session: 'session-film', episode: '1', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => playerVideoInSlot(), 'the video in its slot');
			await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

			// The trail ends at the film: Home, then the show, no episode.
			await until(
				() => get(breadcrumb).some((segment) => segment.label === TITLE),
				'the trail to name the film'
			);
			expect(get(breadcrumb).at(-1)?.label).toBe(TITLE);

			// The stream fails mid-play, as Chromium reports a network failure,
			// and the player's own recovery plays the film again: no stream.
			const plays = () =>
				FakeEventSource.instances.filter(
					(i) => i.url.includes('/api/play/stream') && !i.url.includes('prefetch=1')
				);
			const before = plays().length;
			const video = playerVideo();
			video.currentTime = 300;
			Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
			video.dispatchEvent(new Event('error'));
			const failure = () => target.querySelector('[role="alertdialog"]');
			await until(() => plays().length > before, 'the film played again');
			plays().at(-1)!.dispatch('error', VERDICT);
			await until(() => failure() !== null, 'the play failure overlay');
			const text = failure()?.textContent ?? '';
			expect(text).toContain(m.play_error_play_headline_single());
			expect(text).toContain(m.play_play_failure_episode_unavailable_single());
			expect(text).not.toContain('play_error_play_headline_range');
			expect(get(breadcrumb).at(-1)?.label).toBe(TITLE);
		});
	}
});
