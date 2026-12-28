// Acceptance: the player's arrows at the end of what can be played,
// in both states of the video sources' switch.
//
// The steps route answers where the arrows go from the cap the page
// hands it; the page composes that cap itself, as v0.19.0's player did:
// the source's playable count, else Kitsu's count, clamped to the
// aired count. So the backend's rules (held to v0.19.0's over a closed
// grid by tests/steps-oracle) cannot see whether the page asked with
// the right cap. These cases can: at the last episode of a finished
// show, at the last aired episode of an airing show whose source lists
// further, one before it, and at the last episode a source plays short
// of Kitsu's count, they read the cap the page asked with,
// the arrows it draws, what `n` does, and what auto-play does at the
// end, as v0.19.0 answered each.
//
// The stream is an mp4 session: an HLS one would ask hls.js for a
// MediaSource happy-dom does not have.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { playerVideo, playerVideoInSlot } from './player-video';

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
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import type { ShowOffer } from '../../src/lib/availability/offer';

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

const KITSU_ID = '62';
const TITLE = 'Ending Show';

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
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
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

/** Kitsu's rows for `count` episodes, the first `aired` dated in the
 *  past and the rest to come: the rows' own dates are a floor under the
 *  aired count. */
function kitsuEpisodes(count: number, aired: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: i < aired ? '2019-01-01' : '2099-01-01',
		season_number: null
	}));
}

/** A show as a case has it: Kitsu's count and status, what has aired,
 *  and how many episodes its source plays. */
interface Show {
	status: 'finished' | 'current';
	announced: number;
	aired: number;
	playable: number;
}

/** The check's answer in the switch's state: the released answer, or
 *  the sources' offer, with nothing held back. */
function checked(on: boolean, playable: number): ShowOffer | AvailabilityResponse {
	const released = availabilityAnswer({
		available: true,
		episode_count: playable,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return released;
	return {
		available: true,
		episode_count: playable,
		extra_episodes: [],
		known_upto: playable,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: `r${playable}`
	};
}

/** Answers the page for `show`, and keeps every ask the player sent
 *  the steps route. */
function serve(on: boolean, show: Show): { asks: StepsAsk[] } {
	const asks: StepsAsk[] = [];
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			asks.push(...body.asks);
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), auto_play_next: true })
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, show.announced),
				status: show.status
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: show.aired,
				next_episode: show.status === 'current' ? show.aired + 1 : null,
				next_airing_at: show.status === 'current' ? 4_102_444_800 : null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(show.announced, show.aired))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<ShowOffer | AvailabilityResponse>(checked(on, show.playable))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { asks };
}

async function mountPlaying(episode: number) {
	setUrl(`/play/${KITSU_ID}`, {
		session: `session-${episode}`,
		episode: String(episode),
		kind: 'mp4'
	});
	app = mount(PlayPage, { target });
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
}

const arrow = (label: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === label
	) ?? null;
const nextButton = () => arrow(m.play_episode_nav_next_aria_label());
const prevButton = () => arrow(m.play_episode_nav_previous_aria_label());
const names = (button: HTMLButtonElement | null, label: string) =>
	button?.querySelector('.ep-btn-label')?.textContent === label;
const key = (k: string) =>
	document.body.dispatchEvent(
		new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
	);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Whether a step asked for the stream of `episode`, past the first
 *  `before`. */
const stepped = (before: number, episode: number) =>
	FakeEventSource.instances
		.slice(before)
		.some(
			(i) => new RegExp(`[?&]episode=${episode}(&|$)`).test(i.url) && !i.url.includes('prefetch=1')
		);
/** The cap the player last asked the steps route with, from `episode`. */
const capAsked = (asks: StepsAsk[], episode: number) =>
	asks.filter((a) => a.playing === episode).at(-1)?.cap;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names, and a
 *  backend launched in it: no steps answer kept from another case is
 *  taken again. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

afterEach(() => {
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

/** Next stands shut on `episode`, naming the one after it: `n` starts
 *  nothing, and at the end of the episode auto-play stays, saying
 *  nothing. */
async function staysAtTheEnd(episode: number) {
	const after = String(episode + 1);
	await until(
		() =>
			names(nextButton(), m.play_episode_nav_next_label({ episode: after })) &&
			nextButton()?.disabled === true,
		`Next to stand shut before ${after}`
	);
	await until(() => playerVideoInSlot(), 'the video');
	const before = FakeEventSource.instances.length;
	key('n');
	playerVideo().dispatchEvent(new Event('ended'));
	// Past the end's wait for the settings, which are in.
	await pause(400);
	expect(stepped(before, episode + 1)).toBe(false);
	expect(toastStore.items.map((t) => t.message)).toEqual([]);
}

for (const on of [false, true]) {
	const state = on ? 'on' : 'off';
	describe(`the player's arrows at the end of what can be played, with the switch ${state}`, () => {
		it('at the last episode of a finished show, Next is shut and Previous open', async () => {
			switchState(on, 'finale');
			const seen = serve(on, { status: 'finished', announced: 12, aired: 12, playable: 12 });
			await mountPlaying(12);
			await until(() => capAsked(seen.asks, 12) === 12, 'the steps asked under the count');
			await until(
				() =>
					names(prevButton(), m.play_episode_nav_prev_label({ episode: '11' })) &&
					prevButton()?.disabled === false,
				'Previous to open onto 11'
			);
			await staysAtTheEnd(12);
		});

		it('at the last aired episode of an airing show, Next is shut though its source lists more', async () => {
			switchState(on, 'aired');
			// The source lists all twelve; six have aired.
			const seen = serve(on, { status: 'current', announced: 12, aired: 6, playable: 12 });
			await mountPlaying(6);
			// The page asks under the aired count, not the source's.
			await until(() => capAsked(seen.asks, 6) === 6, 'the steps asked under the aired count');
			await staysAtTheEnd(6);
		});

		it('one before the last aired episode, Next steps onto it', async () => {
			switchState(on, 'before-aired');
			const seen = serve(on, { status: 'current', announced: 12, aired: 6, playable: 12 });
			await mountPlaying(5);
			await until(() => capAsked(seen.asks, 5) === 6, 'the steps asked under the aired count');
			await until(
				() =>
					names(nextButton(), m.play_episode_nav_next_label({ episode: '6' })) &&
					nextButton()?.disabled === false,
				'Next to open onto 6'
			);
			await until(() => playerVideoInSlot(), 'the video');
			const before = FakeEventSource.instances.length;
			playerVideo().dispatchEvent(new Event('ended'));
			await until(() => stepped(before, 6), 'auto-play to step onto 6');
		});

		it('at the last episode its source plays, Next is shut short of Kitsu’s count', async () => {
			switchState(on, 'playable');
			const seen = serve(on, { status: 'finished', announced: 12, aired: 12, playable: 10 });
			await mountPlaying(10);
			await until(() => capAsked(seen.asks, 10) === 10, "the steps asked under the source's count");
			await staysAtTheEnd(10);
		});
	});
}
