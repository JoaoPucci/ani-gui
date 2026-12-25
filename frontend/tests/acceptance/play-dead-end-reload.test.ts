// Acceptance: the player offers Reload only where a reload can work.
//
// Reload re-resolves the episode on screen through the switch every
// play path on the player uses, and that switch refuses a show the
// provider no longer lists in the chosen audio, an episode the
// schedule calls unaired, and one past the provider's playable count.
// A Reload on any of those is a button that can never succeed: the
// overlay instead says why, in the words the rest of the app uses for
// that state, and links back to the show's page, where the audio
// switch is. A failure the switch would take keeps its Reload.
//
// The stream is an mp4 session — happy-dom has no MediaSource — and
// the failure is simulated the way Chromium reports it: a MediaError
// code on the element plus an `error` event.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { afterRead, watchPageFetches, type PageFetch } from './page-fetches';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { applyChoice } from '../../src/lib/versions/version-choice';
import type { VersionInfo } from '../../src/lib/api';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// The evictions the page asks for, counted as it calls for them: a
// recovery calls for its eviction in the turn it starts, before the
// request is on its way.
const asked = vi.hoisted(() => ({ evictions: 0 }));
vi.mock('$lib/api', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/api')>();
	const evictPlayCache: typeof real.evictPlayCache = (args) => {
		asked.evictions += 1;
		return real.evictPlayCache(args);
	};
	return { ...real, evictPlayCache };
});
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
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Delisted Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	asked.evictions = 0;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

type CacheAnswer = {
	cached: Record<string, boolean>;
	playable_episode_counts: Record<string, number>;
};
const NOTHING_CACHED: CacheAnswer = { cached: {}, playable_episode_counts: {} };

interface Scenario {
	mode?: 'sub' | 'dub';
	/** The provider's answer for the chosen audio. */
	availability: {
		available: boolean;
		episode_count: number | null;
		versions?: VersionInfo[];
		extra_episodes?: string[];
	};
	/** The cache's answer for the other audio. */
	other?: CacheAnswer;
	/** The schedule's aired count; `null` for a finished show. */
	aired?: number | null;
	/** Holds the schedule's answer until it settles. */
	airingHeld?: Promise<void>;
	/** The case clicks a Reload that goes through: its fresh resolve,
	 *  and the warms the fresh session starts, are answered with a
	 *  session. Without it, any play is a request the scenario did not
	 *  describe, and fails it. */
	reloadResolves?: boolean;
}

interface Seen {
	evictions: number;
	resolves: number;
}

function useHandlers(s: Scenario): Seen {
	const seen: Seen = { evictions: 0, resolves: 0 };
	const mode = s.mode ?? 'sub';
	const airing = s.aired ?? null;
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig(mode))),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				status: airing === null ? 'finished' : 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, async () => {
			await s.airingHeld;
			return HttpResponse.json<AiringStatus>(
				airing === null
					? null
					: { aired: airing, next_episode: airing + 1, next_airing_at: null, upcoming: [] }
			);
		}),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ extra_episodes: [], ...s.availability })
			)
		),
		http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
			const body = (await request.json()) as { mode: string };
			return HttpResponse.json<AvailabilityBatchResponse>(
				body.mode === mode ? NOTHING_CACHED : (s.other ?? NOTHING_CACHED)
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => {
			seen.evictions += 1;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	if (s.reloadResolves) {
		server.use(
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				// The fresh session warms its neighbours too; those are
				// answered, and only the resolve the Reload asked for counts.
				const body = (await request.json()) as { prefetch?: boolean };
				if (!body.prefetch) seen.resolves += 1;
				return HttpResponse.json<CreateSessionResponse>(
					sessionAnswer({
						session_id: 'session-2',
						media_url: `${API_BASE}/s/session-2/file.mp4`,
						media_kind: 'mp4'
					})
				);
			})
		);
	}
	return seen;
}

const isLookup = (r: PageFetch) => r.path === '/api/availability';

/** The page has read the provider's answer about the show, and has
 *  written it back: the write follows the read in memory, so one turn
 *  carries it there. */
async function availabilityApplied(read: PageFetch[]) {
	await until(() => read.some(isLookup), 'the availability answer to be read');
	await afterRead();
}

/** Mount on episode `episode`'s session, wait for what the page learns
 *  about the show, then fail the stream with MediaError `code`. */
