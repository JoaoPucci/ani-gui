// Acceptance: a show's episode tiles say what the video sources found.
//
// With the switch on, the answer is the sources' offer. Here one to
// four play, five is a hole nobody has, six to ten play past it,
// eleven and twelve are held by a source that did not answer, and the
// file at one holds episodes one and two. The grid draws:
//
// - one tile "1–2" for the file, with its real length, and no tile 2;
// - five, eleven and twelve as tiles that cannot be played right now,
//   with "Check again" written on them;
// - six to ten as tiles that play.
//
// A click on a held tile checks again, and plays the episode at once
// when it is back. With the switch off the page reads the released
// answer and draws "Not listed yet", as it always has.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { watchPageFetches, type PageFetch } from './page-fetches';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { availabilityAnswer, errorAnswer, sessionAnswer } from '../answers';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';
import { rememberChoice } from '../../src/lib/versions/version-choice';
import { pickAudio } from '../../src/lib/play/audio-choice';
import { fakeSteps } from '../../src/test/steps-fake';
import { animationsInFlight } from './stubs/element-animate';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const KITSU_ID = '42';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The window launched with the video sources on. */
function launchWithSources(): void {
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	localStorage.clear();
	setParams({ id: KITSU_ID });
	vi.mocked(goto).mockClear();
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	localStorage.clear();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge;
	bridge = null;
	restoreScroll?.();
	restoreScroll = null;
	vi.mocked(goto).mockImplementation(async () => {});
	delete (globalThis as { EventSource?: unknown }).EventSource;
	// A case whose navigations land leaves no page behind it.
	setUrl(page.url.pathname);
});

/** Every episode plays, twelve and thirteen from one file, across the
 *  grid's pages of twelve. */
function joinedAt12(count: number): ShowOffer {
	return {
		available: true,
		episode_count: count,
		extra_episodes: [],
		known_upto: count,
		also_playable: [],
		withheld: [],
		joined: [{ first: 12, last: 13, secs: 2866 }],
		pending: false,
		revision: `r${count}`
	};
}

/** The catalogue counts `count` episodes, so the jump takes any. */
function catalogueCounts(count: number) {
	server.use(
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'A Holed Show', count),
				status: 'finished'
			})
		)
	);
}

/** The page's navigations land, as in the app. */
function landNavigations() {
	vi.mocked(goto).mockImplementation(async (to) => {
		const url = new URL(String(to), 'http://127.0.0.1');
		setUrl(url.pathname, Object.fromEntries(url.searchParams));
	});
}

/** Submits the grid's jump form for `n`. */
function jumpOn(n: number) {
	const jump = target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.detail_episodes_jump_placeholder()}"]`
	)!;
	jump.value = String(n);
	jump.dispatchEvent(new Event('input', { bubbles: true }));
	jump.form!.requestSubmit();
}

/** The episodes whose tile a spotlight scrolled to. */
function watchScrolls(): string[] {
	const scrolled: string[] = [];
	const proto = Element.prototype as { scrollIntoView?: (o?: unknown) => void };
	const before = proto.scrollIntoView;
	proto.scrollIntoView = function (this: Element) {
		const n = this.getAttribute('data-ep-num');
		if (n !== null) scrolled.push(n);
	};
	restoreScroll = () => {
		proto.scrollIntoView = before;
	};
	return scrolled;
}
let restoreScroll: (() => void) | null = null;

/** The sources' offer: as above, or with five back once checked. */
function offer(fiveBack: boolean): ShowOffer {
	return {
		available: true,
		episode_count: fiveBack ? 10 : 4,
		extra_episodes: [],
		known_upto: 12,
		also_playable: fiveBack ? [] : [{ from: 6, to: 10 }],
		withheld: [
			...(fiveBack ? [] : [{ from: 5, to: 5, reason: 'not_hosted_yet' as const }]),
			{ from: 11, to: 12, reason: 'source_unreachable' as const }
		],
		joined: [{ first: 1, last: 2, secs: 2866 }],
		pending: false,
		revision: fiveBack ? 'r10' : 'r4'
	};
}

/** The catalogue's episodes, to `upto`. */
function episodes(upto = 12): KitsuEpisode[] {
	return Array.from({ length: upto }, (_, i) => i + 1).map((n) => ({
		id: `ep-${n}`,
		number: n,
		relative_number: n,
		canonical_title: `Episode ${n}`,
		season_number: 1,
		length: 24,
		synopsis: null,
		airdate: '2019-01-01',
		thumbnail: null
	}));
}

/** A backend answering every check with `answer(checked)`, where
 *  `checked` says whether a check again has been asked. */
function useBackend(
	answer: (checked: boolean) => ShowOffer | AvailabilityResponse,
	opts: {
		dubWithout?: number[];
		kitsuUpto?: number;
		watched?: number;
		/** The show's check answers once this resolves. */
		answerGate?: Promise<void>;
	} = {}
) {
	let checked = false;
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>(appConfig(opts.dubWithout ? 'dub' : 'sub'))
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'A Holed Show', 12),
				status: 'finished'
			})
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { bypass_cache?: boolean };
			await opts.answerGate;
			if (body.bypass_cache === true) checked = true;
			return HttpResponse.json<ShowOffer | AvailabilityResponse>(answer(checked));
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: null,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const p = new URL(request.url).searchParams.get('page') ?? '1';
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes(opts.kitsuUpto) : []);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(
				opts.watched === undefined
					? null
					: {
							id: 'row-1',
							ep_no: String(opts.watched),
							title: 'A Holed Show',
							kitsu_id: KITSU_ID
						}
			)
		),
		// The watched row read again before Play acts, as it was.
		http.get(`${API_BASE}/api/history/:id/number`, () =>
			HttpResponse.json<HistoryNumber | null>(
				opts.watched === undefined ? null : { ep_no: String(opts.watched) }
			)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () =>
			HttpResponse.json<string | null>('/tmp')
		),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode: string; mode: string };
			if (body.mode === 'dub' && opts.dubWithout?.includes(Number(body.episode)))
				return errorAnswer(404, { kind: 'no_dub', key: 'error.play.no_dub', sub_served: true });
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-1',
					media_url: `${API_BASE}/s/session-1/master.m3u8`,
					media_kind: 'hls'
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
	);
}

const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
const text = (n: number) => tile(n)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
/** Whether tile `n` says it cannot be played right now, and how to
 *  check again. */
