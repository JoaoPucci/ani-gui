// Acceptance: an episode missing from this audio suggests the other
// audio only when the availability cache says the other audio has it.
//
// The sentence used to tell the user to try the other audio every
// time. With the dub cached as unavailable, a user who followed it
// switched to dub and found the detail page's Play hidden, with
// nothing saying why. These cases mount the play and detail routes,
// fail a real play click through the typed SSE verdict, answer the
// cache lookup three ways, and read the rendered overlay. They also
// pin that the lookup is the cache-only batch route and that nothing
// asks the provider about the other audio.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { ownedPlays } from './owned-plays';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$lib/account/push-watched', () => ({
	syncWatchedToTrackers: vi.fn(async () => {})
}));
// Every play the routes run is judged by `runOwnedPlay`; recording
// each outcome lets a case wait for the page to have acted on it rather
// than for a fixed time (see ./owned-plays).
vi.mock('$lib/play/owned-play', async (importOriginal) =>
	(await import('./owned-plays')).trackOwnedPlays(await importOriginal())
);
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import { goto } from '$app/navigation';
import { syncWatchedToTrackers } from '$lib/account/push-watched';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { externalOpenLabel } from '../../src/lib/play/external-label';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { externalLaunchSuccessToast } from '../../src/lib/play/external-toast';
import { syncplayLaunchSuccessToast } from '../../src/lib/play/syncplay-toast';

import type {
	AiringStatus,
	AniErrorPayload,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryEntry,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer, sessionAnswer, wire } from '../answers';
const KITSU_ID = '40684';
const TITLE = 'Ongoing Show';
const VERDICT_ENVELOPE: AniErrorPayload = {
	kind: 'episode_unavailable',
	key: 'error.play.episode_unavailable'
};
const VERDICT = JSON.stringify(VERDICT_ENVELOPE);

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
	__resetPlayCacheForTests();
	ownedPlays.length = 0;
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

/** The last play the page ran has been judged and acted on. The page
 *  awaits that outcome and registered its wait before this one, so
 *  whatever it does with the answer — a navigation, a failure overlay,
 *  and the cache lookup a failure is worded from, which the outcome
 *  itself waits on — has happened by the time this resumes; the tick
 *  flushes what it rendered. A negative read after this is a reading
 *  of the page's answer, not of how far it had got. */
async function playJudged() {
	await until(() => ownedPlays.length > 0, 'a play to be run');
	await Promise.allSettled([ownedPlays[ownedPlays.length - 1]]);
	await tick();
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

type CacheAnswer = {
	cached: Record<string, boolean>;
	playable_episode_counts: Record<string, number>;
};

/** What the routes asked for: every cache-only batch body, the mode
 *  of every availability probe, and every cache warm. */
interface Asked {
	batch: { kitsu_ids: string[]; mode: string }[];
	probeModes: string[];
	warms: number;
}

/** The availability routes. The cache answers `cache` for the other
 *  audio (dub) and holds nothing for the audio being played, so the
 *  routes' own lookups for sub are unaffected. */
function availabilityHandlers(cache: CacheAnswer | 'fails', asked: Asked) {
	return [
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			asked.probeModes.push(((await request.json()) as { mode: string }).mode);
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
			const body = (await request.json()) as { kitsu_ids: string[]; mode: string };
			asked.batch.push(body);
			if (body.mode !== 'dub')
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: {},
					playable_episode_counts: {}
				});
			if (cache === 'fails') return new HttpResponse(null, { status: 500 });
			return HttpResponse.json<AvailabilityBatchResponse>(cache);
		}),
		http.post(`${API_BASE}/api/availability/warm`, () => {
			asked.warms += 1;
			return new HttpResponse(null, { status: 202 });
		})
	];
}

function expectCacheOnly(asked: Asked) {
	expect(asked.batch).toContainEqual({ kitsu_ids: [KITSU_ID], mode: 'dub' });
	expect(asked.probeModes, 'the provider is never asked about the other audio').not.toContain(
		'dub'
	);
	expect(asked.warms, 'nothing warms the cache on a failure').toBe(0);
}

type Handoff = 'external' | 'syncplay';