async function failStream(episode: number, code: number, query: Record<string, string> = {}) {
	const { read } = watchPageFetches();
	setUrl(`/play/${KITSU_ID}`, {
		session: 'session-1',
		episode: String(episode),
		kind: 'mp4',
		...query
	});
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	await availabilityApplied(read);
	const video = playerVideo();
	Object.defineProperty(video, 'error', { value: { code }, configurable: true });
	video.dispatchEvent(new Event('error'));
	await until(() => target.querySelector('.player-error') !== null, 'the error overlay');
}

const overlay = () => target.querySelector('.player-error');
const reloadButton = () => overlay()?.querySelector('button.player-error-reload') ?? null;
const body = () => overlay()?.querySelector('.player-error-body')?.textContent?.trim() ?? null;
const backLink = () =>
	overlay()?.querySelector<HTMLAnchorElement>(`a[href$="/anime/${KITSU_ID}"]`) ?? null;

/** The overlay settles on what the cache says about the other audio,
 *  so the body is read once it has had the chance to. */
async function bodyBecomes(expected: string) {
	await until(() => body() === expected, `the overlay body "${expected}"`);
}

function expectDeadEnd() {
	expect(reloadButton()).toBeNull();
	expect(backLink()?.textContent?.trim()).toBe(m.play_error_stream_back_to_show());
}

const DECODE = 3;
const NETWORK = 2;

