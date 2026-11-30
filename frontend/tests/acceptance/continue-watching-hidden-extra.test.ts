// Acceptance: a Continue card whose episode is an extra while extras
// cannot play.
//
// A recap, 12.5, left part-way: the card resumes it. An extra plays
// only through hianime, and while hianime is down (the backend says so
// at `GET /api/extras`) its play could only fail, and the card would
// fail on every click. So the card offers the regular episode after
// it, 13, and a click plays that from the start. Once hianime answers
// again the card resumes the recap. Nothing in history changes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';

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
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { readPosition, savePosition } from '../../src/lib/play/watch-position';
import { readExtrasReach } from '../../src/lib/availability/extras-reach.svelte';

import type {
	AvailabilityResponse,
	CreateSessionResponse,
	ExtrasView,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';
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
	dispatch(name: string, data: string) {
		const ev = { data, type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

const SHOW = 'Recap Show';
const ROW = 'hianime:recap-show-4';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(async () => {
	window.localStorage.clear();
	// The answer is the app's own state: each case starts from "extras
	// can play", as a launch does.
	await readExtrasReach(async () => ({ unreachable: false }));
	vi.mocked(goto).mockClear();
	__resetApiBaseForTests(API_BASE);
	// Each case's plays are its own: a play an earlier case left in
	// flight would otherwise answer this one's click.
	__resetPlayCacheForTests();
	server.use(
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
	);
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

const resumeButton = () =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ?? null;
const offers = (episode: number) =>
	resumeButton()?.textContent?.includes(m.home_resume_episode_label({ episode })) ?? false;

/** Kitsu's episode list, each titled by its number. */
const EPISODES = Array.from({ length: 24 }, (_, i) => ({
	id: `e${i + 1}`,
	canonical_title: `Title ${i + 1}`,
	season_number: 1,
	number: i + 1,
	relative_number: i + 1,
	length: 24,
	synopsis: null,
	airdate: null,
	thumbnail: null
}));

/** Home over a row whose recap 12.5 was left part-way, with extras
 *  playable or not; the answer waits for `held` when given. */
/** How many Kitsu episode reads and availability answers the page
 *  has had. */
const seen = { episodes: 0, availability: 0 };

function mountRecapRow(unreachable: boolean, held?: Promise<void>, titled = false) {
	savePosition('1', 12.5, 600, 1420);
	let asked = false;
	seen.episodes = 0;
	seen.availability = 0;
	server.use(
		...homeHandlers({ history: [{ ep_no: '12.5', id: ROW, title: SHOW }] }, [
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 24)])
			),
			http.post(`${API_BASE}/api/availability`, () => {
				seen.availability += 1;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 24 })
				);
			}),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => {
				seen.episodes += 1;
				return HttpResponse.json<KitsuEpisode[]>(titled ? EPISODES : []);
			}),
			http.get(`${API_BASE}/api/extras`, async () => {
				await held;
				asked = true;
				return HttpResponse.json<ExtrasView>({ unreachable });
			})
		])
	);
	app = mount(HomePage, { target });
	return () => asked;
}