function useHandlers(cache: CacheAnswer | 'fails'): Asked {
	const asked: Asked = { batch: [], probeModes: [], warms: 0 };
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('sub'))),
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
		...availabilityHandlers(cache, asked),
		http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({})),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		// Both handoffs resolve the episode before they spawn anything;
		// the resolve answers with the verdict.
		...(['external', 'syncplay'] as Handoff[]).map((h) =>
			http.post(`${API_BASE}/api/play/${h}`, () => errorAnswer(404, VERDICT_ENVELOPE))
		)
	);
	return asked;
}

const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;

/** Click episode `episode`'s tile and fail its interactive stream with
 *  `payload`, the episode verdict unless a case names another. */
async function clickAndFail(episode: number, payload: string = VERDICT) {
	await until(() => tile(episode) !== null, `the tile for episode ${episode}`);
	tile(episode)!.click();
	await until(
		() =>
			FakeEventSource.instances.some(
				(i) => i.url.includes(`episode=${episode}`) && !i.url.includes('prefetch=1')
			),
		"the click's interactive stream"
	);
	FakeEventSource.instances
		.filter((i) => i.url.includes(`episode=${episode}`) && !i.url.includes('prefetch=1'))
		.pop()!
		.dispatch('error', payload);
}

const SUGGESTS = () => m.play_play_failure_episode_unavailable_try_other_audio();
const PLAIN = () => m.play_play_failure_episode_unavailable();

const CASES: [string, CacheAnswer | 'fails', () => string][] = [
	[
		'the cache has the episode in the other audio',
		{ cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 12 } },
		SUGGESTS
	],
	[
		'the cache knows the other audio has nothing',
		{ cached: { [KITSU_ID]: false }, playable_episode_counts: {} },
		PLAIN
	],
	[
		'the cache holds no answer for the other audio',
		{ cached: {}, playable_episode_counts: {} },
		PLAIN
	],
	[
		'the cache has the other audio only as a count-less row',
		{ cached: { [KITSU_ID]: true }, playable_episode_counts: {} },
		PLAIN
	],
	['the cache lookup fails', 'fails', PLAIN]
];

/** The other audio has the show but stops at episode 1 — short of the
 *  episode each route fails, so a route that looked up the wrong
 *  episode, or none, would suggest it. */
const SHORT: [string, CacheAnswer, () => string] = [
	"the other audio's count stops short of the episode",
	{ cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 1 } },
	PLAIN
];

async function expectCopy(expected: () => string) {
	await until(
		() => (target.textContent ?? '').includes(expected()),
		'the episode-unavailable copy on the failure overlay'
	);
	if (expected === PLAIN) expect(target.textContent).not.toContain(SUGGESTS());
}

describe('detail — the episode verdict and the other audio', () => {
	for (const [when, cache, expected] of [...CASES, SHORT]) {
		it(`when ${when}`, async () => {
			const asked = useHandlers(cache);
			app = mount(DetailPage, { target });
			await clickAndFail(5);
			await expectCopy(expected);
			expectCacheOnly(asked);
		});
	}
});

