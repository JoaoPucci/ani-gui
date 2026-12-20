// Acceptance: the same dimmed-episode click, on the player page.
//
// The two routes share the controller and nothing else. The detail
// page blocks on `actionBusy` and hands a cleared count to
// `startPlay`; the player blocks on `switchBusy` and hands it to
// `switchToEpisode`, whose strip is paginated five cards at a time
// and whose own gate re-checks the cap before it will move. A
// scenario that mounts only the detail route proves none of that.
//
// So this mounts `/play/[id]` and drives the whole path: a tile the
// catalogue's remembered count says is not there, a click, the
// re-ask that skips that count, and the switch that follows when the
// fresh count reaches the episode.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { afterRead, watchPageFetches } from './page-fetches';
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

// A case can break, once, the write-back of a recheck's answer.
const broken = vi.hoisted(() => ({ refresh: null as Error | null }));
vi.mock('$lib/detail/availability-writeback', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/detail/availability-writeback')>();
	return {
		...real,
		createAvailabilityWriteback: (...args: Parameters<typeof real.createAvailabilityWriteback>) => {
			const writeback = real.createAvailabilityWriteback(...args);
			return {
				...writeback,
				refresh: (...r: Parameters<typeof writeback.refresh>) => {
					const thrown = broken.refresh;
					broken.refresh = null;
					if (thrown) throw thrown;
					return writeback.refresh(...r);
				}
			};
		}
	};
});

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { goto } from '$app/navigation';
import { forgetNavigationListeners, startNavigation } from './navigation';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Ongoing Show';
/** The anime database says 5 have aired. */
const AIRED = 5;
/** The provider's remembered answer says it only has 4 — so 5 is dimmed. */
const CACHED_COUNT = 4;
/** What the provider says when actually asked. */
const FRESH_COUNT = 5;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.refresh = null;
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { episode: '1' });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

/** The card for episode `n` in the player's five-wide strip. */
const card = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;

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

