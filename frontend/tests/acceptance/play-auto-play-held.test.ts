// Acceptance: auto-play, stopping before a held episode, says why.
//
// With the video sources on, an episode that exists and cannot be
// played right now is held: a plain hole the steps route closes the
// step on at (every switched-on source still notes it has nothing
// there, `next_held` in its answer), or an episode the show's check
// withholds past the count. Auto-play never steps over it. At the end
// of the episode before it, auto-play used to stop with nothing said:
// Next sat disabled, no Up next card came, and the viewer was left at
// a finished episode. Now it says the episode can't be played right
// now. With the switch off nothing is held, and the end stays as it
// was.
//
// Where nothing is held, auto-play goes on to the episode the steps
// route names, in either state of the switch: once the answer is in,
// and when the answer is still out as the episode ends, once it lands.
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
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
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

const KITSU_ID = '61';
const TITLE = 'Holey Show';
/** The episode playing; the one after it is the one held. */
const PLAYING = 6;
const HELD = PLAYING + 1;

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

/** How the case has the show: its check's answer, and whether the
 *  steps route closes the step on from the episode playing at a hole. */
interface Show {
	check: ShowOffer | AvailabilityResponse;
	hole: boolean;
	autoPlay?: boolean;
	/** Holds every steps answer until it settles. */
	stepsHeld?: Promise<void>;
	/** Whether the hole still stands when the steps are asked; the
	 *  answer is asked again `recheck_in` seconds on (60 by default). */
	holeStands?: () => boolean;
	recheckIn?: number;
}

/** The sources' offer: `count` play, and `withheld` held back. */
function offer(count: number, withheld: ShowOffer['withheld'] = []): ShowOffer {
	return {
		available: true,
		episode_count: count,
		extra_episodes: [],
		known_upto: 12,
		also_playable: [],
		withheld,
		pending: false,
		revision: `r${count}`
	};
}

function useHandlers(show: Show): { asked: () => number } {
	let asked = 0;
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			asked += 1;
			await show.stepsHeld;
			const steps = fakeSteps(body.asks).map((answer, i) => {
				const playing = body.asks[i]?.playing;
				if (!show.hole || playing !== PLAYING || !answer.around) return answer;
				if (show.holeStands && !show.holeStands()) return answer;
				// The backend's plain hole: the step on closed, held, and
				// asked again within the minute.
				return {
					...answer,
					around: { ...answer.around, next: { episode: HELD, open: false } },
					recheck_in: show.recheckIn ?? 60,
					next_held: true
				};
			});
			return HttpResponse.json<{ steps: Steps[] }>({ steps });
		}),
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), auto_play_next: show.autoPlay ?? true })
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
			HttpResponse.json<ShowOffer | AvailabilityResponse>(show.check)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { asked: () => asked };
}

async function mountPlaying() {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-six', episode: String(PLAYING), kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
}

