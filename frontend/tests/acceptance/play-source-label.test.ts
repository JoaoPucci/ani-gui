// Acceptance: in a debug build the player names the source the video on
// screen plays from — the site, the server row, the host of the player
// page when it is another site's, and the audio — in its controls, so
// it hides with them. It names the session on screen only: nothing
// while a switch's play is on its way, the new session's source once it
// has landed. A release's backend has no such route (404), and the
// player draws no label at all.
//
// The backend's answer is `GET /api/play/source?session=<id>`
// (backend/src/api/play_source.rs). The tier answers it as a release
// does by default (`setup.ts`); the debug cases answer it per session.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { playerVideo, playerVideoInSlot } from './player-video';
import { m } from '../../src/lib/paraglide/messages';
import { watchPageFetches } from './page-fetches';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// A landed switch navigates to the episode it played; following it
// puts the page on that session as the real router would.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => {
		const next = new URL(href, 'http://127.0.0.1:31337');
		setUrl(next.pathname, Object.fromEntries(next.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryEntry,
	KitsuAnimeRef,
	KitsuEpisode,
	PlaySource,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Long Show';
const EPISODES = 12;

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
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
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

function kitsuEpisodes(count: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: '2019-01-01',
		season_number: null
	}));
}

/** The pages' answers; `sources` answers the label's route per session
 *  (a debug build), none of them leaving the tier's 404 (a release). */
function serve(sources?: Record<string, PlaySource>, { autoPlayNext = false } = {}) {
	fetches = watchPageFetches();
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({
				...appConfig(),
				use_custom_player_controls: true,
				auto_play_next: autoPlayNext
			})
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, EPISODES),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: EPISODES,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(EPISODES))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: EPISODES,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([])),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	if (sources) {
		server.use(
			http.get(`${API_BASE}/api/play/source`, ({ request }) => {
				const session = new URL(request.url).searchParams.get('session') ?? '';
				const answer = sources[session];
				return answer
					? HttpResponse.json<PlaySource>(answer)
					: new HttpResponse(null, { status: 404 });
			})
		);
	}
}

const label = () => target.querySelector<HTMLElement>('[data-testid="player-source"]');
const labelText = () => label()?.textContent?.trim() ?? null;
const reloadButton = () =>
	target.querySelector<HTMLButtonElement>('.player-error button.player-error-reload');
const nextButton = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
	);
/** The label's request for `session` has answered the page or failed. */
const sourceAnswered = (session: string) =>
	[...fetches.read, ...fetches.failed].some(
		(f) => f.path === '/api/play/source' && f.query.get('session') === session
	);

/** Opens episode `episode` on `session`, its first frame playing. */
async function open(episode: number, session: string, query: Record<string, string> = {}) {
	setUrl(`/play/${KITSU_ID}`, { session, episode: String(episode), kind: 'mp4', ...query });
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	const video = playerVideo();
	video.play = (() => Promise.resolve()) as unknown as HTMLVideoElement['play'];
	// The stream the element plays, read back as it was set.
	Object.defineProperty(video, 'src', {
		configurable: true,
		get: () => video.getAttribute('src') ?? '',
		set: (src: string) => video.setAttribute('src', src)
	});
	video.dispatchEvent(new Event('playing'));
	return video;
}

const LISTED: PlaySource = {
	origin: { site: 'site-a', server: 'HD-1', host: 'host-b.example' },
	audio: 'sub'
};
const BY_NUMBER: PlaySource = { origin: { site: 'site-c' }, audio: 'sub' };

describe('play route — the source label', () => {
	it("names the site, the server row, the other site's host and the audio in the controls", async () => {
		serve({ 'session-1': LISTED });
		await open(3, 'session-1');
		await until(() => label() !== null, 'the source label');
		expect(labelText()).toBe('source: site-a HD-1 · via host-b.example · sub');
		// Part of the player's chrome, so it hides with it.
		expect(label()!.closest('.player-controls')).not.toBeNull();
	});

	it('says the episode plays subtitled for want of a dub', async () => {
		serve({ 'session-1': LISTED });
		await open(3, 'session-1', { audio: 'sub' });
		await until(() => label() !== null, 'the source label');
		expect(labelText()).toBe('source: site-a HD-1 · via host-b.example · sub (no dub)');
	});

	it('draws no label in a release, whose backend has no route for it', async () => {
		serve();
		await open(3, 'session-1');
		await until(() => sourceAnswered('session-1'), "the label's read refused");
		await fetches.settled('the page');
		expect(label()).toBeNull();
	});

	// Each way the page replaces the stream on screen: Next, auto-play at
	// the end of an episode, and Reload over a stream that failed, which
	// fetches the same episode again.
	const WAYS = [
		{ way: 'Next', to: '4' },
		{ way: 'auto-play', to: '4' },
		{ way: 'Reload', to: '3' }
	] as const;
	for (const { way, to } of WAYS) {
		it(`says nothing while ${way}'s play is on its way, then names the new session's source`, async () => {
			// The page may have warmed a stream for the next episode beside
			// the switch's own: each is landed on a session of its own, and
			// each of those answers the second source.
			serve(
				{
					'session-1': LISTED,
					'session-2': BY_NUMBER,
					'session-3': BY_NUMBER,
					'session-4': BY_NUMBER
				},
				{ autoPlayNext: way === 'auto-play' }
			);
			const video = await open(3, 'session-1');
			await until(() => labelText() !== null, 'the source label');
			if (way === 'Reload') {
				// The stream fails as Chromium reports it: the error overlay
				// takes the player's place, its controls and label with it.
				Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
				video.dispatchEvent(new Event('error'));
				await until(() => reloadButton() !== null, 'the Reload');
				expect(label()).toBeNull();
				reloadButton()!.click();
			} else {
				await until(() => nextButton()?.disabled === false, 'the next episode reachable');
				if (way === 'Next') nextButton()!.click();
				else video.dispatchEvent(new Event('ended'));
			}
			const landed = new Set<FakeEventSource>();
			const opened = () =>
				FakeEventSource.instances.filter(
					(i) => !landed.has(i) && new URL(i.url).searchParams.get('episode') === to
				);
			await until(() => opened().length > 0, `${way}'s play asked`);
			expect(label()).toBeNull();
			let sessions = 1;
			await until(() => {
				for (const stream of opened()) {
					const session = `session-${++sessions}`;
					landed.add(stream);
					stream.dispatch(
						'done',
						wire<CreateSessionResponse>(
							sessionAnswer({
								session_id: session,
								media_url: `${API_BASE}/s/${session}/video.mp4`,
								media_kind: 'mp4',
								episode: to
							})
						)
					);
				}
				const src = video.getAttribute('src') ?? '';
				return src !== '' && !src.includes('/session-1/');
			}, 'the new stream attached');
			video.dispatchEvent(new Event('playing'));
			await until(() => labelText() === 'source: site-c · sub', "the new session's source");
		});
	}
});