const held = (n: number) =>
	text(n).includes(m.detail_ep_held()) && text(n).includes(m.detail_ep_held_again());
/** A play of episode `n` the viewer asked for. */
/** Until no transition is running: a tile an outro holds has left. */
const motionOver = () => vi.waitFor(() => expect(animationsInFlight()).toBe(0), { timeout: 5000 });
const asksToPlay = (n: number) => (r: PageFetch) =>
	r.path === '/api/play' && r.body.episode === String(n) && !r.body.prefetch;

describe('a show page with the video sources on', () => {
	it('draws the joined file once, holes and held episodes as held, and past a gap as playable', async () => {
		launchWithSources();
		useBackend(() => offer(false));
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(held(12)).toBe(true), { timeout: 5000 });
		// The tile drawn for 2 before the answer landed leaves.
		await vi.waitFor(() => expect(tile(2)).toBeNull(), { timeout: 5000 });
		// One tile for the file at one, numbered 1–2, timed as the file.
		expect(tile(1)?.getAttribute('data-joined')).toBe('1–2');
		expect(text(1)).toContain('1–2');
		expect(text(1)).toContain(m.detail_episode_length_suffix({ minutes: '48' }));
		expect(tile(1)?.getAttribute('title')).toBe(m.detail_ep_joined_tooltip({ range: '1–2' }));
		// The hole and the held tail say so, both lines always written.
		for (const n of [5, 11, 12]) {
			expect(held(n), `episode ${n}`).toBe(true);
			expect(tile(n)?.getAttribute('title')).toBe(m.detail_ep_held_tooltip());
			expect(text(n)).not.toContain(m.detail_ep_not_listed());
		}
		// Past the gap, the episodes play.
		for (const n of [3, 4, 6, 10]) expect(held(n), `episode ${n}`).toBe(false);
		expect(text(7)).toContain(m.detail_episode_length_suffix({ minutes: '24' }));
	});

	it('draws the run past a gap where the catalogue lists no record of it', async () => {
		launchWithSources();
		// Nothing is held past the run, so only the run itself reaches past
		// the count.
		useBackend(
			() => ({ ...offer(false), withheld: [{ from: 5, to: 5, reason: 'not_hosted_yet' }] }),
			{ kitsuUpto: 4 }
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(held(5)).toBe(true), { timeout: 5000 });
		await vi.waitFor(() => expect(tile(10)).not.toBeNull(), { timeout: 5000 });
		for (const n of [6, 7, 10]) expect(held(n), `episode ${n}`).toBe(false);
		// The strip drawn to the catalogue's count before the answer
		// landed may still be leaving: its tiles are gone once their
		// motion is over.
		await motionOver();
		expect(tile(11)).toBeNull();
	});

	it('sends Play on past a gap, to the next episode that plays', async () => {
		launchWithSources();
		useBackend(() => offer(false), { watched: 7 });
		app = mount(DetailPage, { target });

		const resume = m.detail_play_button_resume({ episode: '8' });
		await vi.waitFor(
			() =>
				expect(
					Array.from(target.querySelectorAll('button')).some((b) => b.textContent?.includes(resume))
				).toBe(true),
			{ timeout: 5000 }
		);
	});

	it('checks a hole again when Play names it, as its tile does', async () => {
		launchWithSources();
		useBackend(() => offer(false), { watched: 4 });
		app = mount(DetailPage, { target });

		const resume = m.detail_play_button_resume({ episode: '5' });
		const play = () =>
			Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(resume));
		await vi.waitFor(() => expect(play()).toBeDefined(), { timeout: 5000 });
		play()!.click();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.detail_ep_held_still({ episode: '5' })
				),
			{ timeout: 5000 }
		);
		expect(fetches.sent.some((r) => r.path === '/api/availability' && r.body.bypass_cache)).toBe(
			true
		);
		expect(fetches.sent.some(asksToPlay(5))).toBe(false);
	});

	/** Ten plays; eleven and twelve are not hosted yet. */
	const elevenHeld = (): ShowOffer => ({
		...offer(false),
		withheld: [
			{ from: 5, to: 5, reason: 'not_hosted_yet' },
			{ from: 11, to: 12, reason: 'not_hosted_yet' }
		]
	});

	it('names the held episode the history leads to on Play, as Continue does, and marks it', async () => {
		launchWithSources();
		useBackend(() => elevenHeld(), { watched: 10 });
		app = mount(DetailPage, { target });

		// Ten is the last that plays; eleven cannot be played right now.
		const resume = m.detail_play_button_resume({ episode: '11' });
		const play = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				b.textContent?.includes(resume)
			);
		await vi.waitFor(() => expect(play()).toBeDefined(), { timeout: 5000 });
		expect(play()!.textContent).toContain(m.detail_ep_held());
		expect(play()!.textContent).toContain(m.detail_ep_held_again());

		play()!.click();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.detail_ep_held_still({ episode: '11' })
				),
			{ timeout: 5000 }
		);
		expect(fetches.sent.some((r) => r.path === '/api/availability' && r.body.bypass_cache)).toBe(
			true
		);
		expect(fetches.sent.some(asksToPlay(11))).toBe(false);
	});

	it('plays the held episode Play names at once when the check finds it back', async () => {
		launchWithSources();
		useBackend(
			(checked) =>
				checked
					? {
							...offer(false),
							also_playable: [{ from: 6, to: 11 }],
							withheld: [
								{ from: 5, to: 5, reason: 'not_hosted_yet' as const },
								{ from: 12, to: 12, reason: 'not_hosted_yet' as const }
							],
							revision: 'r11'
						}
					: elevenHeld(),
			{ watched: 10 }
		);
		app = mount(DetailPage, { target });

		const resume = m.detail_play_button_resume({ episode: '11' });
		const play = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				b.textContent?.includes(resume)
			);
		await vi.waitFor(() => expect(play()?.textContent).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		play()!.click();
		await vi.waitFor(() => expect(fetches.sent.some(asksToPlay(11))).toBe(true), {
			timeout: 5000
		});
	});

	it("names no episode in Download's Range while Play names a held one", async () => {
		launchWithSources();
		useBackend(() => elevenHeld(), { watched: 10 });
		app = mount(DetailPage, { target });

		const resume = m.detail_play_button_resume({ episode: '11' });
		await vi.waitFor(
			() =>
				expect(
					Array.from(target.querySelectorAll('button')).some((b) => b.textContent?.includes(resume))
				).toBe(true),
			{ timeout: 5000 }
		);
		const button = (label: string) =>
			Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				b.textContent?.includes(label)
			);
		button(m.detail_download_button())!.click();
		await vi.waitFor(() => expect(button(m.download_mode_range())).toBeDefined(), {
			timeout: 5000
		});
		// Range names no episode until the season's range lands, so never
		// the held one Play names.
		button(m.download_mode_range())!.click();
		await tick();
		expect(document.querySelector<HTMLInputElement>('#dl-start-ep')?.value).toBe('');
	});

	it('names nothing, and marks nothing held, while where Play goes is asked in the other audio', async () => {
		launchWithSources();
		useBackend(() => elevenHeld(), { watched: 10 });
		app = mount(DetailPage, { target });

		const resume = m.detail_play_button_resume({ episode: '11' });
		const play = () => target.querySelector<HTMLButtonElement>('button.btn-glass');
		await vi.waitFor(() => expect(play()?.textContent).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		expect(play()?.textContent).toContain(resume);
		// The steps for the other audio do not answer yet.
		let answerSteps = () => {};
		const stepsGate = new Promise<void>((r) => (answerSteps = r));
		let stepsOut = 0;
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				stepsOut += 1;
				await stepsGate;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		);
		const other = Array.from(
			target.querySelectorAll<HTMLButtonElement>(
				`[aria-label="${m.detail_audio_group_aria_label()}"] button[aria-pressed="false"]`
			)
		)[0];
		other.click();
		await vi.waitFor(() => expect(stepsOut).toBeGreaterThan(0), { timeout: 5000 });
		// The answer Play had is the other audio's: while this audio's is
		// out, Play reads a plain "Play", busy, naming no episode, and says
		// nothing is held.
		const words = () => play()?.textContent?.replace('▸', '').trim();
		await vi.waitFor(() => expect(words()).toBe(m.detail_play_button_play()), {
			timeout: 5000
		});
		expect(play()?.textContent).not.toContain(m.detail_ep_held());
		expect(play()?.getAttribute('aria-busy')).toBe('true');
		answerSteps();
		// This audio's answer names 11 again, held back here too.
		await vi.waitFor(() => expect(play()?.textContent).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		expect(play()?.textContent).toContain(resume);
	});

	it("marks a film's Watch when the film cannot be played right now", async () => {
		launchWithSources();
		useBackend(() => ({
			...offer(false),
			episode_count: 0,
			known_upto: 1,
			also_playable: [],
			withheld: [{ from: 1, to: 1, reason: 'not_hosted_yet' }],
			joined: []
		}));
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 1),
					subtype: 'movie',
					status: 'finished'
				})
			)
		);
		app = mount(DetailPage, { target });

		const watch = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				b.textContent?.includes(m.detail_play_button_watch())
			);
		await vi.waitFor(() => expect(watch()).toBeDefined(), { timeout: 5000 });
		await vi.waitFor(() => expect(watch()?.textContent).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		expect(watch()?.textContent).toContain(m.detail_ep_held_again());
	});

	it('times a joined file on the numbered grid as on any other', async () => {
		launchWithSources();
		useBackend(
			() => ({
				...joinedAt12(14),
				episode_count: null,
				known_upto: null,
				joined: [{ first: 2, last: 3, secs: 2866 }]
			}),
			{ kitsuUpto: 0 }
		);
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 14),
					episode_count: null,
					status: 'current'
				})
			)
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(2)?.getAttribute('data-joined')).toBe('2–3'), {
			timeout: 5000
		});
		expect(text(2)).toContain(m.detail_episode_length_suffix({ minutes: '48' }));
		// A tile no file joins keeps the grid's own placeholder.
		expect(text(4)).toContain(m.detail_episode_placeholder_meta());
	});

	/** The airing route answering that `aired` episodes have aired. */
	const airedSoFar = (aired: number | null) =>
		server.use(
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			)
		);
	/** The words the button row shows: the placeholder's (laid out,
	 *  never drawn, hidden from assistive technology) are not read. */
	const actionsText = () => {
		const row = target.querySelector('.actions');
		if (!row) return '';
		const shown = row.cloneNode(true) as Element;
		for (const hidden of shown.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
		return shown.textContent ?? '';
	};
	const actionButton = (label: string) =>
		Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
			b.textContent?.includes(label)
		);

	it("names no episode in Download's Range while Play names one in a hole", async () => {
		launchWithSources();
		useBackend(() => offer(false), { watched: 4 });
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		actionButton(m.detail_download_button())!.click();
		await vi.waitFor(() => expect(actionButton(m.download_mode_range())).toBeDefined(), {
			timeout: 5000
		});
		// Range names no episode until the season's range lands, so never
		// the one in the hole Play names.
		actionButton(m.download_mode_range())!.click();
		await tick();
		expect(document.querySelector<HTMLInputElement>('#dl-start-ep')?.value).toBe('');
	});

	it('draws an unaired film as unaired alone, with no held lines', async () => {
		launchWithSources();
		useBackend(() => ({
			...offer(false),
			episode_count: 0,
			known_upto: 0,
			also_playable: [],
			withheld: [],
			joined: []
		}));
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 1),
					subtype: 'movie',
					status: 'upcoming'
				})
			)
		);
		airedSoFar(0);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_unaired()), {
			timeout: 5000
		});
		await new Promise((r) => setTimeout(r, 200));
		expect(actionsText()).not.toContain(m.detail_ep_held());
	});

	it('offers Download when the first episode is held, its Range naming none yet', async () => {
		launchWithSources();
		useBackend(() => ({
			...offer(false),
			episode_count: 0,
			known_upto: 10,
			also_playable: [{ from: 2, to: 10 }],
			withheld: [{ from: 1, to: 1, reason: 'not_hosted_yet' }],
			joined: []
		}));
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		// The download window reaches the run past the gap: a range across
		// the held first episode skips it and goes on.
		const download = actionButton(m.detail_download_button())!;
		expect(download.disabled).toBe(false);
		expect(download.getAttribute('title')).toBeNull();
		download.click();
		await vi.waitFor(() => expect(actionButton(m.download_mode_range())).toBeDefined(), {
			timeout: 5000
		});
		actionButton(m.download_mode_range())!.click();
		await tick();
		expect(document.querySelector<HTMLInputElement>('#dl-start-ep')?.value).toBe('');
	});

	it('opens Download within its window when the run past a gap lies beyond it, its Range naming none yet', async () => {
		launchWithSources();
		// Nothing plays up to the count, a run plays from 6, and only 4
		// episodes of the airing show have aired, which ends the window
		// there.
		useBackend(
			() => ({
				...offer(false),
				episode_count: 0,
				known_upto: 10,
				also_playable: [{ from: 6, to: 10 }],
				withheld: [{ from: 1, to: 5, reason: 'not_hosted_yet' }],
				joined: []
			}),
			{ kitsuUpto: 4 }
		);
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 12),
					status: 'current'
				})
			)
		);
		airedSoFar(4);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		actionButton(m.detail_download_button())!.click();
		await vi.waitFor(() => expect(actionButton(m.download_mode_range())).toBeDefined(), {
			timeout: 5000
		});
		const all = actionButton(m.download_mode_all());
		expect(all?.querySelector('.dl-mode-num')?.textContent).toBe('4');
		actionButton(m.download_mode_range())!.click();
		await tick();
		expect(document.querySelector<HTMLInputElement>('#dl-start-ep')?.value).toBe('');
	});

	it('lets the download window reach the runs that play past a gap', async () => {
		launchWithSources();
		useBackend(() => offer(false), { watched: 4 });
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		actionButton(m.detail_download_button())!.click();
		await vi.waitFor(
			() =>
				expect(document.body.textContent).toContain(m.download_eyebrow_value_all({ count: 10 })),
			{ timeout: 5000 }
		);
	});

	it("carries no held mark from the show before onto the next show's Play", async () => {
		launchWithSources();
		useBackend(() => elevenHeld(), { watched: 10 });
		const OTHER = '43';
		let answerOther = () => {};
		const otherGate = new Promise<void>((r) => (answerOther = r));
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER, 'Other Show', 12),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${OTHER}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>(null)
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: null,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.clone().json()) as { title?: string };
				if (body.title === 'Other Show') await otherGate;
			})
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		setParams({ id: OTHER });
		setUrl(`/anime/${OTHER}`);
		await vi.waitFor(() => expect(target.textContent).toContain('Other Show'), { timeout: 5000 });
		for (const wait of [20, 100, 300]) {
			await new Promise((r) => setTimeout(r, wait));
			expect(actionsText(), `after ${wait} ms`).not.toContain(m.detail_ep_held());
		}
		answerOther();
	});

	it('says a held episode on the numbered grid a count of none falls back to', async () => {
		launchWithSources();
		useBackend(
			() => ({
				...offer(false),
				episode_count: 0,
				known_upto: 0,
				also_playable: [],
				withheld: [],
				joined: []
			}),
			{ kitsuUpto: 0 }
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(held(3)).toBe(true), { timeout: 5000 });
	});

	it('marks nothing held while the other audio is answered', async () => {
		launchWithSources();
		let answerDub = () => {};
		const dubGate = new Promise<void>((r) => (answerDub = r));
		useBackend(() => elevenHeld(), { watched: 10 });
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.clone().json()) as { mode?: string };
				if (body.mode === 'dub') await dubGate;
			})
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
		Array.from(
			target.querySelectorAll<HTMLButtonElement>(
				`[aria-label="${m.detail_audio_group_aria_label()}"] button[aria-pressed="false"]`
			)
		)[0].click();
		await vi.waitFor(
			() =>
				expect(
					fetches.sent.some((r) => r.path === '/api/availability' && r.body.mode === 'dub')
				).toBe(true),
			{ timeout: 5000 }
		);
		// The mark was worked out from the other audio's row and answer:
		// while this audio's are out, Play names nothing and marks
		// nothing held.
		for (const wait of [20, 100, 300]) {
			await new Promise((r) => setTimeout(r, wait));
			expect(actionsText(), `after ${wait} ms`).not.toContain(m.detail_ep_held());
			expect(actionsText(), `after ${wait} ms`).not.toContain(
				m.detail_play_button_resume({ episode: '11' })
			);
		}
		answerDub();
		await vi.waitFor(() => expect(actionsText()).toContain(m.detail_ep_held()), {
			timeout: 5000
		});
	});

	it("spotlights the joined file's tile for an episode the file holds", async () => {
		launchWithSources();
		useBackend(() => offer(false));
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(1)?.getAttribute('data-joined')).toBe('1–2'), {
			timeout: 5000
		});
		const jump = target.querySelector<HTMLInputElement>(
			`input[aria-label="${m.detail_episodes_jump_placeholder()}"]`
		)!;
		jump.value = '2';
		jump.dispatchEvent(new Event('input', { bubbles: true }));
		jump.form!.requestSubmit();
		await vi.waitFor(
			() => expect(tile(1)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
	});

	it("turns to the joined file's page for a jump to its later episode across a page", async () => {
		launchWithSources();
		const scrolled = watchScrolls();
		useBackend(
			() => ({
				available: true,
				episode_count: 14,
				extra_episodes: [],
				known_upto: 14,
				also_playable: [],
				withheld: [],
				joined: [{ first: 12, last: 13, secs: 2866 }],
				pending: false,
				revision: 'r14'
			}),
			{ kitsuUpto: 14 }
		);
		// The catalogue counts fourteen, so the jump takes 13.
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 14),
					status: 'finished'
				})
			)
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		const jump = target.querySelector<HTMLInputElement>(
			`input[aria-label="${m.detail_episodes_jump_placeholder()}"]`
		)!;
		jump.value = '13';
		jump.dispatchEvent(new Event('input', { bubbles: true }));
		jump.form!.requestSubmit();
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		await vi.waitFor(() => expect(scrolled).toContain('12'), { timeout: 5000 });
		// The file's page, not the one 13 alone would be on.
		expect(goto).not.toHaveBeenCalledWith(expect.stringContaining('page=2'), expect.anything());
	});

	it("re-aims a jump made before the show's answer at the joined file's tile once it lands", async () => {
		launchWithSources();
		const scrolled = watchScrolls();
		let answer = () => {};
		useBackend(
			() => ({
				available: true,
				episode_count: 14,
				extra_episodes: [],
				known_upto: 14,
				also_playable: [],
				withheld: [],
				joined: [{ first: 12, last: 13, secs: 2866 }],
				pending: false,
				revision: 'r14'
			}),
			{ kitsuUpto: 14, answerGate: new Promise<void>((r) => (answer = r)) }
		);
		// The catalogue counts fourteen, so the jump takes 13.
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 14),
					status: 'finished'
				})
			)
		);
		app = mount(DetailPage, { target });

		// The grid is in, the show's answer not yet.
		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		// The jump's turn of the page lands, as in the app.
		vi.mocked(goto).mockImplementation(async (to) => {
			const url = new URL(String(to), 'http://127.0.0.1');
			setUrl(url.pathname, Object.fromEntries(url.searchParams));
		});
		const jump = target.querySelector<HTMLInputElement>(
			`input[aria-label="${m.detail_episodes_jump_placeholder()}"]`
		)!;
		jump.value = '13';
		jump.dispatchEvent(new Event('input', { bubbles: true }));
		jump.form!.requestSubmit();
		// Thirteen alone is on page two, where the jump turned.
		await vi.waitFor(() => expect(tile(13)).not.toBeNull(), { timeout: 5000 });
		answer();
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		await vi.waitFor(() => expect(scrolled).toContain('12'), { timeout: 5000 });
	});

	it("re-aims a jump whose spotlight ended before the show's answer landed", async () => {
		launchWithSources();
		let answer = () => {};
		useBackend(() => joinedAt12(14), {
			kitsuUpto: 14,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		catalogueCounts(14);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(13)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{
				timeout: 5000
			}
		);
		await vi.waitFor(() => expect(target.querySelector('li.ep-highlight')).toBeNull(), {
			timeout: 6000
		});
		answer();
		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
	});

	it("leaves a viewer who paged on after a jump on their page when the show's answer lands", async () => {
		launchWithSources();
		let answer = () => {};
		useBackend(() => joinedAt12(26), {
			kitsuUpto: 26,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		catalogueCounts(26);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(() => expect(tile(13)).not.toBeNull(), { timeout: 5000 });
		target
			.querySelector<HTMLButtonElement>(
				`button[aria-label="${m.detail_episodes_pager_next_aria_label()}"]`
			)!
			.click();
		await vi.waitFor(() => expect(tile(25)).not.toBeNull(), { timeout: 5000 });
		answer();
		await new Promise((r) => setTimeout(r, 500));
		expect(tile(25)).not.toBeNull();
		expect(tile(12)).toBeNull();
		expect(target.querySelector('li.ep-highlight')).toBeNull();
	});

	it("re-aims a jump whose page is still loading when the show's answer lands", async () => {
		launchWithSources();
		let answer = () => {};
		useBackend(() => joinedAt12(14), {
			kitsuUpto: 14,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		catalogueCounts(14);
		// The catalogue's second page waits.
		let releasePage = () => {};
		const pageHeld = new Promise<void>((r) => (releasePage = r));
		server.use(
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
				const p = new URL(request.url).searchParams.get('page') ?? '1';
				if (p !== '1') await pageHeld;
				return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes(14) : []);
			})
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		answer();
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('1'), {
			timeout: 5000
		});
		releasePage();
		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
	});

	it('does not turn the grid when the show is asked again in the other audio after a jump', async () => {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		landNavigations();
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		vi.mocked(goto).mockClear();
		Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn'))
			.find((b) => b.textContent?.trim() === m.app_audio_dub())!
			.click();
		await vi.waitFor(
			() =>
				expect(fetches.sent.filter((r) => r.path === '/api/availability').length).toBeGreaterThan(
					1
				),
			{
				timeout: 5000
			}
		);
		await new Promise((r) => setTimeout(r, 500));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it("ends a jump's spotlight on a second jump into the same joined file", async () => {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		jumpOn(12);
		await vi.waitFor(() => expect(target.querySelector('li.ep-highlight')).toBeNull(), {
			timeout: 6000
		});
	});

	it("spotlights a jump's tile again when the viewer pages back to it, with the switch off as released", async () => {
		useBackend(() => availabilityAnswer({ available: true, episode_count: 26 }), {
			kitsuUpto: 26
		});
		catalogueCounts(26);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(1)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(13)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		const pager = (label: string) =>
			target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
		pager(m.detail_episodes_pager_previous_aria_label()).click();
		await vi.waitFor(() => expect(tile(1)).not.toBeNull(), { timeout: 5000 });
		pager(m.detail_episodes_pager_next_aria_label()).click();
		await vi.waitFor(
			() => expect(tile(13)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
	});

	for (const when of ['before', 'after'] as const) {
		it(`re-aims a jump made ${when} the first answer when the reading behind it lands with the joined file`, async () => {
			launchWithSources();
			// The wait on the reading goes by POST here, not a stream.
			(globalThis as { EventSource?: unknown }).EventSource = class {
				addEventListener() {}
				close() {}
			};
			let answer = () => {};
			const answered = new Promise<void>((r) => (answer = r));
			let land = () => {};
			const landed = new Promise<void>((r) => (land = r));
			useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
			catalogueCounts(14);
			let asked = 0;
			let waits = 0;
			server.use(
				// The first answer goes out ahead of a reading, joining
				// nothing yet; the read once more has the joined file.
				http.post(`${API_BASE}/api/availability`, async () => {
					asked += 1;
					if (asked === 1) {
						await answered;
						return HttpResponse.json<ShowOffer>(
							{ ...joinedAt12(14), joined: [], pending: true, revision: 'r0' },
							{ headers: { 'x-ani-gui-refill': '9' } }
						);
					}
					return HttpResponse.json<ShowOffer>(joinedAt12(14));
				}),
				http.post(`${API_BASE}/api/refills/wait`, async () => {
					waits += 1;
					await landed;
					return HttpResponse.json<RefillEnded[]>([{ ticket: 9, landed: true }]);
				}),
				http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
			);
			app = mount(DetailPage, { target });

			await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
			landNavigations();
			if (when === 'before') {
				jumpOn(13);
				await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
					timeout: 5000
				});
				answer();
			} else {
				answer();
				// The wait goes out only once the first answer is in.
				await vi.waitFor(() => expect(waits).toBeGreaterThan(0), { timeout: 5000 });
				jumpOn(13);
				await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
					timeout: 5000
				});
			}
			await new Promise((r) => setTimeout(r, 200));
			land();
			await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
				timeout: 5000
			});
			expect(page.url.searchParams.get('page')).toBe('1');
		});
	}

	/** A backend whose first answer, in the subtitles, goes out ahead of
	 *  a reading that never lands and joins nothing; every other answer
	 *  has the joined file. Both hold fourteen back. Counts the waits. */
	function slowReading() {
		const seen = { waits: 0 };
		(globalThis as { EventSource?: unknown }).EventSource = class {
			addEventListener() {}
			close() {}
		};
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string; bypass_cache?: boolean };
				const held = {
					episode_count: 13,
					withheld: [{ from: 14, to: 14, reason: 'not_hosted_yet' as const }]
				};
				if (body.mode !== 'dub' && body.bypass_cache !== true)
					return HttpResponse.json<ShowOffer>(
						{ ...joinedAt12(14), ...held, joined: [], pending: true, revision: 'r0' },
						{ headers: { 'x-ani-gui-refill': '9' } }
					);
				return HttpResponse.json<ShowOffer>({ ...joinedAt12(14), ...held });
			}),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				seen.waits += 1;
				await new Promise(() => {});
				return HttpResponse.json<RefillEnded[]>([]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		return seen;
	}

	it('does not turn the grid for the other audio asked while the reading behind a jump is out', async () => {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		const seen = slowReading();
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		await vi.waitFor(() => expect(seen.waits).toBeGreaterThan(0), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		vi.mocked(goto).mockClear();
		Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn'))
			.find((b) => b.textContent?.trim() === m.app_audio_dub())!
			.click();
		await vi.waitFor(
			() =>
				expect(
					fetches.sent.some((r) => r.path === '/api/availability' && r.body.mode === 'dub')
				).toBe(true),
			{ timeout: 5000 }
		);
		await new Promise((r) => setTimeout(r, 500));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
		expect(page.url.searchParams.get('page')).toBe('2');
	});

	it('does not turn the grid for a check again made while the reading behind a jump is out', async () => {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		const seen = slowReading();
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		await vi.waitFor(() => expect(seen.waits).toBeGreaterThan(0), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(() => expect(held(14)).toBe(true), { timeout: 5000 });
		vi.mocked(goto).mockClear();
		// Fourteen, held, is checked again: the answer has the joined file.
		tile(14)!.click();
		await vi.waitFor(
			() =>
				expect(
					fetches.sent.some((r) => r.path === '/api/availability' && r.body.bypass_cache)
				).toBe(true),
			{ timeout: 5000 }
		);
		await new Promise((r) => setTimeout(r, 500));
		expect(page.url.searchParams.get('page')).toBe('2');
	});

	it('draws a joined file as one tile on the numbered grid it falls back to with no catalogue', async () => {
		launchWithSources();
		// Neither the catalogue nor the answer states a count, and the
		// catalogue lists no episodes: the page draws its numbered grid.
		useBackend(
			() => ({
				...joinedAt12(14),
				episode_count: null,
				known_upto: null,
				joined: [{ first: 2, last: 3, secs: 2866 }]
			}),
			{ kitsuUpto: 0 }
		);
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, 'A Holed Show', 14),
					episode_count: null,
					status: 'current'
				})
			)
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(2)?.getAttribute('data-joined')).toBe('2–3'), {
			timeout: 5000
		});
		await motionOver();
		expect(tile(3)).toBeNull();
		expect(tile(4)).not.toBeNull();
		// The grid offers no jump: nothing spotlights a tile there.
		expect(
			target.querySelector(`input[aria-label="${m.detail_episodes_jump_placeholder()}"]`)
		).toBeNull();
	});

	it("draws another copy's episodes apart: the joins are the numbered copy's", async () => {
		launchWithSources();
		rememberChoice(KITSU_ID, 'uncensored');
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		await vi.waitFor(
			() => expect(fetches.sent.some((r) => r.path === '/api/availability')).toBe(true),
			{ timeout: 5000 }
		);
		await new Promise((r) => setTimeout(r, 300));
		landNavigations();
		jumpOn(13);
		await vi.waitFor(() => expect(tile(13)).not.toBeNull(), { timeout: 5000 });
		expect(tile(12)?.getAttribute('data-joined') ?? null).toBeNull();
	});

	it('does not turn the grid when the other audio is picked while the reading behind a jump is out', async () => {
		launchWithSources();
		(globalThis as { EventSource?: unknown }).EventSource = class {
			addEventListener() {}
			close() {}
		};
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		let waits = 0;
		let answerDub = () => {};
		const dubAnswered = new Promise<void>((r) => (answerDub = r));
		server.use(
			// The subtitles' answer joins the file, ahead of a reading that
			// never lands; the dub's answers once let.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode !== 'dub')
					return HttpResponse.json<ShowOffer>(
						{ ...joinedAt12(14), pending: true, revision: 'r0' },
						{ headers: { 'x-ani-gui-refill': '9' } }
					);
				await dubAnswered;
				return HttpResponse.json<ShowOffer>(joinedAt12(14));
			}),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				waits += 1;
				await new Promise(() => {});
				return HttpResponse.json<RefillEnded[]>([]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(waits).toBe(1), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		vi.mocked(goto).mockClear();
		Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn'))
			.find((b) => b.textContent?.trim() === m.app_audio_dub())!
			.click();
		await vi.waitFor(
			() =>
				expect(
					fetches.sent.some((r) => r.path === '/api/availability' && r.body.mode === 'dub')
				).toBe(true),
			{ timeout: 5000 }
		);
		await new Promise((r) => setTimeout(r, 300));
		answerDub();
		await new Promise((r) => setTimeout(r, 300));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it("does not turn the grid on the other audio's row before that audio answers", async () => {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		let subAsked = 0;
		let dubAsked = 0;
		let answerDub = () => {};
		const dubAnswered = new Promise<void>((r) => (answerDub = r));
		server.use(
			// The subtitles' first answer joins the file and later asks
			// never answer; the dub's first ask never answers, its second
			// joins the file once let.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode === 'dub') {
					dubAsked += 1;
					if (dubAsked === 1) await new Promise(() => {});
					await dubAnswered;
					return HttpResponse.json<ShowOffer>(joinedAt12(14));
				}
				subAsked += 1;
				if (subAsked > 1) await new Promise(() => {});
				return HttpResponse.json<ShowOffer>(joinedAt12(14));
			})
		);
		app = mount(DetailPage, { target });
		const pick = (label: string) =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn'))
				.find((b) => b.textContent?.trim() === label)!
				.click();

		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		pick(m.app_audio_dub());
		await vi.waitFor(() => expect(dubAsked).toBe(1), { timeout: 5000 });
		pick(m.app_audio_sub());
		await vi.waitFor(() => expect(subAsked).toBe(2), { timeout: 5000 });
		// The subtitles' row from the first answer still joins the file.
		expect(tile(12)?.getAttribute('data-joined')).toBe('12–13');
		landNavigations();
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		vi.mocked(goto).mockClear();
		pick(m.app_audio_dub());
		await vi.waitFor(() => expect(dubAsked).toBe(2), { timeout: 5000 });
		await new Promise((r) => setTimeout(r, 300));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
		answerDub();
		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		await new Promise((r) => setTimeout(r, 300));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	/**
	 * The subtitles' first answer joins twelve and thirteen and later asks
	 * never answer; the viewer asks for the dub and back, jumps to thirteen
	 * while the second subtitles answer is out, and picks the dub, whose
	 * second ask answers as `dub` says once let go.
	 */
	async function jumpThenOtherAudio(dub: () => Response) {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		let subAsked = 0;
		let dubAsked = 0;
		let answerDub = () => {};
		const dubAnswered = new Promise<void>((r) => (answerDub = r));
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode === 'dub') {
					dubAsked += 1;
					if (dubAsked === 1) await new Promise(() => {});
					await dubAnswered;
					return dub();
				}
				subAsked += 1;
				if (subAsked > 1) await new Promise(() => {});
				return HttpResponse.json<ShowOffer>(joinedAt12(14));
			})
		);
		app = mount(DetailPage, { target });
		const pick = (label: string) =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn'))
				.find((b) => b.textContent?.trim() === label)!
				.click();
		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
		pick(m.app_audio_dub());
		await vi.waitFor(() => expect(dubAsked).toBe(1), { timeout: 5000 });
		pick(m.app_audio_sub());
		await vi.waitFor(() => expect(subAsked).toBe(2), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(
			() => expect(tile(12)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 5000 }
		);
		pick(m.app_audio_dub());
		await vi.waitFor(() => expect(dubAsked).toBe(2), { timeout: 5000 });
		answerDub();
	}

	it("turns the grid to the jump's episode when the other audio's answer joins nothing", async () => {
		await jumpThenOtherAudio(() => HttpResponse.json<ShowOffer>({ ...joinedAt12(14), joined: [] }));
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(tile(13)).not.toBeNull(), { timeout: 5000 });
	});

	it("turns the grid to the jump's episode when the other audio's lookup fails", async () => {
		await jumpThenOtherAudio(() => new HttpResponse(null, { status: 500 }));
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(tile(13)).not.toBeNull(), { timeout: 5000 });
	});

	it('carries a jump made before any answer to the answer for the audio the settings name', async () => {
		launchWithSources();
		useBackend(() => joinedAt12(14), { kitsuUpto: 14 });
		catalogueCounts(14);
		let settle = () => {};
		const settingsIn = new Promise<void>((r) => (settle = r));
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await settingsIn;
				return HttpResponse.json<Config>(appConfig('dub'));
			}),
			// The subtitles are asked first and never answer; the dub,
			// asked once the settings say so, joins the file.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode !== 'dub') await new Promise(() => {});
				return HttpResponse.json<ShowOffer>(joinedAt12(14));
			})
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		jumpOn(13);
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		settle();
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('1'), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(tile(12)?.getAttribute('data-joined')).toBe('12–13'), {
			timeout: 5000
		});
	});

	it('turns nothing on another show for a jump made on the show before', async () => {
		launchWithSources();
		let answer = () => {};
		useBackend(() => joinedAt12(14), {
			kitsuUpto: 14,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		catalogueCounts(14);
		const OTHER = '777';
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER, 'Other Show', 14),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${OTHER}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>(null)
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: null,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			)
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		// A jump on the first show, its answer still out.
		jumpOn(13);
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		vi.mocked(goto).mockClear();
		setParams({ id: OTHER });
		setUrl(`/anime/${OTHER}`);
		answer();
		await vi.waitFor(() => expect(target.textContent).toContain('Other Show'), { timeout: 5000 });
		await new Promise((r) => setTimeout(r, 500));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
		expect(target.querySelector('li.ep-highlight')).toBeNull();
	});

	it('turns nothing on another show, played in the other audio, for a jump made on the show before', async () => {
		launchWithSources();
		let answer = () => {};
		useBackend(() => joinedAt12(14), {
			kitsuUpto: 14,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		catalogueCounts(14);
		const OTHER = '777';
		// The other show is played in the dub: the row's audio changes
		// with the show, in the same turn.
		pickAudio(OTHER, 'dub');
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER, 'Other Show', 14),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${OTHER}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>(null)
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: null,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			)
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		landNavigations();
		// A jump on the first show, its answer still out.
		jumpOn(13);
		await vi.waitFor(() => expect(page.url.searchParams.get('page')).toBe('2'), {
			timeout: 5000
		});
		vi.mocked(goto).mockClear();
		setParams({ id: OTHER });
		setUrl(`/anime/${OTHER}`);
		answer();
		await vi.waitFor(() => expect(target.textContent).toContain('Other Show'), { timeout: 5000 });
		await new Promise((r) => setTimeout(r, 500));
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
		expect(target.querySelector('li.ep-highlight')).toBeNull();
	});

	it('checks a held tile again on a click, and plays it at once when it is back', async () => {
		launchWithSources();
		useBackend((checked) => offer(checked));
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(held(5)).toBe(true), { timeout: 5000 });
		tile(5)!.click();
		await vi.waitFor(() => expect(fetches.sent.some(asksToPlay(5))).toBe(true), {
			timeout: 5000
		});
	});

	it('says which episode still cannot be played when the check again finds it still held', async () => {
		launchWithSources();
		useBackend(() => offer(false));
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(held(5)).toBe(true), { timeout: 5000 });
		tile(5)!.click();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.detail_ep_held_still({ episode: '5' })
				),
			{ timeout: 5000 }
		);
		expect(fetches.sent.some(asksToPlay(5))).toBe(false);
	});
});

