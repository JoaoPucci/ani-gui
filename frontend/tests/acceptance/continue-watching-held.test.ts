// Acceptance: a Continue card whose episode cannot be played right now.
//
// With the video sources' switch on, a show's check says more than its
// count. Here episodes 1–4 play and 5, just aired, is held back: no
// source carries it yet. A viewer who watched 4 is led to 5, so the
// card names it, its still dimmed, and says "Can't be played right
// now" and "Check again". A click checks the show again past what is
// kept: when 5 is back the card plays it at once, else a notice says
// the show still cannot be played. A viewer who watched 6, past a gap,
// is led to 7, which plays. With the switch off the check says only
// the count: the card replays 4, as released.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse, type HttpHandler } from 'msw';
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
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AniErrorPayload,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';
import { goto } from '$app/navigation';
import { rememberAudio } from '../../src/lib/play/audio-choice';

const SHOW = 'Cowboy Bebop';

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
	/** The play opens a session, as the backend's stream says. */
	done() {
		const session = sessionAnswer({
			session_id: 'session-5',
			media_url: `${API_BASE}/s/session-5/master.m3u8`,
			media_kind: 'hls'
		});
		const ev = {
			data: wire<CreateSessionResponse>(session),
			type: 'done'
		} as unknown as MessageEvent;
		for (const h of this.listeners.done ?? []) h(ev);
	}
	/** The play fails with `payload`, as the backend's stream says. */
	fail(payload: AniErrorPayload) {
		const ev = { data: wire<AniErrorPayload>(payload), type: 'error' } as unknown as MessageEvent;
		for (const h of this.listeners.error ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	window.localStorage.clear();
	(window as unknown as FlagsBridge).aniGui = undefined;
});

function launchedWith(on: boolean) {
	(window as unknown as FlagsBridge).aniGui = { flags: { video_sources: on } };
}

/** The sources' offer: 1–4 play, 5 held back unless `back`, 6–10 play
 *  past it. */
function offer(back: boolean): ShowOffer {
	return {
		available: true,
		episode_count: back ? 10 : 4,
		extra_episodes: [],
		known_upto: 10,
		also_playable: back ? [] : [{ from: 6, to: 10 }],
		withheld: back ? [] : [{ from: 5, to: 5, reason: 'not_hosted_yet' }],
		joined: [],
		pending: false,
		revision: back ? 'r10' : 'r4'
	};
}

/** The audio each check past what is kept was asked in. */
let againIn: string[] = [];

/** Home with one row, watched to `watched`; each check answered by
 *  `answer(checkedAgain)`, a background one only once `backgroundGate`
 *  resolves when one is given; `before` answers ahead of Home's own.
 *  Returns the checks asked past what is kept. */
function mountRow(
	watched: number,
	answer: (checkedAgain: boolean) => ShowOffer | AvailabilityResponse,
	mode: 'sub' | 'dub' = 'sub',
	show: KitsuAnimeRef = kitsuRef('1', SHOW, 10),
	backgroundGate?: Promise<void>,
	before: HttpHandler[] = []
) {
	const again: boolean[] = [];
	againIn = [];
	let checked = false;
	server.use(
		...homeHandlers({ history: [{ ep_no: String(watched), id: 'row-1', title: SHOW }], mode }, [
			...before,
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([show])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as {
					bypass_cache?: boolean;
					background?: boolean;
					mode?: string;
				};
				if (body.background !== false) await backgroundGate;
				if (body.bypass_cache === true) {
					checked = true;
					again.push(true);
					againIn.push(String(body.mode));
				}
				return HttpResponse.json<ShowOffer | AvailabilityResponse>(answer(checked));
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
		])
	);
	app = mount(HomePage, { target });
	return again;
}

const card = () => target.querySelector<HTMLButtonElement>('button.resume-card');
const text = () => card()?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const held = () =>
	card()?.classList.contains('resume-card-held') === true &&
	text().includes(m.home_card_held()) &&
	text().includes(m.detail_ep_held_again());
