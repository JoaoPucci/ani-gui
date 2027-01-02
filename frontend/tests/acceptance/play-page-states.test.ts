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
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';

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
function joinedAcross(count = 10): ShowOffer {
	return {
		available: true,
		episode_count: count,
		extra_episodes: [],
		known_upto: count,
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
	opts: {
		kitsuUpto?: number;
		/** The catalogue's count, ten unless said. */
		count?: number;
		/** The show's check answers once this resolves. */
		answerGate?: Promise<void>;
		/** The settings answer once this resolves, in `mode`. */
		settings?: { gate: Promise<void>; mode: 'sub' | 'dub' };
	} = {}
) {
	let checked = false;
	const checks: boolean[] = [];
	const played: string[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await opts.settings?.gate;
			return HttpResponse.json<Config>(appConfig(opts.settings?.mode));
		}),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'A Holed Show', opts.count ?? 10),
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
			await opts.answerGate;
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
	restoreScroll?.();
	restoreScroll = null;
	delete (globalThis as { EventSource?: unknown }).EventSource;
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge;
	bridge = null;
});

const card = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);
const text = (n: number) => card(n)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
/** A held card says so in one word, its tooltip the whole sentence. */
const held = (n: number) =>
	text(n).includes(m.play_episode_held_short()) &&
	!text(n).includes(m.detail_ep_held_again()) &&
	card(n)?.title === m.detail_ep_held_tooltip();
const joinedOnFirstPage = () => card(5)?.getAttribute('data-joined') === '5–6';
const pagerNext = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episodes_pager_next_aria_label()}"]`
	);
const pagerPrevious = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episodes_pager_previous_aria_label()}"]`
	);