describe('play route — clicking a dimmed aired episode', () => {
	it('re-asks the provider and switches to the episode when the count clears', async () => {
		const probes: { bypass_cache?: boolean }[] = [];
		const played: { episode?: string; prefetch?: boolean }[] = [];

		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				probes.push(body);
				// The remembered count is short; asking the provider directly
				// gets the episode that landed since.
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: body.bypass_cache ? FRESH_COUNT : CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			}),
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				const body = (await request.json()) as { episode?: string; prefetch?: boolean };
				played.push(body);
				return HttpResponse.json<CreateSessionResponse>(
					sessionAnswer({
						session_id: 'session-1',
						media_url: `${API_BASE}/s/session-1/master.m3u8`,
						media_kind: 'hls'
					})
				);
			}),
			// A completed switch marks the episode watched; the strip
			// also warms neighbours in the background. Neither is what
			// this scenario asserts, but both have to be answered or the
			// tier's unhandled-request error fires.
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		app = mount(PlayPage, { target });

		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		await until(() => probes.length > 0, 'the page-load availability lookup');

		const bypassing = () => probes.filter((p) => p.bypass_cache === true);
		expect(bypassing()).toHaveLength(0);

		card(AIRED)!.click();

		// The click has to reach the provider past the remembered count —
		// asking with the cache still in play answers from the very
		// number that dimmed the card.
		await until(() => bypassing().length > 0, 'the click to send a cache-skipping lookup');

		// And the fresh count has to actually move the player. The
		// detail route reaches this through startPlay; here it is
		// switchToEpisode, which re-checks the cap itself and would
		// refuse the switch if the cleared count had not been published
		// first.
		// `prefetch` excluded: the strip warms neighbours on its own, so
		// a prefetch for this episode would satisfy a bare
		// episode-number check without the user's click having moved
		// anything.
		await until(
			() => played.some((p) => p.episode === String(AIRED) && !p.prefetch),
			`the player to switch to episode ${AIRED}`
		);
	});

	it('splices a refreshed special into the strip, and drops one that went away', async () => {
		let recheckExtras: string[] = ['4.5'];

		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: CACHED_COUNT,
						// The strip loaded knowing of no specials.
						extra_episodes: body.bypass_cache ? recheckExtras : [],
						episode_count_approximate: false
					})
				);
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		app = mount(PlayPage, { target });
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		expect(target.querySelector('li[data-ep-num="4.5"]')).toBeNull();

		card(AIRED)!.click();

		// The player builds its own five-wide strip, so the detail
		// suite proves nothing about this splice.
		await until(
			() => target.querySelector('li[data-ep-num="4.5"]') !== null,
			'the newly catalogued special to appear in the player strip'
		);

		// And the other direction, which is the one that leaves a dead
		// card on screen: The provider pulls the special, and the strip has
		// to stop offering it.
		recheckExtras = [];
		card(AIRED)!.click();
		await until(
			() => target.querySelector('li[data-ep-num="4.5"]') === null,
			'the withdrawn special to leave the player strip'
		);
	});

	it('stops offering any episode once the recheck says the show is gone', async () => {
		let delisted = false;

		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				// The re-ask finds the show delisted — the provider dropped
				// it, or the resolver corrected which title it matched.
				// No count comes with that, so the stale cap survives.
				if (body.bypass_cache) delisted = true;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: !delisted,
						episode_count: delisted ? null : CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			})
		);

		app = mount(PlayPage, { target });
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		// An episode comfortably inside the remembered cap, so nothing
		// about IT changes — only the show's existence does.
		await until(() => card(3)?.disabled === false, 'episode 3 to be offered at all');

		card(AIRED)!.click();

		// The verdict is the only thing this answer established: no
		// count came back, so the cap stays where it was and every
		// episode at or below it still looks playable. Clicking one
		// starts a resolution against a show that is not there.
		await until(
			() => card(3)?.disabled === true,
			'episode 3 to stop being offered once the show is delisted'
		);
	});

	it('captions the block with what it is actually doing', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => {
			release = r;
		});

		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				if (body.bypass_cache) await held;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			})
		);

		app = mount(PlayPage, { target });
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);

		card(AIRED)!.click();

		// The player's progress caption belongs to whatever ran last —
		// a provider tick from an earlier switch, say — and nothing
		// resets it on the way in here. Held open so the caption is a
		// state rather than a flicker.
		await until(
			() => (target.textContent ?? '').includes(m.detail_ep_recheck_busy()),
			'the overlay to say it is checking with the provider'
		);
		release();
	});

	it('does not gate a card on the count of the audio settings replaced', async () => {
		let releaseSettings!: () => void;
		const settingsHeld = new Promise<void>((r) => {
			releaseSettings = r;
		});
		let releaseModeLookup!: () => void;
		const modeLookupHeld = new Promise<void>((r) => {
			releaseModeLookup = r;
		});
		const lookups: string[] = [];

		server.use(
			// Settings land after the page does and flip the mode, which
			// restarts the availability lookup in the new audio.
			http.get(`${API_BASE}/api/settings`, async () => {
				await settingsHeld;
				return HttpResponse.json<Config>({ ...appConfig(), mode: 'dub' });
			}),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode: string };
				lookups.push(body.mode);
				// The dub lookup is held until the card has been read.
				if (body.mode === 'dub') await modeLookupHeld;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			}),
			http.get(`${API_BASE}/api/download/default-dir`, () =>
				HttpResponse.json<string | null>('/dl')
			)
		);

		app = mount(PlayPage, { target });
		await until(
			() => card(AIRED)?.getAttribute('title') === m.detail_ep_recheck_idle(),
			`episode ${AIRED} to be gated by the sub count`
		);
		// Said in words on its card, not only by its dimming; a listed
		// episode is not.
		expect(card(AIRED)?.querySelector('.ep-card-foot-len')?.textContent?.trim()).toBe(
			m.detail_ep_not_listed()
		);
		expect(card(1)?.querySelector('.ep-card-foot-len')?.textContent?.trim() ?? '').not.toBe(
			m.detail_ep_not_listed()
		);

		// Mode flips; its lookup goes out and stays out. The sub count
		// says nothing about the dub catalogue, so until the dub answer
		// is in nothing gates the card on a count.
		releaseSettings();
		await until(() => lookups.includes('dub'), 'the mode change to restart the lookup');
		await until(
			() => card(AIRED)?.getAttribute('title') !== m.detail_ep_recheck_idle(),
			`episode ${AIRED} to be free of the sub count`
		);

		// The dub count gates it again once it is in.
		releaseModeLookup();
		await until(
			() => card(AIRED)?.getAttribute('title') === m.detail_ep_recheck_idle(),
			`episode ${AIRED} to be gated by the dub count`
		);
	});

	it('presents the dimmed card as something to click, not as refused', async () => {
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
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
						episode_count: CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			)
		);

		app = mount(PlayPage, { target });
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		await until(
			() => card(AIRED)!.getAttribute('title') === m.detail_ep_recheck_idle(),
			'the card to settle into its cap-gated resting state'
		);

		// `ep-card-unaired` is the styling for an episode that does not
		// exist yet: default cursor, no play icon. A card that re-asks
		// the provider on click is not that, however dim it looks.
		expect(card(AIRED)!.classList.contains('ep-card-unaired')).toBe(false);
	});

	it('does not ask twice when settings confirm the mode it guessed', async () => {
		let releaseSettings!: () => void;
		const settingsHeld = new Promise<void>((r) => {
			releaseSettings = r;
		});
		const probes: { bypass_cache?: boolean; mode?: string }[] = [];

		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await settingsHeld;
				return HttpResponse.json<Config>({ ...appConfig(), mode: 'sub' });
			}),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean; mode?: string };
				probes.push(body);
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		const { sent, read } = watchPageFetches();
		app = mount(PlayPage, { target });
		await until(() => probes.length > 0, 'the page-load availability lookup');

		// Settings confirm the mode the fallback already guessed. The
		// question did not change, and the provider rate-limits — asking it
		// again spends a slot on an answer already in hand.
		releaseSettings();
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		// The page has read the settings, and what they set off has run
		// to its next request: a second lookup would be asked by now.
		await until(() => read.some((r) => r.path === '/api/settings'), 'the settings to be read');
		await afterRead();

		const lookups = sent.filter((r) => r.path === '/api/availability' && !r.body.bypass_cache);
		expect(lookups).toHaveLength(1);
		expect(probes.filter((p) => !p.bypass_cache)).toHaveLength(1);
	});
});

