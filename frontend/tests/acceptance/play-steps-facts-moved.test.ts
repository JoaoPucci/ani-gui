// Acceptance: the open player asks again where Next goes once a backend
// response says what the sources keep changed.
//
// Every backend response carries a count of the changes to what the
// sources keep (`x-ani-gui-facts`). With the video sources on, a count
// that moved means the player's steps answer may be out of date: a
// download may have found the next episode inside the file of the one
// playing. The player asks the same question again. Meanwhile Next goes
// on naming the episode it named, and a press on it waits for the new
// answer and goes where that answer says. With the switch off the steps
// read nothing the sources keep: nothing is asked again, and the press
// goes where Next said.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
import { afterRead, watchPageFetches } from './page-fetches';
import { m } from '../../src/lib/paraglide/messages';
import { FACTS_HEADER, factsSeen } from '../../src/lib/availability/steps-facts';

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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '83';
const TITLE = 'Moved Facts';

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

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	forgetNavigationListeners();
	fetches = watchPageFetches();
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

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean) {
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

afterEach(() => {
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

/** The count of changes the backend says, which a case moves. */
let said = 0;

/** The player's backend for a finished show of twelve. The player's own
 *  steps question, once `moved()` was called, is answered with Next on
 *  episode 7 (a download found 5 and 6 one file), and held until
 *  `release`. The settings save answers with the count `said` holds. */
function serve() {
	const state = { moved: false, playerAsks: 0 };
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			const mine = body.asks.some((ask) => ask.playing === 5);
			if (mine) state.playerAsks += 1;
			const moved = state.moved;
			if (mine && moved) await held;
			const steps = fakeSteps(body.asks).map((s, i) =>
				moved && body.asks[i].playing === 5 && s.around
					? { ...s, around: { ...s.around, next: { episode: 7, open: true } } }
					: s
			);
			return HttpResponse.json<{ steps: Steps[] }>(
				{ steps },
				{ headers: { [FACTS_HEADER]: String(said) } }
			);
		}),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.put(
			`${API_BASE}/api/settings`,
			() => new HttpResponse(null, { status: 204, headers: { [FACTS_HEADER]: String(said) } })
		),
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
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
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
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return {
		state,
		release,
		moved: () => {
			state.moved = true;
			said += 1;
		}
	};
}

const next = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === m.play_episode_nav_next_aria_label()
	) ?? null;
const names = (episode: number) =>
	next()?.querySelector('.ep-btn-label')?.textContent ===
	m.play_episode_nav_next_label({ episode: String(episode) });
const auto = () =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_auto_play_aria_label()}"]`);
/** The plays of `episode` the page asked for, warms aside. */
const playsOf = (episode: number) =>
	FakeEventSource.instances.filter((i) => {
		const q = new URL(i.url).searchParams;
		return q.get('episode') === String(episode) && q.get('prefetch') !== '1';
	});

for (const on of [false, true]) {
	describe(`the open player once a response says what the sources keep changed, with the switch ${on ? 'on' : 'off'}`, () => {
		it(
			on
				? 'asks where Next goes again, names 6 meanwhile, and a press made meanwhile plays 7'
				: 'asks nothing again, and a press plays the 6 Next names',
			async () => {
				switchState(on);
				const show = serve();
				// The count the backend says first is where the renderer starts.
				factsSeen(`moved-start-${on}`);
				said += 1;
				setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
				app = mount(PlayPage, { target });
				await until(() => names(6) && next()?.disabled === false, 'Next to name 6');
				const asked = show.state.playerAsks;

				// A response says the count moved: the settings saved for a
				// press of Auto-play carries it.
				show.moved();
				auto()!.click();
				await until(() => auto()?.getAttribute('aria-pressed') === 'true', 'Auto-play on');
				if (on) {
					await until(() => show.state.playerAsks > asked, 'the steps asked again');
					// Meanwhile Next still names 6.
					expect(names(6)).toBe(true);
					next()!.click();
					await until(() => next()?.getAttribute('aria-busy') === 'true', 'the press to wait');
					expect(playsOf(6)).toEqual([]);
					show.release();
					await until(() => playsOf(7).length > 0, 'the play of episode 7');
					expect(playsOf(6)).toEqual([]);
				} else {
					// Everything the save set off has been asked and answered.
					await fetches.settled('the page to settle');
					await afterRead();
					expect(show.state.playerAsks).toBe(asked);
					expect(names(6)).toBe(true);
					next()!.click();
					await until(() => playsOf(6).length > 0, 'the play of episode 6');
					expect(playsOf(7)).toEqual([]);
				}
			}
		);
	});
}
