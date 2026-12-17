// Acceptance: an entry the player treats as a single video takes no
// step to another episode.
//
// The player hides its Previous and Next buttons for a single video (a
// film, whatever its catalogue count, or a finished one-episode entry):
// its page names no episode. Their keys, `p` and `n`, and auto-play at
// the end go by the same answer the buttons are drawn from
// ($lib/play/step-enabled), so none of them steps either: not on a film
// whose catalogue lists several episodes, nor on one whose count is not
// known. Before the show's details are in, the page cannot tell, and
// nothing steps until they are. Nor does the page draw the Auto-play
// switch for a single video: it would decide nothing there. The stored
// setting is left as it is, and the next series reads it again.
//
// The stream is an mp4 session, which happy-dom can attach.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { playerVideo, playerVideoInSlot } from './player-video';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '64';
const TITLE = 'A Film In Parts';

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

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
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
	window.localStorage.clear();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const settle = () => new Promise((r) => setTimeout(r, 30));

function kitsuEpisodes(count: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Part ${i + 1}`,
		synopsis: null,
		thumbnail: null,
		length: 50,
		airdate: '2019-01-01',
		season_number: null
	}));
}

interface Entry {
	subtype: string | null;
	/** The catalogue's episode count; null when it has none. */
	count: number | null;
	/** How many episodes the source lists: the catalogue's count unless set. */
	source?: number | null;
	/** Holds the show's details until it settles. */
	detailHeld?: Promise<void>;
	autoPlay?: boolean;
}

/** How many times the availability route has answered since `serve`:
 *  the playable count, the last input the warm reads here. */
let availabilityAnswers = 0;
/** How many times the page has written the settings since `serve`. */
let settingsWrites = 0;

function serve(e: Entry) {
	availabilityAnswers = 0;
	settingsWrites = 0;
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), auto_play_next: e.autoPlay === true })
		),
		http.put(`${API_BASE}/api/settings`, () => {
			settingsWrites += 1;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, async () => {
			await e.detailHeld;
			return HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 0),
				episode_count: e.count,
				subtype: e.subtype,
				status: 'finished'
			});
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus | null>(null)
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(e.count ?? 0))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () => {
			availabilityAnswers += 1;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: e.source === undefined ? e.count : e.source,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

async function open(episode: string) {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode, kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
}

const detailIn = () => until(() => (target.textContent ?? '').includes(TITLE), 'the details');

/** A switch the page started to episode `n`: its resolve, not a warm. */
const switchesTo = (n: number) =>
	FakeEventSource.instances.filter(
		(es) => es.url.includes(`episode=${n}`) && !es.url.includes('prefetch=1')
	).length;
/** A warm the page started for episode `n`. */
const warmsOf = (n: number) =>
	FakeEventSource.instances.filter(
		(es) => es.url.includes(`episode=${n}`) && es.url.includes('prefetch=1')
	).length;
const busy = () => target.querySelector('section.player-frame.player-busy') !== null;

function press(key: string) {
	document.body.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
	);
}

const autoPlaySwitch = () =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_auto_play_aria_label()}"]`);

const stepButton = (label: string) =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

describe('play route — a single video takes no step', () => {
	for (const [what, subtype, count, source] of [
		['a film whose catalogue lists several episodes', 'movie', 3, undefined],
		['a film whose catalogue count is not known', 'movie', null, undefined],
		// A finished entry one episode long is a single video too, though
		// the source lists more.
		['a finished one-episode OVA the source lists as three', 'OVA', 1, 3]
	] as const) {
		it(`n on ${what} starts nothing`, async () => {
			serve({ subtype, count, source });
			await open('1');
			await detailIn();
			press('n');
			await settle();
			expect(switchesTo(2)).toBe(0);
			expect(busy()).toBe(false);
		});

		it(`p on ${what} starts nothing`, async () => {
			serve({ subtype, count, source });
			await open('2');
			await detailIn();
			press('p');
			await settle();
			expect(switchesTo(1)).toBe(0);
			expect(busy()).toBe(false);
		});

		it(`draws no Auto-play switch on ${what}, and leaves the setting as it is`, async () => {
			serve({ subtype, count, source, autoPlay: true });
			await open('1');
			await detailIn();
			await settle();
			expect(autoPlaySwitch()).toBeNull();
			expect(settingsWrites, 'the stored setting untouched').toBe(0);
		});

		it(`auto-play stops at the end of ${what}`, async () => {
			serve({ subtype, count, source, autoPlay: true });
			await open('1');
			await detailIn();
			// The settings are in: auto-play is on for this ending.
			await settle();
			playerVideo().dispatchEvent(new Event('ended'));
			await settle();
			expect(switchesTo(2)).toBe(0);
			expect(busy()).toBe(false);
		});
	}

	it('a film whose catalogue lists several episodes warms no episode it never steps to', async () => {
		serve({ subtype: 'movie', count: 3 });
		await open('1');
		await detailIn();
		// The availability answer is the last input the warm reads here;
		// the settle carries it to the page.
		await until(() => availabilityAnswers > 0, 'the playable count');
		await settle();
		expect(warmsOf(2)).toBe(0);
	});

	it('an entry of several episodes warms the next one, as a control', async () => {
		serve({ subtype: 'TV', count: 3 });
		await open('1');
		await detailIn();
		await until(() => warmsOf(2) > 0, 'the warm of episode 2');
	});

	it('an entry of several episodes draws its Auto-play switch, with the stored setting', async () => {
		serve({ subtype: 'TV', count: 3, autoPlay: true });
		await open('1');
		await detailIn();
		await until(() => autoPlaySwitch()?.getAttribute('aria-pressed') === 'true', 'the switch, on');
	});

	it('an entry of several episodes still steps on n, as a control', async () => {
		serve({ subtype: 'TV', count: 3 });
		await open('1');
		await detailIn();
		await until(
			() => stepButton(m.play_episode_nav_next_aria_label())?.disabled === false,
			'Next enabled'
		);
		press('n');
		await until(() => switchesTo(2) > 0, 'the switch to episode 2');
	});

	it('before the details are in, Previous and Next are held and their keys start nothing', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		serve({ subtype: 'TV', count: 3, detailHeld: held });
		try {
			await open('2');
			await settle();
			expect(stepButton(m.play_episode_nav_previous_aria_label())?.disabled).toBe(true);
			expect(stepButton(m.play_episode_nav_next_aria_label())?.disabled).toBe(true);
			press('p');
			press('n');
			await settle();
			// The buttons are the half that can fail here: a switch
			// without the details refuses by itself, so the keys starting
			// nothing only confirms they found nothing else to start. Nor
			// can a key's pick show: the episode cannot be handed to
			// another player before the details are in, and only a
			// handoff hears a pick.
			expect(switchesTo(1) + switchesTo(3)).toBe(0);
			expect(busy()).toBe(false);
		} finally {
			release();
		}
		// Once they are in, the steps open as for any episode.
		await detailIn();
		await until(
			() => stepButton(m.play_episode_nav_next_aria_label())?.disabled === false,
			'Next enabled once the details are in'
		);
	});
});