describe('play route — the player-error overlay offers Reload only where it can work', () => {
	it('a show the provider no longer lists: the catalogue notice, no Reload', async () => {
		useHandlers({ availability: { available: false, episode_count: null } });
		await failStream(1, DECODE);
		await bodyBecomes(m.detail_unavailable_message());
		expectDeadEnd();
	});

	it("a guessed card's session goes back to the show page with the card's row", async () => {
		// The show page a guessed card leads to can say what history
		// title it was matched from; the way back from a dead end is one
		// of the links up to it.
		const ROW = 'listing:finished-show-7';
		useHandlers({ availability: { available: false, episode_count: null } });
		await failStream(1, DECODE, { guess: '1', row: ROW });
		await bodyBecomes(m.detail_unavailable_message());
		const back = overlay()?.querySelector<HTMLAnchorElement>('a.player-error-action');
		expect(back?.getAttribute('href')).toBe(
			`/anime/${KITSU_ID}?guessed=${encodeURIComponent(ROW)}`
		);
	});

	it('a show delisted in dub that the cache has subtitled names the other audio', async () => {
		useHandlers({
			mode: 'dub',
			availability: { available: false, episode_count: null },
			other: { cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 12 } }
		});
		await failStream(1, DECODE);
		await bodyBecomes(m.play_error_stream_unavailable_in_dub());
		expectDeadEnd();
	});

	it('a show delisted in sub that the cache has dubbed names the other audio', async () => {
		useHandlers({
			mode: 'sub',
			availability: { available: false, episode_count: null },
			other: { cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 12 } }
		});
		await failStream(1, DECODE);
		await bodyBecomes(m.play_error_stream_unavailable_in_sub());
		expectDeadEnd();
	});

	it('an episode past the playable count: the episode verdict, no Reload', async () => {
		useHandlers({ availability: { available: true, episode_count: 8 } });
		await failStream(10, DECODE);
		await bodyBecomes(m.play_play_failure_episode_unavailable());
		expectDeadEnd();
	});

	it('past the count, with the other audio cached as covering it, suggests that audio', async () => {
		useHandlers({
			availability: { available: true, episode_count: 8 },
			other: { cached: { [KITSU_ID]: true }, playable_episode_counts: { [KITSU_ID]: 12 } }
		});
		await failStream(10, DECODE);
		await bodyBecomes(m.play_play_failure_episode_unavailable_try_other_audio());
		expectDeadEnd();
	});

	it('an episode the schedule calls unaired: says so, no Reload', async () => {
		useHandlers({ availability: { available: true, episode_count: 12 }, aired: 5 });
		await failStream(7, DECODE);
		await bodyBecomes(m.detail_ep_unaired_tooltip());
		expectDeadEnd();
	});

	it("a subtitled session keeps its Reload where only the show's dub is delisted", async () => {
		// The play fell back to the subtitles for an episode with no dub
		// (`audio=sub`); the dub is still the show's choice, and the
		// provider no longer lists the show in it. That says nothing of
		// the subtitles the episode on screen plays in.
		const seen = useHandlers({
			mode: 'dub',
			availability: { available: false, episode_count: null },
			reloadResolves: true
		});
		await failStream(1, DECODE, { audio: 'sub' });
		await until(() => reloadButton() !== null, 'the Reload');
		expect(body()).not.toBe(m.detail_unavailable_message());
		// And the Reload goes through: the switch asks in the subtitles,
		// which nothing refuses.
		(reloadButton() as HTMLButtonElement).click();
		await until(() => seen.resolves === 1, 'the Reload to resolve the episode again');
	});

	it("a subtitled session keeps its Reload where the episode is past the dub's count", async () => {
		useHandlers({ mode: 'dub', availability: { available: true, episode_count: 8 } });
		await failStream(10, DECODE, { audio: 'sub' });
		await until(() => reloadButton() !== null, 'the Reload');
	});

	it('a subtitled session of a show delisted in sub is a dead end', async () => {
		// The show's audio is the subtitles here, so the answer is about
		// the audio on screen.
		useHandlers({ mode: 'sub', availability: { available: false, episode_count: null } });
		await failStream(1, DECODE, { audio: 'sub' });
		await bodyBecomes(m.detail_unavailable_message());
		expectDeadEnd();
	});

	it('a network failure on a delisted show is not sent on a recovery that cannot land', async () => {
		const seen = useHandlers({ availability: { available: false, episode_count: null } });
		const toastsBefore = toastStore.items.length;
		await failStream(1, NETWORK);
		await bodyBecomes(m.detail_unavailable_message());
		expectDeadEnd();
		// No eviction and no "recovering" notice: the recovery would end
		// in the switch refusing the episode.
		expect(seen.evictions).toBe(0);
		expect(toastStore.items.length).toBe(toastsBefore);
	});

	it('a network failure while the schedule is out waits for it, with a Reload', async () => {
		// The switch holds while the airing lookup is out, so a
		// recovery started then is declined and leaves a blank frame.
		// The lookup settles, so this is no dead end: the error stays up
		// with a Reload that works once it has.
		let settle = () => {};
		const airingHeld = new Promise<void>((r) => (settle = r));
		const seen = useHandlers({
			availability: { available: true, episode_count: 12 },
			aired: 12,
			airingHeld,
			reloadResolves: true
		});
		const toastsBefore = toastStore.items.length;
		await failStream(1, NETWORK);
		expect(seen.evictions).toBe(0);
		expect(toastStore.items.length).toBe(toastsBefore);
		expect(reloadButton()?.textContent?.trim()).toBe(m.play_error_stream_reload());
		// A Reload clicked while the lookup is out would be declined in
		// the same way: it does nothing, and the overlay stays. A
		// recovery the click started would have called for its eviction,
		// and taken the overlay down, before the click returned.
		(reloadButton() as HTMLButtonElement).click();
		expect(asked.evictions, 'no eviction is asked for').toBe(0);
		flushSync();
		expect(reloadButton()).not.toBeNull();
		// Once the lookup lands, the Reload goes through.
		settle();
		await until(() => !(reloadButton() as HTMLButtonElement | null)?.disabled, 'Reload enabled');
		(reloadButton() as HTMLButtonElement).click();
		await until(() => seen.evictions === 1, 'the Reload recovery');
		await until(() => seen.resolves === 1, "the Reload's fresh resolve");
	});

	it('a failure on an episode the switch would take keeps its Reload', async () => {
		useHandlers({ availability: { available: true, episode_count: 12 } });
		await failStream(1, DECODE);
		expect(reloadButton()?.textContent?.trim()).toBe(m.play_error_stream_reload());
		expect(body()).toBe(m.play_error_stream_body());
	});

	it('a chosen version without the audio is no dead end while another version carries it', async () => {
		// The availability answer is the show's in the chosen audio,
		// whichever version carries it, and a play whose version lacks
		// the audio plays it from the version that does. So the version
		// being played lacking it leaves the play reachable: the Reload
		// stays, and it goes through.
		applyChoice(KITSU_ID, 'standard');
		const seen = useHandlers({
			availability: {
				available: true,
				episode_count: 12,
				versions: [
					{ kind: 'uncensored', show_key: 'show-uncensored-1', has_mode: true },
					{ kind: 'standard', show_key: 'show-2', has_mode: false }
				]
			},
			reloadResolves: true
		});
		await failStream(1, DECODE);
		expect(reloadButton()?.textContent?.trim()).toBe(m.play_error_stream_reload());
		expect(body()).toBe(m.play_error_stream_body());
		(reloadButton() as HTMLButtonElement).click();
		await until(() => seen.evictions === 1, 'the Reload recovery');
		await until(() => seen.resolves === 1, "the Reload's fresh resolve");
	});

	it('a show no version carries in the audio is a dead end whichever version was chosen', async () => {
		// An absence is answered only once every version answered it, and
		// it names no versions: the version remembered for the show has
		// nothing to set it apart.
		applyChoice(KITSU_ID, 'standard');
		useHandlers({
			availability: { available: false, episode_count: null, versions: [] }
		});
		await failStream(1, DECODE);
		await bodyBecomes(m.detail_unavailable_message());
		expectDeadEnd();
	});

	it('a dead end learned while a recovery evicts brings the failure back with no Reload', async () => {
		// The network failure lands before the page has heard whether the
		// provider lists the show, so the automatic recovery starts. The
		// answer, delisted, lands while its eviction is out: the switch
		// the recovery hands to declines, and the failure comes back
		// naming the dead end rather than offering a Reload that would
		// decline again.
		let answerListing = () => {};
		const listingHeld = new Promise<void>((r) => (answerListing = r));
		let releaseEvict = () => {};
		const evictHeld = new Promise<void>((r) => (releaseEvict = r));
		const seen = useHandlers({ availability: { available: false, episode_count: null } });
		server.use(
			http.post(`${API_BASE}/api/availability`, async () => {
				await listingHeld;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: false,
						episode_count: null,
						extra_episodes: []
					})
				);
			}),
			http.post(`${API_BASE}/api/play/cache/evict`, async () => {
				seen.evictions += 1;
				await evictHeld;
				return new HttpResponse(null, { status: 204 });
			})
		);
		const { read } = watchPageFetches();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: NETWORK }, configurable: true });
		video.dispatchEvent(new Event('error'));
		await until(() => seen.evictions === 1, "the recovery's eviction");

		// The dead end is learned while the eviction is out: the page has
		// written the answer back before the eviction answers.
		answerListing();
		await availabilityApplied(read);
		releaseEvict();

		await bodyBecomes(m.detail_unavailable_message());
		// No play is described here: a resolve sent anyway fails the
		// scenario through the acceptance guard.
		expectDeadEnd();
	});
});