describe('play route — a navigation the viewer starts while a dimmed episode is re-asked', () => {
	it('switches to nothing and goes nowhere', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => {
			release = r;
		});
		let asked = false;
		const played: { episode?: string; prefetch?: boolean }[] = [];

		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				if (body.bypass_cache) {
					asked = true;
					await held;
				}
				// The held re-ask comes back reaching the episode, so the
				// answer would clear the gate and switch if anything still
				// acted on it.
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: body.bypass_cache ? FRESH_COUNT : CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			}),
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				played.push((await request.json()) as { episode?: string; prefetch?: boolean });
				return HttpResponse.json<CreateSessionResponse>(
					sessionAnswer({
						session_id: 'session-1',
						media_url: `${API_BASE}/s/session-1/master.m3u8`,
						media_kind: 'hls'
					})
				);
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		const { sent, read, failed } = watchPageFetches();
		app = mount(PlayPage, { target });
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		card(AIRED)!.click();
		await until(() => asked, 'the re-ask to go out');

		startNavigation();
		release();
		// The page is done with the re-ask: its answer, which would clear
		// the gate, has been read (or the request was stopped), and what
		// it set off has run to its next request.
		await until(
			() =>
				[...read, ...failed].some(
					(r) => r.path === '/api/availability' && r.body.bypass_cache === true
				),
			'the re-ask to be stopped or answered'
		);
		await afterRead();

		expect(
			sent.filter(
				(r) => r.path === '/api/play' && r.body.episode === String(AIRED) && !r.body.prefetch
			),
			'no switch is asked for'
		).toEqual([]);
		expect(played.filter((p) => p.episode === String(AIRED) && !p.prefetch)).toEqual([]);
		expect(goto).not.toHaveBeenCalled();
	});
});

// The player raises its block for the recheck and counts on the outcome
// to take it down and say what came of it.
describe('play route — a recheck whose write-back throws', () => {
	let probes = 0;
	beforeEach(() => {
		probes = 0;
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	});
	afterEach(() => {
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
		vi.restoreAllMocks();
	});

	/** `recheck`: what the recheck's answer settles. Unconfirmed settles
	 *  that the show is listed and nothing about the episode; short
	 *  confirms a count that still hides it. */
	function serve(recheck: 'unconfirmed' | 'short') {
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: AIRED,
					next_episode: AIRED + 1,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				probes += 1;
				const { bypass_cache } = (await request.json()) as { bypass_cache?: boolean };
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: CACHED_COUNT,
						extra_episodes: [],
						episode_count_approximate: bypass_cache === true && recheck === 'unconfirmed'
					})
				);
			}),
			http.post(`${API_BASE}/api/play`, () =>
				HttpResponse.json<CreateSessionResponse>(
					sessionAnswer({
						session_id: 'session-1',
						media_url: `${API_BASE}/s/session-1/master.m3u8`,
						media_kind: 'hls'
					})
				)
			),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);
	}

	/** Click the dimmed card with the write-back broken; resolve once the
	 *  throw is logged and the player let go. */
	async function clickWithBrokenWriteback() {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		app = mount(PlayPage, { target });
		await until(() => card(AIRED) !== null, `the card for episode ${AIRED}`);
		await until(() => probes > 0, 'the page-load availability lookup');

		const thrown = new Error('the refresh cannot be written');
		broken.refresh = thrown;
		card(AIRED)!.click();

		const logs = () => logged.mock.calls.filter((c) => c.includes(thrown));
		await until(() => logs().length > 0, 'the throw logged');
		await until(
			() => target.querySelector('[role="status"].backdrop') === null,
			'the player let go'
		);
		return logs;
	}

	it('says the recheck failed once, and lets the player go, logged once', async () => {
		serve('unconfirmed');
		const logs = await clickWithBrokenWriteback();
		const told = toastStore.items.filter((t) => t.message === m.detail_ep_recheck_failed());
		expect(told).toHaveLength(1);
		expect(logs()).toHaveLength(1);
	});

	it('says only that the recheck failed when writing back a still-short count throws', async () => {
		// The still-short handler writes back before its notice, so a
		// throwing write-back reaches the failure handler with nothing
		// said yet. Telling first there would say both.
		serve('short');
		const logs = await clickWithBrokenWriteback();
		expect(toastStore.items.map((t) => t.message)).toEqual([m.detail_ep_recheck_failed()]);
		expect(logs()).toHaveLength(1);
	});
});