describe('play — the episode verdict and the other audio', () => {
	for (const [when, cache, expected] of [...CASES, SHORT]) {
		it(`when ${when}`, async () => {
			const asked = useHandlers(cache);
			setUrl(`/play/${KITSU_ID}`, { session: 'session-other-audio', episode: '1', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
			await clickAndFail(2);
			await expectCopy(expected);
			expectCacheOnly(asked);
		});
	}
});

describe('play — a host whose name did not resolve', () => {
	it('names the host and the DNS or VPN settings to check', async () => {
		// The switch's resolve met the provider's host not resolving on
		// this machine. The overlay names it, in place of the connection
		// copy, and asks the cache nothing about the other audio: the
		// episode was never reached.
		const asked = useHandlers({ cached: {}, playable_episode_counts: {} });
		setUrl(`/play/${KITSU_ID}`, { session: 'session-dns', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await clickAndFail(
			2,
			wire<AniErrorPayload>({
				kind: 'dns_failed',
				key: 'error.network.dns_failed',
				host: 'hianime.invalid'
			})
		);
		await until(
			() =>
				(target.textContent ?? '').includes(
					m.backend_error_network_dns_failed({ host: 'hianime.invalid' })
				),
			'the lookup-failure copy on the play failure overlay'
		);
		expect(target.textContent).not.toContain(m.play_play_failure_network());
		expect(asked.batch.filter((b) => b.mode === 'dub')).toEqual([]);
	});
});

const moreButton = () =>
	target.querySelector(
		`button[aria-label="${m.play_more_aria_label()}"]`
	) as HTMLButtonElement | null;

const menuItem = (label: string) =>
	Array.from(target.querySelectorAll('button[role="menuitem"]')).find((b) =>
		(b.textContent ?? '').includes(label)
	) as HTMLButtonElement | undefined;

describe('play — a handoff that meets the episode verdict and the other audio', () => {
	const labels: [Handoff, () => string][] = [
		['external', () => externalOpenLabel('mpv')],
		['syncplay', () => m.play_hamburger_syncplay_label()]
	];
	for (const [handoff, label] of labels) {
		for (const [when, cache, expected] of [...CASES, SHORT]) {
			it(`${handoff}, when ${when}`, async () => {
				const asked = useHandlers(cache);
				setUrl(`/play/${KITSU_ID}`, { session: 'session-handoff', episode: '3', kind: 'mp4' });
				app = mount(PlayPage, { target });
				await until(() => moreButton() !== null, 'the More actions button under the player');
				moreButton()!.click();
				await until(() => menuItem(label()) !== undefined, `the "${label()}" menu item`);
				menuItem(label())!.click();
				await expectCopy(expected);
				expectCacheOnly(asked);
			});
		}
	}
});

function useHomeHandlers(cache: CacheAnswer | 'fails', asked: Asked) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('sub'))),
		http.get(`${API_BASE}/api/history`, () =>
			HttpResponse.json<HistoryEntry[]>([{ ep_no: '3', id: 'provider-1', title: TITLE }])
		),
		// The row read again before it resumes reads as it did.
		http.get(`${API_BASE}/api/history/provider-1/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: '3' })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([{ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' }])
		),
		...availabilityHandlers(cache, asked),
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
}

const resumeButton = () =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(TITLE)) ?? null;

/** Mount home, click the Continue card, and fail its resolve with the
 *  episode verdict. */
async function resumeAndFail() {
	app = mount(HomePage, { target });
	await until(() => resumeButton() !== null, 'the resolved Continue card');
	const streamsBefore = FakeEventSource.instances.length;
	resumeButton()!.click();
	await until(() => FakeEventSource.instances.length > streamsBefore, 'the resume resolve stream');
	FakeEventSource.instances[FakeEventSource.instances.length - 1].dispatch('error', VERDICT);
}

describe('home — a Continue Watching verdict and the other audio', () => {
	for (const [when, cache, expected] of [...CASES, SHORT]) {
		it(`when ${when}`, async () => {
			const asked: Asked = { batch: [], probeModes: [], warms: 0 };
			useHomeHandlers(cache, asked);

			await resumeAndFail();
			await expectCopy(expected);
			expectCacheOnly(asked);
		});
	}
});

describe('detail — the page stays busy while the failure is worded', () => {
	it('keeps Play disabled until the other-audio answer lands', async () => {
		// The overlay waits on the cache lookup. Releasing the page's
		// busy state first left a window with neither the loading
		// overlay nor the failure, in which a second click could start
		// a play the late message then covered.
		useHandlers({ cached: {}, playable_episode_counts: {} });
		let release!: () => void;
		const answered = new Promise<void>((r) => (release = r));
		let asked = false;
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				const body = (await request.json()) as { mode: string };
				if (body.mode === 'dub') {
					asked = true;
					await answered;
				}
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: {},
					playable_episode_counts: {}
				});
			})
		);
		const play = () =>
			target.querySelector('div.actions button.btn-glass') as HTMLButtonElement | null;
		app = mount(DetailPage, { target });
		await until(() => play() !== null && !play()!.disabled, 'the Play button');
		await clickAndFail(5);
		await until(() => asked, 'the other-audio lookup');
		expect(play()!.disabled, 'Play stays disabled while the message is worded').toBe(true);
		expect(target.textContent).not.toContain(PLAIN());
		release();
		await expectCopy(PLAIN);
		await until(() => !play()!.disabled, 'Play to come back');
	});
});

describe('home — the Continue card stays busy while the failure is worded', () => {
	it('keeps the card resuming until the other-audio answer lands', async () => {
		const asked: Asked = { batch: [], probeModes: [], warms: 0 };
		useHomeHandlers({ cached: {}, playable_episode_counts: {} }, asked);
		let release!: () => void;
		const answered = new Promise<void>((r) => (release = r));
		let held = false;
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				const body = (await request.json()) as { mode: string };
				if (body.mode === 'dub') {
					held = true;
					await answered;
				}
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: {},
					playable_episode_counts: {}
				});
			})
		);
		await resumeAndFail();
		await until(() => held, 'the other-audio lookup');
		expect(
			resumeButton()!.classList.contains('resume-card-busy'),
			'the card stays resuming while the message is worded'
		).toBe(true);
		expect(target.textContent).not.toContain(PLAIN());
		release();
		await expectCopy(PLAIN);
		await until(
			() => !resumeButton()!.classList.contains('resume-card-busy'),
			'the card to settle'
		);
	});
});

describe('play — a handoff names the episode it launched, not the one on screen when it answers', () => {
	// A slow launch can outlast an episode switch. The overlay, the
	// cache lookup and the success toast are all about the episode the
	// launch was for. The cache has the other audio up to episode 3, so
	// a lookup for episode 4 would drop the suggestion.
	const labels: [Handoff, () => string, () => string][] = [
		[
			'external',
			() => externalOpenLabel('mpv'),
			() => m.play_error_external_headline({ episode: '3' })
		],
		[
			'syncplay',
			() => m.play_hamburger_syncplay_label(),
			() => m.play_error_syncplay_headline({ episode: '3' })
		]
	];
	const successToast = (h: Handoff) =>
		h === 'external'
			? externalLaunchSuccessToast({ episode: 3, kind: 'mpv', isSingleVideo: false }).message
			: syncplayLaunchSuccessToast({ episode: 3, isSingleVideo: false }).message;

	async function launchThenSwitch(handoff: Handoff, label: () => string, answer: () => Response) {
		useHandlers({ cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 3 } });
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let launched = false;
		server.use(
			http.post(`${API_BASE}/api/play/${handoff}`, async () => {
				launched = true;
				await held;
				return answer();
			})
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-slow', episode: '3', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => moreButton() !== null, 'the More actions button under the player');
		moreButton()!.click();
		await until(() => menuItem(label()) !== undefined, `the "${label()}" menu item`);
		menuItem(label())!.click();
		await until(() => launched, 'the launch request');
		// The viewer moves on to episode 4 while the launch is out.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-slow', episode: '4', kind: 'mp4' });
		// The page's effects have read episode 4 before the launch answers.
		flushSync();
		release();
	}

	for (const [handoff, label, headline] of labels) {
		it(`${handoff}: a failed launch names episode 3 and looks episode 3 up`, async () => {
			await launchThenSwitch(handoff, label, () => errorAnswer(404, VERDICT_ENVELOPE));
			await expectCopy(SUGGESTS);
			expect(target.textContent).toContain(headline());
		});

		it(`${handoff}: a launch that started announces episode 3`, async () => {
			const before = toastStore.items.length;
			await launchThenSwitch(handoff, label, () => new HttpResponse(null, { status: 202 }));
			await until(() => toastStore.items.length > before, 'the launch toast');
			expect(toastStore.items[toastStore.items.length - 1].message).toBe(successToast(handoff));
		});
	}
});

describe('detail — a fractional extra and the other audio', () => {
	it('does not suggest the other audio for a recap the count cannot vouch for', async () => {
		// The cache's count covers episodes 1–12; 7.5 is an extra listed
		// beside them, and nothing in the batch row says the other audio
		// carries it.
		const asked = useHandlers({
			cached: { [KITSU_ID]: true },
			playable_episode_counts: { [KITSU_ID]: 12 }
		});
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				asked.probeModes.push(((await request.json()) as { mode: string }).mode);
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 12,
						extra_episodes: ['7.5'],
						episode_count_approximate: false
					})
				);
			})
		);
		app = mount(DetailPage, { target });
		await clickAndFail(7.5);
		await expectCopy(PLAIN);
		expectCacheOnly(asked);
	});
});

describe('a play for one show that answers after the page moved on', () => {
	// SvelteKit reuses the route's component when a Similar-title link
	// leads to another show, and across a round trip back. A play the
	// viewer started for the first show can answer while the page is on
	// the second, or on the first again by a later visit. Its watch is
	// still the first show's; anything else it would do — an overlay, a
	// navigation into the player — is about a visit the viewer left.
	const OTHER_ID = '777';
	const OTHER_TITLE = 'Another Show';
	const SESSION = wire<CreateSessionResponse>(
		sessionAnswer({
			session_id: 'session-late',
			media_url: `${API_BASE}/s/session-late/file.mp4`,
			media_kind: 'mp4'
		})
	);
	const HAS_IT = { cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 12 } };

	function useOtherShowAndRecord() {
		const marked: Record<string, unknown>[] = [];
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER_ID, OTHER_TITLE, 24),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 24,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				marked.push((await request.json()) as Record<string, unknown>);
				return new HttpResponse(null, { status: 204 });
			})
		);
		return marked;
	}

	/** Click `episode`, run `moveTo` while its play is out, wait for
	 *  `landed`, then answer the play with `answer`. */
	async function clickMoveAndAnswer(
		episode: number,
		moveTo: () => Promise<void> | void,
		answer: ['done' | 'error', string]
	) {
		await until(() => tile(episode) !== null, `the tile for episode ${episode}`);
		tile(episode)!.click();
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => i.url.includes(`episode=${episode}`) && !i.url.includes('prefetch=1')
				),
			"the click's interactive stream"
		);
		const stream = FakeEventSource.instances
			.filter((i) => i.url.includes(`episode=${episode}`) && !i.url.includes('prefetch=1'))
			.pop()!;
		await moveTo();
		vi.mocked(goto).mockClear();
		vi.mocked(syncWatchedToTrackers).mockClear();
		stream.dispatch(answer[0], answer[1]);
	}

	const toOther = async () => {
		setParams({ id: OTHER_ID });
		await until(() => (target.textContent ?? '').includes(OTHER_TITLE), 'the other show');
	};
	const roundTrip = async () => {
		await toOther();
		setParams({ id: KITSU_ID });
		await until(() => !(target.textContent ?? '').includes(OTHER_TITLE), 'the first show again');
		await until(() => tile(5) !== null, 'the first show’s tiles again');
	};
	const playButton = () =>
		target.querySelector('div.actions button.btn-glass') as HTMLButtonElement | null;

	for (const [how, moveTo] of [
		['to another show', toOther],
		['away and back', roundTrip]
	] as const) {
		it(`detail, ${how}: a success records the first show's watch and opens no player`, async () => {
			useHandlers({ cached: {}, playable_episode_counts: {} });
			const marked = useOtherShowAndRecord();
			app = mount(DetailPage, { target });
			await clickMoveAndAnswer(5, moveTo, ['done', SESSION]);
			await until(() => marked.length > 0, 'the watch record');
			expect(marked[marked.length - 1]).toMatchObject({
				kitsu_id: KITSU_ID,
				title: TITLE,
				episode: '5',
				episode_count: 12
			});
			await until(() => vi.mocked(syncWatchedToTrackers).mock.calls.length > 0, 'the mirror');
			expect(vi.mocked(syncWatchedToTrackers).mock.calls[0].slice(0, 3)).toEqual([KITSU_ID, 5, 12]);
			await playJudged();
			expect(vi.mocked(goto)).not.toHaveBeenCalled();
			await until(() => playButton() !== null && !playButton()!.disabled, 'Play to be usable');
		});

		it(`detail, ${how}: a failure says nothing on the page the viewer is on`, async () => {
			const asked = useHandlers(HAS_IT);
			useOtherShowAndRecord();
			app = mount(DetailPage, { target });
			await clickMoveAndAnswer(5, moveTo, ['error', VERDICT]);
			await playJudged();
			expect(target.textContent).not.toContain(PLAIN());
			expect(target.textContent).not.toContain(SUGGESTS());
			expect(asked.batch.filter((b) => b.mode === 'dub')).toEqual([]);
			await until(() => playButton() !== null && !playButton()!.disabled, 'Play to be usable');
		});
	}

	it("play, to another show: a success records the first show's watch and stays put", async () => {
		useHandlers({ cached: {}, playable_episode_counts: {} });
		const marked = useOtherShowAndRecord();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		// The play page loads its show on mount, so only the URL moves.
		await clickMoveAndAnswer(
			2,
			() => {
				setParams({ id: OTHER_ID });
				setUrl(`/play/${OTHER_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
			},
			['done', SESSION]
		);
		await until(() => marked.length > 0, 'the watch record');
		expect(marked[marked.length - 1]).toMatchObject({ kitsu_id: KITSU_ID, episode: '2' });
		await until(() => vi.mocked(syncWatchedToTrackers).mock.calls.length > 0, 'the mirror');
		expect(vi.mocked(syncWatchedToTrackers).mock.calls[0][0]).toBe(KITSU_ID);
		await playJudged();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('play, away and back: a success from the earlier visit opens no player', async () => {
		useHandlers({ cached: {}, playable_episode_counts: {} });
		useOtherShowAndRecord();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await clickMoveAndAnswer(
			2,
			async () => {
				// Each id is seen by the page's effects, which is what
				// advances its visit, before the next.
				setParams({ id: OTHER_ID });
				flushSync();
				setParams({ id: KITSU_ID });
				flushSync();
			},
			['done', SESSION]
		);
		await playJudged();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('play, to another show: a failure says nothing on the page the viewer is on', async () => {
		const asked = useHandlers(HAS_IT);
		useOtherShowAndRecord();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await clickMoveAndAnswer(
			2,
			() => {
				setParams({ id: OTHER_ID });
				setUrl(`/play/${OTHER_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
			},
			['error', VERDICT]
		);
		await playJudged();
		expect(target.textContent).not.toContain(PLAIN());
		expect(target.textContent).not.toContain(SUGGESTS());
		expect(asked.batch.filter((b) => b.mode === 'dub')).toEqual([]);
	});

	it('play, away and back: a failure from the earlier visit says nothing', async () => {
		const asked = useHandlers(HAS_IT);
		useOtherShowAndRecord();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await clickMoveAndAnswer(
			2,
			async () => {
				// Each id is seen by the page's effects, which is what
				// advances its visit, before the next.
				setParams({ id: OTHER_ID });
				flushSync();
				setParams({ id: KITSU_ID });
				flushSync();
			},
			['error', VERDICT]
		);
		await playJudged();
		expect(target.textContent).not.toContain(PLAIN());
		expect(asked.batch.filter((b) => b.mode === 'dub')).toEqual([]);
	});

	/** Hold the other-audio lookup a failure waits on, so the move can
	 *  land while the message is being worded. */
	function holdOtherAudioLookup() {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = false;
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				const body = (await request.json()) as { mode: string };
				if (body.mode === 'dub') {
					asked = true;
					await held;
					return HttpResponse.json<AvailabilityBatchResponse>(HAS_IT);
				}
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: {},
					playable_episode_counts: {}
				});
			})
		);
		return { release: () => release(), asked: () => asked };
	}

	it('detail: a failure whose message is still being worded when the viewer moves says nothing', async () => {
		useHandlers(HAS_IT);
		useOtherShowAndRecord();
		const lookup = holdOtherAudioLookup();
		app = mount(DetailPage, { target });
		await clickMoveAndAnswer(5, () => {}, ['error', VERDICT]);
		await until(lookup.asked, 'the other-audio lookup');
		await toOther();
		lookup.release();
		await playJudged();
		expect(target.textContent).not.toContain(SUGGESTS());
		await until(() => playButton() !== null && !playButton()!.disabled, 'Play to be usable');
	});

	it('play: a failure whose message is still being worded when the viewer moves says nothing', async () => {
		useHandlers(HAS_IT);
		useOtherShowAndRecord();
		const lookup = holdOtherAudioLookup();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await clickMoveAndAnswer(2, () => {}, ['error', VERDICT]);
		await until(lookup.asked, 'the other-audio lookup');
		setParams({ id: OTHER_ID });
		setUrl(`/play/${OTHER_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
		flushSync();
		lookup.release();
		await playJudged();
		expect(target.textContent).not.toContain(SUGGESTS());
	});

	for (const [handoff, label] of [
		['external', () => externalOpenLabel('mpv')],
		['syncplay', () => m.play_hamburger_syncplay_label()]
	] as const) {
		it(`play: a ${handoff} launch that fails after the viewer moved says nothing`, async () => {
			const asked = useHandlers(HAS_IT);
			useOtherShowAndRecord();
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			let launched = false;
			server.use(
				http.post(`${API_BASE}/api/play/${handoff}`, async () => {
					launched = true;
					await held;
					return errorAnswer(404, VERDICT_ENVELOPE);
				})
			);
			setUrl(`/play/${KITSU_ID}`, { session: 'session-move', episode: '3', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => moreButton() !== null, 'the More actions button');
			moreButton()!.click();
			await until(() => menuItem(label()) !== undefined, `the "${label()}" item`);
			menuItem(label())!.click();
			await until(() => launched, 'the launch');
			setParams({ id: OTHER_ID });
			setUrl(`/play/${OTHER_ID}`, { session: 'session-move', episode: '1', kind: 'mp4' });
			flushSync();
			release();
			await playJudged();
			expect(target.textContent).not.toContain(SUGGESTS());
			expect(target.textContent).not.toContain(PLAIN());
			// Nothing is asked of the cache for a visit nobody is on.
			expect(asked.batch.filter((b) => b.mode === 'dub')).toEqual([]);
		});
	}
});

describe('a play whose page is left before it answers', () => {
	it('detail: does not open the player from a page that is gone', async () => {
		// Leaving the route (back, or the topbar) destroys the page
		// without changing its show id; the late success must not take
		// the viewer into the player from there.
		useHandlers({ cached: {}, playable_episode_counts: {} });
		app = mount(DetailPage, { target });
		await until(() => tile(5) !== null, 'the tile for episode 5');
		tile(5)!.click();
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => i.url.includes('episode=5') && !i.url.includes('prefetch=1')
				),
			"the click's interactive stream"
		);
		const stream = FakeEventSource.instances
			.filter((i) => i.url.includes('episode=5') && !i.url.includes('prefetch=1'))
			.pop()!;
		unmount(app!);
		app = null;
		vi.mocked(goto).mockClear();
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({ session_id: 's', media_url: `${API_BASE}/s/s/file.mp4`, media_kind: 'mp4' })
			)
		);
		await playJudged();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});
});

describe('detail — warms queued before the page moved to another show', () => {
	it('are cancelled, running or queued, and never take on the other show', async () => {
		// Warms run two at a time; the rest wait for a slot. The page
		// moves to another show (the component is reused) while some
		// wait. The show left is the page left: its warms are background
		// work nobody is waiting on, and each one running holds a
		// connection on the resolve lane, so the running ones close and
		// the queued ones never fire — the other show's warms take the
		// slots. A user's own click is not a warm and runs on (the
		// cases above). Whatever warm does go out for the first show
		// still describes it — keyed and titled for it, with its Kitsu id.
		const OTHER_ID = '777';
		useHandlers({ cached: {}, playable_episode_counts: {} });
		server.use(
			http.get(`${API_BASE}/api/settings`, () =>
				HttpResponse.json<Config>({ ...appConfig('sub'), cache_resolutions: true })
			),
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER_ID, 'Another Show', 24),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 24,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			)
		);
		app = mount(DetailPage, { target });
		const warms = () => FakeEventSource.instances.filter((i) => i.url.includes('prefetch=1'));
		const titled = (title: string) => `title=${encodeURIComponent(title).replace(/%20/g, '+')}`;
		await until(() => warms().length >= 2, 'the first warms');
		// Two are running and the rest are queued behind them.
		expect(warms().length).toBe(2);
		expect(warms().every((w) => w.url.includes(`kitsu_id=${KITSU_ID}`))).toBe(true);
		const first = warms().slice();
		setParams({ id: OTHER_ID });
		await until(() => (target.textContent ?? '').includes('Another Show'), 'the other show');
		await until(() => first.every((w) => w.closed), "the first show's running warms to close");
		await until(
			() => warms().some((w) => w.url.includes(`kitsu_id=${OTHER_ID}`)),
			"the other show's warms"
		);
		const firstShowWarms = warms().filter((w) => w.url.includes(titled(TITLE)));
		expect(firstShowWarms, 'no queued warm of the first show fires').toEqual(first);
		for (const w of firstShowWarms) {
			expect(w.url, 'a warm keeps its own show').toContain(`kitsu_id=${KITSU_ID}`);
			expect(w.url).not.toContain(`kitsu_id=${OTHER_ID}`);
		}
	});
});

describe('play — a switch whose page is left before it answers', () => {
	it('asks the cache nothing and shows nothing', async () => {
		const asked = useHandlers({
			cached: { [KITSU_ID]: true },
			playable_episode_counts: { [KITSU_ID]: 12 }
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-gone', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(() => tile(2) !== null, 'the tile for episode 2');
		tile(2)!.click();
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => i.url.includes('episode=2') && !i.url.includes('prefetch=1')
				),
			"the click's interactive stream"
		);
		const stream = FakeEventSource.instances
			.filter((i) => i.url.includes('episode=2') && !i.url.includes('prefetch=1'))
			.pop()!;
		unmount(app!);
		app = null;
		stream.dispatch('error', VERDICT);
		await playJudged();
		expect(asked.batch.filter((b) => b.mode === 'dub')).toEqual([]);
	});
});