const offers = (episode: number) => text().includes(m.home_resume_episode_label({ episode }));
const plays = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url, 'http://x').searchParams)
		.filter((p) => p.get('prefetch') === null);
const played = () => plays().map((p) => p.get('episode'));

describe('a Continue card that cannot be played right now', () => {
	it('names the episode held back, says so, and plays it at once when a check finds it back', async () => {
		launchedWith(true);
		const again = mountRow(4, (checked) => offer(checked));

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		expect(card()?.getAttribute('aria-label')).toBe(
			m.home_card_held_episode_aria({ title: SHOW, episode: '5' })
		);
		expect(played()).toEqual([]);

		card()!.click();
		await vi.waitFor(() => expect(played()).toContain('5'), { timeout: 8000 });
		expect(again).toEqual([true]);
	});

	it("checks again in the show's own audio when the settings could not be read", async () => {
		// The show plays in Dub, its own choice. With the settings unread
		// its card was checked in Dub, and its check again is asked in
		// Dub too: Sub, the fallback for a failed read, is no one's choice
		// for a show that has its own.
		launchedWith(true);
		rememberAudio('1', 'dub');
		mountRow(4, (checked) => offer(checked), 'sub', kitsuRef('1', SHOW, 10), undefined, [
			http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 }))
		]);

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(() => expect(played()).toContain('5'), { timeout: 8000 });
		expect(againIn).toEqual(['dub']);
		expect(plays()[0].get('mode')).toBe('dub');
	});

	it("says its check from a region of its own, beside the watch-later list's", async () => {
		launchedWith(true);
		mountRow(4, (checked) => offer(checked));

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		expect(target.querySelectorAll('.wl-announce')).toHaveLength(1);
	});

	it('names the show alone to assistive tech for a film, whose card shows no episode', async () => {
		launchedWith(true);
		mountRow(
			0,
			() => ({
				available: true,
				episode_count: 0,
				extra_episodes: [],
				known_upto: 1,
				also_playable: [],
				withheld: [{ from: 1, to: 1, reason: 'not_hosted_yet' }],
				joined: [],
				pending: false,
				revision: 'r0'
			}),
			'sub',
			{ ...kitsuRef('1', SHOW, 1), subtype: 'movie' }
		);

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		expect(card()?.getAttribute('aria-label')).toBe(m.home_card_held_aria({ title: SHOW }));
	});

	it('says the show still cannot be played when the check finds it still held', async () => {
		launchedWith(true);
		const again = mountRow(4, () => offer(false));

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.home_card_held_still({ title: SHOW })
				),
			{ timeout: 8000 }
		);
		expect(again).toEqual([true]);
		expect(played()).toEqual([]);
		expect(held()).toBe(true);
	});

	it('keeps the card held, and says it could not be checked, when a check settles nothing', async () => {
		launchedWith(true);
		// Checked again, nobody answers: what is kept still stands.
		const again = mountRow(4, (checked) =>
			checked ? { ...offer(true), unsettled: 'unanswered' } : offer(false)
		);

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(
			() => expect(toastStore.items.map((t) => t.message)).toContain(m.detail_ep_recheck_failed()),
			{ timeout: 8000 }
		);
		expect(again).toEqual([true]);
		expect(played()).toEqual([]);
		expect(held()).toBe(true);
	});

	it('says it could not be checked when only a source that did not answer holds the episode', async () => {
		launchedWith(true);
		// Checked again, the show is settled, but episode 5 is held only
		// because the source that has it did not answer.
		const again = mountRow(4, (checked) =>
			checked
				? {
						...offer(false),
						withheld: [{ from: 5, to: 5, reason: 'source_unreachable' as const }]
					}
				: offer(false)
		);

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(
			() => expect(toastStore.items.map((t) => t.message)).toContain(m.detail_ep_recheck_failed()),
			{ timeout: 8000 }
		);
		expect(toastStore.items.map((t) => t.message)).not.toContain(
			m.home_card_held_still({ title: SHOW })
		);
		expect(again).toEqual([true]);
		expect(played()).toEqual([]);
		expect(held()).toBe(true);
	});

	it('leads a viewer past the gap on to the next episode, which plays', async () => {
		launchedWith(true);
		mountRow(6, () => offer(false));

		await vi.waitFor(() => expect(offers(7)).toBe(true), { timeout: 8000 });
		expect(held()).toBe(false);
		card()!.click();
		await vi.waitFor(() => expect(played()).toContain('7'), { timeout: 8000 });
	});

	it('leads past the gap from a click made before the background check answers', async () => {
		launchedWith(true);
		// The background check never answers: the click asks its own.
		mountRow(6, () => offer(false), 'sub', kitsuRef('1', SHOW, 10), new Promise<void>(() => {}));

		await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(() => expect(played().length).toBeGreaterThan(0), { timeout: 8000 });
		expect(played()).toEqual(['7']);
	});

	it("shows the episode past the gap it leads to, with that episode's title", async () => {
		launchedWith(true);
		// Home's own handlers answer no episodes; these, put in after
		// them, answer ten.
		mountRow(6, () => offer(false));
		server.use(
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(
					Array.from({ length: 10 }, (_, i) => ({
						id: `ep-${i + 1}`,
						number: i + 1,
						canonical_title: `The Title of ${i + 1}`,
						thumbnail: null,
						synopsis: null,
						season_number: null,
						relative_number: i + 1,
						length: 24,
						airdate: null
					}))
				)
			)
		);

		await vi.waitFor(() => expect(text()).toContain('The Title of 7'), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(() => expect(played()).toContain('7'), { timeout: 8000 });
	});

	it('replays the last episode with the switch off, as released', async () => {
		launchedWith(false);
		mountRow(4, () => availabilityAnswer({ available: true, episode_count: 4 }));

		await vi.waitFor(() => expect(offers(4)).toBe(true), { timeout: 8000 });
		expect(held()).toBe(false);
		expect(card()?.hasAttribute('aria-label')).toBe(false);
	});
});