describe('a show page, an episode with no dub', () => {
	const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
	const asksToPlayIn = (n: number, mode: string) => (r: PageFetch) =>
		asksToPlay(n)(r) && r.body.mode === mode;

	it('is told so with the sources on, and plays with subtitles in one click', async () => {
		launchWithSources();
		useBackend(() => offer(true), { dubWithout: [3] });
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(3)).not.toBeNull(), { timeout: 5000 });
		tile(3)!.click();
		await vi.waitFor(() => expect(dialog()?.textContent).toContain(m.play_dub_none_headline()), {
			timeout: 5000
		});
		expect(dialog()?.textContent).toContain(m.play_dub_none_body());
		Array.from(dialog()!.querySelectorAll('button'))
			.find((b) => b.textContent?.trim() === m.play_dub_none_watch_subbed())!
			.click();
		await vi.waitFor(() => expect(fetches.sent.some(asksToPlayIn(3, 'sub'))).toBe(true), {
			timeout: 5000
		});
		// The player is told the episode plays with subtitles in place of
		// the dub, so it asks for them again on a reload.
		await vi.waitFor(() =>
			expect(vi.mocked(goto).mock.calls.some(([to]) => String(to).includes('audio=sub'))).toBe(true)
		);
	});

	it("tells the player the show's audio beside the subtitles taken for the episode", async () => {
		// The player keeps the show's audio for the session even when its
		// own read of the Settings fails.
		launchWithSources();
		useBackend(() => offer(true), { dubWithout: [3] });
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(3)).not.toBeNull(), { timeout: 5000 });
		tile(3)!.click();
		await vi.waitFor(() => expect(dialog()?.textContent).toContain(m.play_dub_none_headline()), {
			timeout: 5000
		});
		Array.from(dialog()!.querySelectorAll('button'))
			.find((b) => b.textContent?.trim() === m.play_dub_none_watch_subbed())!
			.click();
		const href = await vi.waitFor(() => {
			const to = vi
				.mocked(goto)
				.mock.calls.map(([t]) => String(t))
				.find((t) => t.includes('audio=sub'));
			expect(to).toBeDefined();
			return new URL(to!, 'http://x');
		});
		expect(href.searchParams.get('show_audio')).toBe('dub');
	});

	it('is the failure it was with the sources off', async () => {
		useBackend(
			() =>
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				}),
			{ dubWithout: [3] }
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(3)).not.toBeNull(), { timeout: 5000 });
		tile(3)!.click();
		await vi.waitFor(() => expect(dialog()).not.toBeNull(), { timeout: 5000 });
		expect(dialog()?.textContent).not.toContain(m.play_dub_none_watch_subbed());
	});
});

