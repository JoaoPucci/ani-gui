// Acceptance: what starts a play tells the player the show's audio it
// played in.
//
// The player keeps the show's Sub or Dub for the session: a show with
// no audio of its own plays in the Settings default, and a player whose
// own read of the Settings fails would otherwise take Sub under a dub
// on screen (its captions, availability, downloads, the next episode).
// So the show page's play and the player's episode switch both write
// that audio into the player's address (`show_audio=`) when they know
// it, and write nothing when they do not.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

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

import { goto } from '$app/navigation';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { rememberAudio } from '../../src/lib/play/audio-choice';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';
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

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockClear();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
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

/** Serves the show, with the Settings in `mode`, or failing for `null`. */
function useShowHandlers(mode: 'sub' | 'dub' | null) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			mode === null
				? new HttpResponse(null, { status: 500 })
				: HttpResponse.json<Config>({ ...appConfig(), mode })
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
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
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
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
}

const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;

const session = (id: string) =>
	wire<CreateSessionResponse>(
		sessionAnswer({
			session_id: id,
			media_url: `${API_BASE}/s/${id}/file.mp4`,
			media_kind: 'mp4'
		})
	);

/** The latest play stream the page opened for `episode`. */
async function streamFor(episode: string): Promise<FakeEventSource> {
	const of = () =>
		FakeEventSource.instances.filter((i) => new URL(i.url).searchParams.get('episode') === episode);
	await until(() => of().length > 0, `episode ${episode}'s stream`);
	return of().at(-1)!;
}

/** Where the page last sent the viewer. */
const lastHref = () => new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');

describe("the show page tells the player the show's audio it played in", () => {
	/** Click episode 7 on the show page and return where it went. */
	async function playSeven() {
		app = mount(DetailPage, { target });
		await until(() => tile(7) !== null, 'the tile for episode 7');
		tile(7)!.click();
		const stream = await streamFor('7');
		stream.dispatch('done', session('session-7'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		return lastHref();
	}

	it('names the Settings default for a show with no audio of its own', async () => {
		useShowHandlers('dub');
		expect((await playSeven()).searchParams.get('show_audio')).toBe('dub');
	});

	it("names the show's own audio over the Settings default", async () => {
		rememberAudio(KITSU_ID, 'sub');
		useShowHandlers('dub');
		expect((await playSeven()).searchParams.get('show_audio')).toBe('sub');
	});

	it('names none when the Settings cannot be read, the show having no audio of its own', async () => {
		useShowHandlers(null);
		expect((await playSeven()).searchParams.get('show_audio')).toBeNull();
	});
});

describe("the player's episode switch tells the next player the show's audio", () => {
	/** Open episode 1 at `query`, switch to episode 5 from the strip, and
	 *  return the stream that switch asked and where it went. */
	async function switchToFive(query: Record<string, string>) {
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4', ...query });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(() => tile(5) !== null, 'the episode strip');
		tile(5)!.click();
		const stream = await streamFor('5');
		stream.dispatch('done', session('session-5'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		return { asked: new URL(stream.url), href: lastHref() };
	}

	it('keeps the audio the session was started in when the Settings cannot be read', async () => {
		useShowHandlers(null);
		const { asked, href } = await switchToFive({ show_audio: 'dub' });
		expect(asked.searchParams.get('mode')).toBe('dub');
		expect(href.searchParams.get('show_audio')).toBe('dub');
	});

	it('names the Settings default when nothing started the session in a known audio', async () => {
		useShowHandlers('dub');
		const { asked, href } = await switchToFive({});
		expect(asked.searchParams.get('mode')).toBe('dub');
		expect(href.searchParams.get('show_audio')).toBe('dub');
	});

	it('names none when nothing knows the audio', async () => {
		useShowHandlers(null);
		const { asked, href } = await switchToFive({});
		expect(asked.searchParams.get('mode')).toBe('sub');
		expect(href.searchParams.get('show_audio')).toBeNull();
	});
});