/** Submits the row's jump form for `n`. */
function jumpTo(n: number) {
	const jump = target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.play_episodes_jump_placeholder()}"]`
	)!;
	jump.value = String(n);
	jump.dispatchEvent(new Event('input', { bubbles: true }));
	jump.form!.requestSubmit();
}
/** The episodes whose card a spotlight scrolled to. */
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
		const scrolled = watchScrolls();
		app = mount(PlayRoute, { target });

		// The show's answer is in: five and six are one card.
		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(() => expect(joinedOnFirstPage()).toBe(true), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(
			() => expect(card(5)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 8000 }
		);
		await vi.waitFor(() => expect(scrolled).toContain('5'), { timeout: 8000 });
	});

	it("re-aims a jump made before the show's answer at the joined file's card once it lands", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let answer = () => {};
		useBackend(() => joinedAcross(), { answerGate: new Promise<void>((r) => (answer = r)) });
		const scrolled = watchScrolls();
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		// Jumped before the answer: six is its own card on page two.
		jumpTo(6);
		await vi.waitFor(() => expect(card(6)).not.toBeNull(), { timeout: 8000 });
		answer();
		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(scrolled).toContain('5'), { timeout: 8000 });
	});

	it("keeps following playback after the viewer pages back to the joined file's card", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		useBackend(() => joinedAcross());
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		pagerNext()!.click();
		await vi.waitFor(() => expect(card(7)).not.toBeNull(), { timeout: 8000 });
		pagerPrevious()!.click();
		await vi.waitFor(() => expect(card(5)).not.toBeNull(), { timeout: 8000 });
		// Back on the playing card's page: playback moving on is followed.
		setUrl(`/play/${KITSU_ID}`, { episode: '7' });
		await vi.waitFor(() => expect(card(7)?.classList.contains('ep-card-current')).toBe(true), {
			timeout: 8000
		});
	});

	it("leaves a viewer who paged away before the show's answer on their page", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		let answer = () => {};
		const { checks } = useBackend(() => joinedAcross(15), {
			kitsuUpto: 15,
			count: 15,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(6)).not.toBeNull(), { timeout: 8000 });
		pagerNext()!.click();
		await vi.waitFor(() => expect(card(11)).not.toBeNull(), { timeout: 8000 });
		answer();
		// The answer is in: what the row draws reads it.
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(0), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 300));
		expect(card(11)).not.toBeNull();
		expect(card(5)).toBeNull();
	});

	it("keeps the joined file's card on screen while the show's answer is asked again in another audio", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		let settle = () => {};
		const { checks } = useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		// Whether the row ever turned to six's own page.
		let left = false;
		const seen = new MutationObserver(() => {
			if (card(7) !== null) left = true;
		});
		seen.observe(target, { childList: true, subtree: true });
		const asked = checks.length;
		// The settings say dub: the show is asked again for it.
		settle();
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(asked), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 300));
		seen.disconnect();
		expect(left).toBe(false);
		expect(card(5)?.classList.contains('ep-card-current')).toBe(true);
	});

	it("leaves a viewer who paged on after a jump on their page when the show's answer lands", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let answer = () => {};
		const { checks } = useBackend(() => joinedAcross(15), {
			kitsuUpto: 15,
			count: 15,
			answerGate: new Promise<void>((r) => (answer = r))
		});
		const scrolled = watchScrolls();
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(() => expect(scrolled).toContain('6'), { timeout: 8000 });
		pagerNext()!.click();
		await vi.waitFor(() => expect(card(11)).not.toBeNull(), { timeout: 8000 });
		answer();
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(0), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 300));
		expect(card(11)).not.toBeNull();
		expect(card(5)).toBeNull();
		// The spotlight ended with the paging.
		expect(target.querySelector('li.ep-highlight')).toBeNull();
	});

	it("re-aims a jump whose spotlight ended before the show's answer landed", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let answer = () => {};
		useBackend(() => joinedAcross(), { answerGate: new Promise<void>((r) => (answer = r)) });
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(
			() => expect(card(6)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{
				timeout: 8000
			}
		);
		// The spotlight runs its course on six's own card.
		await vi.waitFor(() => expect(target.querySelector('li.ep-highlight')).toBeNull(), {
			timeout: 6000
		});
		answer();
		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
	});

	it("keeps a spotlit joined card on screen while the show's answer is asked again in another audio", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let settle = () => {};
		const { checks } = useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		const scrolled = watchScrolls();
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(joinedOnFirstPage()).toBe(true), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(() => expect(scrolled).toContain('5'), { timeout: 8000 });
		let left = false;
		const seen = new MutationObserver(() => {
			if (card(7) !== null) left = true;
		});
		seen.observe(target, { childList: true, subtree: true });
		const asked = checks.length;
		settle();
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(asked), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 300));
		seen.disconnect();
		expect(left).toBe(false);
	});

	it('marks the episode playing on its own card when the answer asked again in another audio fails', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		let settle = () => {};
		useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode === 'dub') return new HttpResponse(null, { status: 500 });
				return HttpResponse.json<ShowOffer>(joinedAcross());
			})
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		settle();
		// Nothing says six is joined any more: its own card plays.
		await vi.waitFor(() => expect(card(6)?.classList.contains('ep-card-current')).toBe(true), {
			timeout: 8000
		});
	});

	it('ends the spotlight of a second jump into the same joined file', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		useBackend(() => joinedAcross());
		const scrolled = watchScrolls();
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(joinedOnFirstPage()).toBe(true), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(() => expect(scrolled).toContain('5'), { timeout: 8000 });
		jumpTo(5);
		await vi.waitFor(() => expect(target.querySelector('li.ep-highlight')).toBeNull(), {
			timeout: 6000
		});
	});

	it('does not turn the row for an answer asked again in another audio after a jump', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let settle = () => {};
		const { checks } = useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		// The dub has no joined file.
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				checks.push(false);
				return HttpResponse.json<ShowOffer>(
					body.mode === 'dub' ? { ...joinedAcross(), joined: [], revision: 'd' } : joinedAcross()
				);
			})
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(joinedOnFirstPage()).toBe(true), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(
			() => expect(card(5)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 8000 }
		);
		const asked = checks.length;
		settle();
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(asked), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 500));
		expect(card(1)).not.toBeNull();
		expect(card(7)).toBeNull();
	});

	it("draws the joined file's card, marked playing, while the answer is asked again in another audio", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '6' });
		let settle = () => {};
		const { checks } = useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		// The dub's answer never comes.
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				checks.push(false);
				if (body.mode === 'dub') await new Promise(() => {});
				return HttpResponse.json<ShowOffer>(joinedAcross());
			})
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		const asked = checks.length;
		settle();
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(asked), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 300));
		expect(card(5)?.getAttribute('data-joined')).toBe('5–6');
		expect(card(5)?.classList.contains('ep-card-current')).toBe(true);
	});

	for (const when of ['before', 'after'] as const) {
		it(`re-aims a jump made ${when} the first answer when the reading behind it lands with the joined file`, async () => {
			launchWithSources();
			// The wait on the reading goes by POST here, not a stream.
			(globalThis as { EventSource?: unknown }).EventSource = class {
				addEventListener() {}
				close() {}
			};
			setUrl(`/play/${KITSU_ID}`, { episode: '1' });
			let answer = () => {};
			const answered = new Promise<void>((r) => (answer = r));
			let land = () => {};
			const landed = new Promise<void>((r) => (land = r));
			let waits = 0;
			useBackend(() => joinedAcross());
			let asked = 0;
			server.use(
				// The first answer goes out ahead of a reading, joining
				// nothing yet; the read once more has the joined file.
				http.post(`${API_BASE}/api/availability`, async () => {
					asked += 1;
					if (asked === 1) {
						await answered;
						return HttpResponse.json<ShowOffer>(
							{ ...joinedAcross(), joined: [], pending: true, revision: 'r0' },
							{ headers: { 'x-ani-gui-refill': '9' } }
						);
					}
					return HttpResponse.json<ShowOffer>(joinedAcross());
				}),
				http.post(`${API_BASE}/api/refills/wait`, async () => {
					waits += 1;
					await landed;
					return HttpResponse.json<RefillEnded[]>([{ ticket: 9, landed: true }]);
				}),
				http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
			);
			app = mount(PlayRoute, { target });

			await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
			if (when === 'before') {
				jumpTo(6);
				await vi.waitFor(() => expect(card(6)).not.toBeNull(), { timeout: 8000 });
				answer();
				await vi.waitFor(() => expect(waits).toBeGreaterThan(0), { timeout: 8000 });
			} else {
				answer();
				// The wait goes out only once the first answer is in.
				await vi.waitFor(() => expect(waits).toBeGreaterThan(0), { timeout: 8000 });
				jumpTo(6);
				await vi.waitFor(() => expect(card(6)).not.toBeNull(), { timeout: 8000 });
			}
			land();
			await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
				timeout: 8000
			});
			expect(card(6)).toBeNull();
		});
	}

	it('does not turn the row for a check again made while the reading behind a jump is out', async () => {
		launchWithSources();
		(globalThis as { EventSource?: unknown }).EventSource = class {
			addEventListener() {}
			close() {}
		};
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		useBackend(() => joinedAcross());
		let waits = 0;
		let bypassed = 0;
		const heldBack = {
			episode_count: 9,
			withheld: [{ from: 10, to: 10, reason: 'not_hosted_yet' as const }]
		};
		server.use(
			// The first answer joins nothing yet, ahead of a reading that
			// never lands; a check again's answer joins five and six.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				if (body.bypass_cache === true) {
					bypassed += 1;
					return HttpResponse.json<ShowOffer>({ ...joinedAcross(), ...heldBack });
				}
				return HttpResponse.json<ShowOffer>(
					{ ...joinedAcross(), ...heldBack, joined: [], pending: true, revision: 'r0' },
					{ headers: { 'x-ani-gui-refill': '9' } }
				);
			}),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				waits += 1;
				await new Promise(() => {});
				return HttpResponse.json<RefillEnded[]>([]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(() => expect(waits).toBe(1), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(() => expect(held(10)).toBe(true), { timeout: 8000 });
		card(10)!.click();
		await vi.waitFor(() => expect(bypassed).toBe(1), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 500));
		expect(card(10)).not.toBeNull();
		expect(card(1)).toBeNull();
	});

	it('does not turn the row for the settings naming the other audio while the reading behind a jump is out', async () => {
		launchWithSources();
		(globalThis as { EventSource?: unknown }).EventSource = class {
			addEventListener() {}
			close() {}
		};
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let settle = () => {};
		useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		let waits = 0;
		let dubAsked = 0;
		server.use(
			// The subtitles' answer joins the file, ahead of a reading that
			// never lands; the dub's joins nothing.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode === 'dub') {
					dubAsked += 1;
					return HttpResponse.json<ShowOffer>({ ...joinedAcross(), joined: [], revision: 'd' });
				}
				return HttpResponse.json<ShowOffer>(
					{ ...joinedAcross(), pending: true, revision: 'r0' },
					{ headers: { 'x-ani-gui-refill': '9' } }
				);
			}),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				waits += 1;
				await new Promise(() => {});
				return HttpResponse.json<RefillEnded[]>([]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(joinedOnFirstPage()).toBe(true), { timeout: 8000 });
		await vi.waitFor(() => expect(waits).toBe(1), { timeout: 8000 });
		jumpTo(6);
		settle();
		await vi.waitFor(() => expect(dubAsked).toBe(1), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 500));
		expect(card(1)).not.toBeNull();
		expect(card(7)).toBeNull();
	});

	it("draws another copy's episodes apart: the joins are the numbered copy's", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '5', copy: 'uncensored' });
		const { checks } = useBackend(() => joinedAcross());
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(5)).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(() => expect(checks.length).toBeGreaterThan(0), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 300));
		expect(card(5)?.getAttribute('data-joined')).toBeNull();
		pagerNext()!.click();
		await vi.waitFor(() => expect(card(6)).not.toBeNull(), { timeout: 8000 });
	});

	it("keeps a jump on the show's last joins while the audio the settings name is asked", async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let settle = () => {};
		useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		let dubAsked = 0;
		server.use(
			// The subtitles' answer joins five and six; the dub's never
			// answers.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode === 'dub') {
					dubAsked += 1;
					await new Promise(() => {});
				}
				return HttpResponse.json<ShowOffer>(joinedAcross());
			})
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(joinedOnFirstPage()).toBe(true), { timeout: 8000 });
		settle();
		await vi.waitFor(() => expect(dubAsked).toBe(1), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(
			() => expect(card(5)?.closest('li')?.classList.contains('ep-highlight')).toBe(true),
			{ timeout: 8000 }
		);
		await new Promise((r) => setTimeout(r, 500));
		expect(card(6)).toBeNull();
		expect(joinedOnFirstPage()).toBe(true);
	});

	it('carries a jump made before any answer to the answer for the audio the settings name', async () => {
		launchWithSources();
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		let settle = () => {};
		useBackend(() => joinedAcross(), {
			settings: { gate: new Promise<void>((r) => (settle = r)), mode: 'dub' }
		});
		server.use(
			// The subtitles are asked first and never answer; the dub,
			// asked once the settings say so, joins five and six.
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { mode?: string };
				if (body.mode !== 'dub') await new Promise(() => {});
				return HttpResponse.json<ShowOffer>(joinedAcross());
			})
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(card(1)).not.toBeNull(), { timeout: 8000 });
		jumpTo(6);
		await vi.waitFor(() => expect(card(6)).not.toBeNull(), { timeout: 8000 });
		settle();
		await vi.waitFor(() => expect(card(5)?.getAttribute('data-joined')).toBe('5–6'), {
			timeout: 8000
		});
		expect(card(6)).toBeNull();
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
