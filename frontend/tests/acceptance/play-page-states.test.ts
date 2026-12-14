// Acceptance: the player's row of episodes, and its Previous, say what
// the video sources found as the show's page does.
//
// With the switch on, one to four play, five is a hole nobody has,
// six to ten play past it, and the file at one holds episodes one and
// two. The row draws one card "1–2" for the file and none for 2, five
// as an episode that cannot be played right now, with "Check again"
// written on it, and six to ten as episodes that play. Previous from
// six goes to five as its card would: it checks again, and plays five
// when it is back. With the switch off the row reads the released
// answer: past the count is "Not listed yet".

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { setParams, setUrl, page } from './page-state.svelte';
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

import PlayRoute from './PlayRoute.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';

const KITSU_ID = '4013';

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The window launched with the video sources on. */
function launchWithSources(): void {
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
}

/** The catalogue's episodes, to `upto`. */
function episodes(upto = 10): KitsuEpisode[] {
	return Array.from({ length: upto }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		thumbnail: null,
		synopsis: null,
		season_number: null,
		relative_number: i + 1,
		length: 24,
		airdate: null
	}));
}

/** The sources' offer: five a hole, or back once checked. */
function offer(fiveBack: boolean): ShowOffer {
	return {
		available: true,
		episode_count: fiveBack ? 10 : 4,
		extra_episodes: [],
		known_upto: 10,
		also_playable: fiveBack ? [] : [{ from: 6, to: 10 }],
		withheld: fiveBack ? [] : [{ from: 5, to: 5, reason: 'not_hosted_yet' }],
		joined: [{ first: 1, last: 2, secs: 2866 }],
		pending: false,
		revision: fiveBack ? 'r10' : 'r4'
	};
}

/** Every episode plays, five and six from one file: a file across the
 *  row's pages of five. */
function joinedAcross(): ShowOffer {
	return {
		available: true,
		episode_count: 10,
		extra_episodes: [],
		known_upto: 10,
		also_playable: [],
		withheld: [],
		joined: [{ first: 5, last: 6, secs: 2866 }],
		pending: false,
		revision: 'r10'
	};
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

/** A backend answering every check with `answer(checked)`; the plays it
 *  was asked for are recorded. */
function useBackend(
	answer: (checked: boolean) => ShowOffer | AvailabilityResponse,
	opts: { kitsuUpto?: number } = {}
) {
	let checked = false;
	const checks: boolean[] = [];
	const played: string[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'A Holed Show', 10),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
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
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { bypass_cache?: boolean };
			if (body.bypass_cache === true) checked = true;
			checks.push(body.bypass_cache === true);
			return HttpResponse.json<ShowOffer | AvailabilityResponse>(answer(checked));
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string; prefetch?: boolean };
			if (!body.prefetch) played.push(body.episode ?? '');
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${body.episode}`,
					media_url: `${API_BASE}/s/session-${body.episode}/master.m3u8`,
					media_kind: 'hls'
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { checks, played };
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge;
	bridge = null;
});

const card = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);
const text = (n: number) => card(n)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const held = (n: number) =>
	text(n).includes(m.detail_ep_held()) && text(n).includes(m.detail_ep_held_again());
const previous = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episode_nav_previous_aria_label()}"]`
	);

describe("the player's row, with the video sources on", () => {
	it('draws the joined file as one card, and a hole as an episode that cannot be played right now', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '3' });
		useBackend(() => offer(false));
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(held(5)).toBe(true), { timeout: 8000 });
		await vi.waitFor(() => expect(card(2)).toBeNull(), { timeout: 5000 });
		expect(card(1)?.getAttribute('data-joined')).toBe('1–2');
		expect(text(1)).toContain(m.play_episode_card_num({ episode: '1–2' }));
		expect(card(5)?.getAttribute('title')).toBe(m.detail_ep_held_tooltip());
		expect(held(4)).toBe(false);
	});

	it('draws the run past a gap where the catalogue lists no record of it', async () => {
		launchWithSources();
		// Six plays past the gap: its row is six to ten.
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		useBackend(() => offer(false), { kitsuUpto: 4 });
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(7)).not.toBeNull(), { timeout: 8000 });
		for (const n of [6, 7, 10]) expect(held(n), `episode ${n}`).toBe(false);
	});

	it("marks the joined file's card as playing while its later episode plays", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '2' });
		useBackend(() => offer(false));
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)?.getAttribute('data-joined')).toBe('1–2'), {
			timeout: 8000
		});
		expect(card(1)?.classList.contains('ep-card-current')).toBe(true);
		expect(card(2)).toBeNull();
	});

	it("opens the row on the joined file's card when the file's later episode plays across a page", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		useBackend(() => joinedAcross());
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		expect(card(5)?.classList.contains('ep-card-current')).toBe(true);
	});

	it("spotlights the joined file's card for a jump to its later episode, on the file's page", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		useBackend(() => joinedAcross());
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		const jump = target.querySelector<HTMLInputElement>(
			`input[aria-label="${m.play_episodes_jump_placeholder()}"]`
		)!;
		jump.value = '6';
		jump.dispatchEvent(new Event('input', { bubbles: true }));
		jump.form!.requestSubmit();
		await vi.waitFor(
			() => expect(card(5)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 8000 }
		);
	});

	it('takes Previous onto a hole as its card would: checks again, and plays it when it is back', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		const { checks, played } = useBackend((checked) => offer(checked));
		app = mount(PlayRoute, { target });

		// Six plays past the gap: it is not held, and Previous is open.
		await vi.waitFor(() => expect(previous()?.disabled).toBe(false), { timeout: 8000 });
		expect(held(6)).toBe(false);
		previous()!.click();
		await vi.waitFor(() => expect(played).toContain('5'), { timeout: 5000 });
		// It was checked again before it played.
		expect(checks).toContain(true);
	});

	it('says the hole still cannot be played when Previous finds it still held', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		useBackend(() => offer(false));
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(previous()?.disabled).toBe(false), { timeout: 8000 });
		previous()!.click();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.detail_ep_held_still({ episode: '5' })
				),
			{ timeout: 5000 }
		);
	});
});

describe("the player's row, with the video sources off", () => {
	it('draws past the count as not listed yet, and every episode its own card', async () => {
		setUrl(`/play/${KITSU_ID}`, { episode: '3' });
		useBackend(() =>
			availabilityAnswer({
				available: true,
				episode_count: 4,
				extra_episodes: [],
				episode_count_approximate: false
			})
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(text(5)).toContain(m.detail_ep_not_listed()), {
			timeout: 8000
		});
		expect(held(5)).toBe(false);
		expect(card(2)).not.toBeNull();
		expect(card(1)?.hasAttribute('data-joined')).toBe(false);
	});
});