const nextButton = () =>
	Array.from(target.querySelectorAll('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === m.play_episode_nav_next_aria_label()
	) as HTMLButtonElement | undefined;

const said = () => toastStore.items.map((t) => t.message);
const heldNotice = m.play_auto_play_held({ episode: String(HELD) });
/** Whether a step asked for the stream of `episode`, past the first
 *  `before`. */
const stepped = (before: number, episode: number) =>
	FakeEventSource.instances
		.slice(before)
		.some(
			(i) => new RegExp(`[?&]episode=${episode}(&|$)`).test(i.url) && !i.url.includes('prefetch=1')
		);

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

/** Ends the episode playing once Next stands shut before the held one,
 *  and lets the end decide. */
async function endBeforeTheHeld(seen: { asked: () => number }) {
	await until(() => seen.asked() > 0 && playerVideoInSlot(), 'the steps to be asked');
	await until(
		() =>
			nextButton()?.disabled === true && (nextButton()?.textContent ?? '').includes(String(HELD)),
		'Next to stand shut before the held episode'
	);
	const before = FakeEventSource.instances.length;
	playerVideo().dispatchEvent(new Event('ended'));
	return before;
}

describe('play route — auto-play at the end of the episode before a held one, with the switch on', () => {
	it('says the episode a plain hole holds cannot be played right now, and stays', async () => {
		switchState(true, 'hole');
		// The check knows nothing of the hole: the steps learned it since.
		const seen = useHandlers({ check: offer(12), hole: true });
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await until(() => said().includes(heldNotice), 'auto-play to say so');
		expect(stepped(before, HELD)).toBe(false);
		expect(said()).not.toContain(m.detail_ep_recheck_failed());
	});

	it('shows no Up next card at the held episode, and opens Next once the check again finds it', async () => {
		switchState(true, 'hole-opens');
		let stands = true;
		const seen = useHandlers({
			check: offer(12),
			hole: true,
			holeStands: () => stands,
			recheckIn: 1
		});
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await until(() => said().includes(heldNotice), 'auto-play to say so');
		// The held episode is no end of the show: no card offers what comes after it.
		expect(target.querySelector('.up-next')).toBeNull();
		expect(stepped(before, HELD)).toBe(false);

		// A site has the episode by the time the answer is asked again.
		const asked = seen.asked();
		stands = false;
		await until(() => seen.asked() > asked, 'the steps asked again');
		await until(
			() =>
				nextButton()?.disabled === false &&
				(nextButton()?.textContent ?? '').includes(String(HELD)),
			'Next to open on the episode'
		);
		expect(target.querySelector('.up-next')).toBeNull();
	});

	it('says the episode the check withholds past the count cannot be played right now', async () => {
		switchState(true, 'withheld');
		const seen = useHandlers({
			check: offer(PLAYING, [{ from: HELD, to: 12, reason: 'not_hosted_yet' }]),
			hole: false
		});
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await until(() => said().includes(heldNotice), 'auto-play to say so');
		expect(stepped(before, HELD)).toBe(false);
	});

	it('says nothing with auto-play off', async () => {
		switchState(true, 'off-setting');
		const seen = useHandlers({ check: offer(12), hole: true, autoPlay: false });
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await new Promise((r) => setTimeout(r, 300));
		expect(said()).toEqual([]);
		expect(stepped(before, HELD)).toBe(false);
	});

	it('says nothing at the end of the show’s last episode that plays, held back by nothing', async () => {
		switchState(true, 'last');
		// Six play and nothing is withheld: past six is no held episode.
		const seen = useHandlers({ check: offer(PLAYING), hole: false });
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await new Promise((r) => setTimeout(r, 300));
		expect(said()).toEqual([]);
		expect(stepped(before, HELD)).toBe(false);
	});
});

describe('play route — auto-play at the end of the episode before one past the count, with the switch off', () => {
	it('stays, and says nothing, as it always has', async () => {
		switchState(false, 'released');
		const seen = useHandlers({
			check: availabilityAnswer({
				available: true,
				episode_count: PLAYING,
				extra_episodes: [],
				episode_count_approximate: false
			}),
			hole: false
		});
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await new Promise((r) => setTimeout(r, 300));
		expect(said()).toEqual([]);
		expect(stepped(before, HELD)).toBe(false);
	});

	it('says nothing even where the steps answer it is handed says the next episode is held', async () => {
		switchState(false, 'handed-held');
		// A backend in this state writes no hole, and the episode is within
		// the count, so nothing refuses the step to it: the switch alone
		// keeps the end from naming it.
		const seen = useHandlers({ check: offer(12), hole: true });
		await mountPlaying();
		const before = await endBeforeTheHeld(seen);
		await new Promise((r) => setTimeout(r, 300));
		expect(said()).toEqual([]);
		expect(stepped(before, HELD)).toBe(false);
	});
});

describe('play route — auto-play at the end of an episode whose next one plays', () => {
	for (const on of [false, true]) {
		const state = on ? 'on' : 'off';
		/** The show's check as the backend answers it in each state: all
		 *  twelve play. */
		const check = () =>
			on
				? offer(12)
				: availabilityAnswer({
						available: true,
						episode_count: 12,
						extra_episodes: [],
						episode_count_approximate: false
					});

		it(`with the switch ${state}, goes on to the episode the steps name once the episode ends`, async () => {
			switchState(on, 'goes-on');
			const seen = useHandlers({ check: check(), hole: false });
			await mountPlaying();
			await until(() => seen.asked() > 0 && playerVideoInSlot(), 'the steps to be asked');
			await until(
				() =>
					nextButton()?.disabled === false &&
					(nextButton()?.textContent ?? '').includes(String(HELD)),
				'Next to name the next episode'
			);
			const before = FakeEventSource.instances.length;
			playerVideo().dispatchEvent(new Event('ended'));
			await until(() => stepped(before, HELD), 'the next episode asked for');
			expect(said()).toEqual([]);
		});

		it(`with the switch ${state}, waits at the end for a steps answer still out, and goes on once it lands`, async () => {
			switchState(on, 'answer-late');
			let release!: () => void;
			const stepsHeld = new Promise<void>((resolve) => (release = resolve));
			const seen = useHandlers({ check: check(), hole: false, stepsHeld });
			await mountPlaying();
			await until(() => seen.asked() > 0 && playerVideoInSlot(), 'the steps to be asked');
			const before = FakeEventSource.instances.length;
			playerVideo().dispatchEvent(new Event('ended'));
			// The end waits for where the episode goes: once what the end set
			// going has run, nothing is asked yet.
			await new Promise((r) => setTimeout(r, 0));
			expect(stepped(before, HELD)).toBe(false);
			release();
			await until(() => stepped(before, HELD), 'the next episode asked for');
			expect(said()).toEqual([]);
		});
	}
});