describe('a show page with the video sources off', () => {
	it('ends the download window at the count, as released', async () => {
		useBackend(() =>
			availabilityAnswer({
				available: true,
				episode_count: 4,
				extra_episodes: [],
				episode_count_approximate: false
			})
		);
		app = mount(DetailPage, { target });

		const download = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				b.textContent?.includes(m.detail_download_button())
			);
		await vi.waitFor(() => expect(download()?.disabled).toBe(false), { timeout: 5000 });
		download()!.click();
		await vi.waitFor(
			() => expect(document.body.textContent).toContain(m.download_eyebrow_value_all({ count: 4 })),
			{ timeout: 5000 }
		);
	});

	it('replays the last episode on Play, unmarked, as released', async () => {
		useBackend(
			() =>
				availabilityAnswer({
					available: true,
					episode_count: 10,
					extra_episodes: [],
					episode_count_approximate: false
				}),
			{ watched: 10 }
		);
		app = mount(DetailPage, { target });

		const replay = m.detail_play_button_replay({ episode: '10' });
		const play = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				b.textContent?.includes(replay)
			);
		await vi.waitFor(() => expect(play()).toBeDefined(), { timeout: 5000 });
		expect(play()!.textContent).not.toContain(m.detail_ep_held());
	});

	it('names nothing while where Play goes is asked in the other audio, then the episode it answers', async () => {
		useBackend(
			() =>
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				}),
			{ watched: 5 }
		);
		app = mount(DetailPage, { target });

		const resume = m.detail_play_button_resume({ episode: '6' });
		const play = () => target.querySelector<HTMLButtonElement>('button.btn-glass');
		const words = () => play()?.textContent?.replace('▸', '').trim();
		await vi.waitFor(() => expect(words()).toBe(resume), { timeout: 5000 });
		// The steps for the other audio do not answer yet.
		let answerSteps = () => {};
		const stepsGate = new Promise<void>((r) => (answerSteps = r));
		const modes: (string | undefined)[] = [];
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				modes.push(...body.asks.map((a) => (a as { mode?: string }).mode));
				await stepsGate;
				// The dub goes on at 7: its own answer, told from the sub's.
				const steps = fakeSteps(body.asks).map((step) => ({ ...step, resume: { episode: 7 } }));
				return HttpResponse.json<{ steps: Steps[] }>({ steps });
			})
		);
		const other = Array.from(
			target.querySelectorAll<HTMLButtonElement>(
				`[aria-label="${m.detail_audio_group_aria_label()}"] button[aria-pressed="false"]`
			)
		)[0];
		other.click();
		await vi.waitFor(() => expect(modes).toContain('dub'), { timeout: 5000 });
		// The answer Play had is the sub's: while the dub's is out, Play
		// reads a plain "Play", busy, naming no episode.
		await vi.waitFor(() => expect(words()).toBe(m.detail_play_button_play()), {
			timeout: 5000
		});
		expect(play()?.getAttribute('aria-busy')).toBe('true');
		answerSteps();
		// The dub's answer names the episode it goes to.
		const dub = m.detail_play_button_resume({ episode: '7' });
		await vi.waitFor(() => expect(words()).toBe(dub), { timeout: 5000 });
		expect(play()?.getAttribute('aria-busy')).toBeNull();
	});

	it('draws past the count as not listed yet, as released', async () => {
		useBackend(() =>
			availabilityAnswer({
				available: true,
				episode_count: 4,
				extra_episodes: [],
				episode_count_approximate: false
			})
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(text(5)).toContain(m.detail_ep_not_listed()), {
			timeout: 5000
		});
		expect(held(5)).toBe(false);
		expect(tile(5)?.getAttribute('title')).toBe(m.detail_ep_recheck_idle());
		expect(tile(2)).not.toBeNull();
		expect(tile(1)?.hasAttribute('data-joined')).toBe(false);
	});
});