describe('a Continue card on an extra while extras cannot play', () => {
	it('offers the regular episode after the extra, and plays it from the start', async () => {
		const asked = mountRecapRow(true);
		await until(asked, 'the extras question');
		await until(() => offers(13), 'the card to offer episode 13');
		expect(offers(12.5)).toBe(false);
		resumeButton()!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		const stream = FakeEventSource.instances[0];
		expect(new URL(stream.url).searchParams.get('episode')).toBe('13');
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({ session_id: 's-1', media_url: 'x', media_kind: 'hls', episode: '13' })
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the play page');
		const url = String(vi.mocked(goto).mock.calls.at(-1)?.[0] ?? '');
		expect(new URL(url, 'http://app.test').searchParams.get('episode')).toBe('13');
		// The recap's place is kept for when extras play again.
		expect(readPosition('1', 12.5)).toBe(600);
	});

	it('names the episode it offers once a late answer says extras cannot play', async () => {
		// The card is drawn before the answer lands: it offers the recap,
		// then the answer moves it on, still and title included.
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const asked = mountRecapRow(true, held, true);
		await until(() => offers(12.5), 'the card to offer the recap first');
		// Both of the loader's own fires have been and gone — the match's
		// and the count's — so only the answer landing can move the card.
		await until(() => seen.availability > 0, 'the count');
		const episodes = seen.episodes;
		await new Promise((r) => setTimeout(r, 200));
		expect(seen.episodes).toBe(episodes);
		release();
		await until(asked, 'the extras question');
		await until(
			() => (resumeButton()?.textContent ?? '').includes('Title 13'),
			"the card to carry episode 13's title"
		);
	});

	it('resumes the extra again once extras can play', async () => {
		await readExtrasReach(async () => ({ unreachable: true }));
		const asked = mountRecapRow(false);
		await until(asked, 'the extras question');
		await until(() => offers(12.5), 'the card to resume the recap');
		expect(offers(13)).toBe(false);
	});

	it('offers the last regular episode for one past the count while extras cannot play', async () => {
		// Episode 13 of a show Kitsu counts 12, left part-way: hianime
		// lists it past the count, so it plays only through hianime.
		savePosition('1', 13, 600, 1420);
		let asked = false;
		server.use(
			...homeHandlers({ history: [{ ep_no: '13', id: ROW, title: SHOW }] }, [
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 12)])
				),
				http.post(`${API_BASE}/api/availability`, () =>
					HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 14 })
					)
				),
				http.get(`${API_BASE}/api/extras`, () => {
					asked = true;
					return HttpResponse.json<ExtrasView>({ unreachable: true });
				})
			])
		);
		app = mount(HomePage, { target });
		await until(() => asked, 'the extras question');
		await until(() => offers(12), 'the card to offer episode 12');
		expect(offers(13)).toBe(false);
		resumeButton()!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		expect(new URL(FakeEventSource.instances[0].url).searchParams.get('episode')).toBe('12');
	});

	it('leaves a whole episode alone when Kitsu has no count', async () => {
		// Home has no airing to read: with Kitsu's count unknown, the
		// route's is too, and nothing is pulled back.
		savePosition('1', 11, 600, 1420);
		let asked = false;
		server.use(
			...homeHandlers({ history: [{ ep_no: '11', id: ROW, title: SHOW }] }, [
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([{ ...kitsuRef('1', SHOW, 12), episode_count: null }])
				),
				http.post(`${API_BASE}/api/availability`, () =>
					HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 10 })
					)
				),
				http.get(`${API_BASE}/api/extras`, () => {
					asked = true;
					return HttpResponse.json<ExtrasView>({ unreachable: true });
				})
			])
		);
		app = mount(HomePage, { target });
		await until(() => asked, 'the extras question');
		await until(() => offers(11), 'the card to resume episode 11');
		await new Promise((r) => setTimeout(r, 200));
		expect(offers(10)).toBe(false);
	});

	it("holds the recap's next episode to the provider's count when Kitsu has none", async () => {
		// A recap after the provider's last episode, 12: with Kitsu's
		// count unknown the card plays 12 again, not a 13 nobody lists.
		savePosition('1', 12.5, 600, 1420);
		let asked = false;
		server.use(
			...homeHandlers({ history: [{ ep_no: '12.5', id: ROW, title: SHOW }] }, [
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([{ ...kitsuRef('1', SHOW, 12), episode_count: null }])
				),
				http.post(`${API_BASE}/api/availability`, () =>
					HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 12 })
					)
				),
				http.get(`${API_BASE}/api/extras`, () => {
					asked = true;
					return HttpResponse.json<ExtrasView>({ unreachable: true });
				})
			])
		);
		app = mount(HomePage, { target });
		await until(() => asked, 'the extras question');
		await until(() => offers(12), 'the card to offer episode 12');
		expect(offers(13)).toBe(false);
		resumeButton()!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		expect(new URL(FakeEventSource.instances[0].url).searchParams.get('episode')).toBe('12');
	});
});