describe('a Continue card onto an episode with no dub', () => {
	const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');

	it('is told so with the sources on, and plays the card with subtitles in one click', async () => {
		launchedWith(true);
		mountRow(4, () => offer(true), 'dub');

		await vi.waitFor(() => expect(offers(5)).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(() => expect(plays().length).toBe(1), { timeout: 8000 });
		expect(plays()[0].get('mode')).toBe('dub');
		FakeEventSource.instances[0].fail({
			kind: 'no_dub',
			key: 'error.play.no_dub',
			sub_served: true
		});
		await vi.waitFor(() => expect(dialog()?.textContent).toContain(m.play_dub_none_headline()), {
			timeout: 8000
		});
		Array.from(dialog()!.querySelectorAll('button'))
			.find((b) => b.textContent?.trim() === m.play_dub_none_watch_subbed())!
			.click();
		await vi.waitFor(() => expect(plays().map((p) => p.get('mode'))).toEqual(['dub', 'sub']), {
			timeout: 8000
		});
		expect(plays()[1].get('episode')).toBe('5');
		// The player is told the episode plays with subtitles in place of
		// the dub, so it asks for them again on a reload.
		FakeEventSource.instances[1].done();
		await vi.waitFor(() =>
			expect(vi.mocked(goto).mock.calls.some(([to]) => String(to).includes('audio=sub'))).toBe(true)
		);
	});

	it('is the failure it was with the sources off', async () => {
		launchedWith(false);
		mountRow(4, () => availabilityAnswer({ available: true, episode_count: 10 }), 'dub');

		await vi.waitFor(() => expect(offers(5)).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(() => expect(plays().length).toBe(1), { timeout: 8000 });
		FakeEventSource.instances[0].fail({
			kind: 'no_dub',
			key: 'error.play.no_dub',
			sub_served: true
		});
		await vi.waitFor(() => expect(dialog()).not.toBeNull(), { timeout: 8000 });
		// The released failure: no offer to watch with subtitles.
		expect(dialog()?.textContent).not.toContain(m.play_dub_none_watch_subbed());
		expect(plays().map((p) => p.get('mode'))).toEqual(['dub']);
	});
});