// The switch every step goes through refuses an episode no play can
// reach: any episode of a show the provider no longer lists in the
// chosen audio, as the episode tiles show, and one past the playable
// count. Previous and Next say so too, rather than staying enabled for
// a press that goes nowhere, and their keys go by the same answer. The
// keys' half here only checks nothing starts, which the switch's own
// refusal already ensured: what a refused key used to do on top of that
// is held in play-handoff-stops.test.ts.
describe('play route — Previous and Next toward an episode no play can reach', () => {
	const stepButton = (label: string) =>
		target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
	const press = (key: string) =>
		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
		);

	it('are disabled, and their keys start nothing', async () => {
		useHandlers({ availability: { available: false, episode_count: null } });
		const { read } = watchPageFetches();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '2', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await availabilityApplied(read);

		const previous = stepButton(m.play_episode_nav_previous_aria_label());
		const next = stepButton(m.play_episode_nav_next_aria_label());
		expect(previous?.disabled).toBe(true);
		expect(next?.disabled).toBe(true);

		press('p');
		press('n');
		await new Promise((r) => setTimeout(r, 30));
		// No switch: no play is described here, and a resolve sent anyway
		// fails the scenario through the acceptance guard.
		expect(target.querySelector('section.player-frame.player-busy')).toBeNull();
	});

	it('past the playable count, Previous is disabled when its episode is past it too', async () => {
		useHandlers({ availability: { available: true, episode_count: 7 } });
		const { read } = watchPageFetches();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '10', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await availabilityApplied(read);

		// Episode 9 is past the count of 7, as the one on screen is.
		expect(stepButton(m.play_episode_nav_previous_aria_label())?.disabled).toBe(true);
		expect(stepButton(m.play_episode_nav_next_aria_label())?.disabled).toBe(true);
	});

	it('past the playable count, Next is disabled toward a listed extra past it too', async () => {
		// Next's range lets a listed extra through whatever the count:
		// from 8.2, the next is its sibling 8.5, which the switch refuses
		// as past the count of 7.
		useHandlers({
			availability: { available: true, episode_count: 7, extra_episodes: ['8.2', '8.5'] }
		});
		const { read } = watchPageFetches();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '8.2', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await availabilityApplied(read);

		const next = stepButton(m.play_episode_nav_next_aria_label());
		expect(next?.textContent).toContain('8.5');
		expect(next?.disabled).toBe(true);
	});

	it('past the playable count, Previous stays enabled when its episode is within it', async () => {
		useHandlers({ availability: { available: true, episode_count: 7 } });
		const { read } = watchPageFetches();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '8', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await availabilityApplied(read);

		expect(stepButton(m.play_episode_nav_previous_aria_label())?.disabled).toBe(false);
	});
});
