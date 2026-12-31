// Acceptance: a Continue Watching card lands on its artwork once.
//
// A card's artwork comes from two answers that arrive apart: the row's
// Kitsu match (the show's poster), then the episode details (the
// episode's thumbnail). The card is a skeleton until its final
// artwork is known — the thumbnail, the poster once the details have
// settled without one or have taken too long, or the two-letter
// placeholder — and then keeps it. The image itself is shown only once
// it has loaded and decoded. A return to Home draws a card it has
// already settled in its final look straight away.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers } from './home-handlers';
import { afterRead, watchPageFetches } from './page-fetches';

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
import { EPISODE_WAIT_CAP_MS, EPISODE_WAIT_CEILING_MS } from '../../src/lib/history/card-look';
import { sessionLooks } from '../../src/lib/history/look-book';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { errorAnswer } from '../answers';
import { m } from '../../src/lib/paraglide/messages';
import { savePosition } from '../../src/lib/play/watch-position';

import type { HistoryNumber, KitsuAnimeRef, KitsuEpisode } from '../../src/lib/api';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { fakeSteps } from '../../src/test/steps-fake';
const POSTER = 'https://media.kitsu.app/anime/1/poster/medium.jpg';
const THUMB = 'https://media.kitsu.app/episodes/4/thumb.jpg';

function show(id: string, title: string, poster: string | null = POSTER): KitsuAnimeRef {
	return {
		id,
		canonical_title: title,
		titles: {},
		abbreviated_titles: [],
		slug: title.toLowerCase().replace(/\s+/g, '-'),
		synopsis: null,
		poster_image: poster
			? { tiny: null, small: null, medium: poster, large: null, original: null }
			: null,
		cover_image: null,
		episode_count: 26,
		status: 'finished',
		subtype: 'TV',
		start_date: '2019-01-01',
		average_rating: null,
		end_date: null,
		age_rating: null,
		popularity_rank: null
	};
}

function episode(number: number, thumb: string | null): KitsuEpisode {
	return {
		id: `ep-${number}`,
		canonical_title: `Episode title ${number}`,
		season_number: 1,
		number,
		relative_number: number,
		length: 24,
		synopsis: null,
		airdate: null,
		thumbnail: thumb ? { original: thumb } : null
	};
}

/** A response the scenario answers when it chooses. */
function held<T>() {
	let release: (v: T) => void = () => {};
	const answer = new Promise<T>((r) => (release = r));
	return { answer, release };
}

const ROW = { ep_no: '3', id: 'allanime-1', title: 'Cowboy Bebop' };
const OTHER = { ep_no: '1', id: 'allanime-2', title: 'Trigun' };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	sessionLooks.clear();
	window.localStorage.clear();
	fetches = watchPageFetches();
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
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.innerHTML.slice(0, 4000)}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cell = (id = ROW.id) => target.querySelector<HTMLElement>(`[data-entry-id="${id}"]`);
const artwork = (id = ROW.id) => cell(id)?.querySelector<HTMLElement>('.resume-poster') ?? null;
const look = (id = ROW.id) => artwork(id)?.dataset.look ?? null;
const image = (id = ROW.id) => artwork(id)?.querySelector('img') ?? null;
const imageSource = (id = ROW.id) => {
	const src = image(id)?.getAttribute('src');
	return src ? new URL(src).searchParams.get('url') : null;
};
const resumeButton = (id = ROW.id) =>
	cell(id)?.querySelector<HTMLButtonElement>('button.resume-card') ?? null;

/** What a card shows at a glance: its look, its picture and its text. */
const appearance = (id = ROW.id) => {
	const l = look(id);
	if (!l) return null;
	const text = cell(id)?.querySelector('.resume-body')?.textContent?.replace(/\s+/g, ' ').trim();
	return `${l} | ${imageSource(id) ?? '-'} | ${text ?? ''}`.trim();
};

/** Every appearance a card has been seen in, in order, from the moment it drew. */
function watchLooks(id = ROW.id) {
	const seen: string[] = [];
	const record = () => {
		const a = appearance(id);
		if (a && seen[seen.length - 1] !== a) seen.push(a);
	};
	record();
	const observer = new MutationObserver(record);
	observer.observe(target, { subtree: true, childList: true, attributes: true });
	return {
		seen,
		stop: () => {
			record();
			observer.disconnect();
		}
	};
}

/** The handlers for one row whose search hit and episode page the scenario controls. */
function rowHandlers(
	opts: {
		rows?: (typeof ROW)[];
		search?: () => Promise<KitsuAnimeRef[] | null> | KitsuAnimeRef[] | null;
		episodes?: () => Promise<KitsuEpisode[]> | KitsuEpisode[];
		/** The row's number as read again after its match. */
		number?: () => Promise<{ ep_no: string }>;
	} = {}
) {
	const number = opts.number;
	return homeHandlers({ history: opts.rows ?? [ROW] }, [
		http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
			const body = (await request.json()) as { query?: string };
			const hit = await (opts.search?.() ?? null);
			if (hit) return HttpResponse.json<KitsuAnimeRef[]>(hit);
			return HttpResponse.json<KitsuAnimeRef[]>(
				body.query?.includes('Trigun') ? [show('2', 'Trigun')] : [show('1', 'Cowboy Bebop')]
			);
		}),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async () =>
			HttpResponse.json<KitsuEpisode[]>(await (opts.episodes?.() ?? [episode(4, THUMB)]))
		),
		...(number
			? [
					http.get(`${API_BASE}/api/history/:id/number`, async () =>
						HttpResponse.json<HistoryNumber | null>(await number())
					)
				]
			: [])
	]);
}

describe('Continue Watching card artwork', () => {
	it('is a skeleton, and not clickable, while the row is being matched', async () => {
		const search = held<KitsuAnimeRef[] | null>();
		server.use(...rowHandlers({ search: () => search.answer }));
		app = mount(HomePage, { target });
		await until(() => cell() !== null, 'the card');
		expect(look()).toBe('pending');
		expect(resumeButton()).toBeNull();
		expect(target.textContent).not.toContain('CO');
		// The name lands with the artwork, not ahead of it: the row's
		// own title is not always the one the card settles on.
		expect(cell()?.querySelector('.resume-show')?.textContent?.trim()).toBe('');
		search.release([show('1', 'Cowboy Bebop')]);
		await until(() => resumeButton() !== null, 'the card to become clickable');
	});

	it('is clickable once matched while it waits for the episode, then lands on the thumbnail once', async () => {
		const episodes = held<KitsuEpisode[]>();
		server.use(...rowHandlers({ episodes: () => episodes.answer }));
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		const looks = watchLooks();
		expect(look()).toBe('pending');
		expect(image()).toBeNull();
		expect(resumeButton()?.disabled).toBe(false);

		episodes.release([episode(4, THUMB)]);
		await until(() => look() === 'image', 'the card to settle');
		expect(imageSource()).toBe(THUMB);
		// Held over the skeleton until it has decoded.
		expect(image()?.dataset.revealed).toBeUndefined();
		image()?.dispatchEvent(new Event('load'));
		await until(() => image()?.dataset.revealed === 'fade', 'the thumbnail to be shown');
		expect(cell()?.textContent).toContain('Episode title 4');
		looks.stop();
		expect(looks.seen).toEqual([
			'pending | - |',
			`image | ${THUMB} | Cowboy Bebop Episode title 4`
		]);
	});

	it('waits most of a second for the episode details, so a slow first lookup still lands on its thumbnail', async () => {
		// A cold lookup on the first launch of the day (Kitsu's page and
		// AniList's stills both asked) takes well past half a second.
		const episodes = held<KitsuEpisode[]>();
		server.use(...rowHandlers({ episodes: () => episodes.answer }));
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		const looks = watchLooks();
		// Past the old 400 ms wait, well inside the 1000 ms one.
		await sleep(600);
		expect(look()).toBe('pending');
		episodes.release([episode(4, THUMB)]);
		await until(() => look() === 'image', 'the card to settle');
		expect(imageSource()).toBe(THUMB);
		looks.stop();
		expect(looks.seen).toEqual([
			'pending | - |',
			`image | ${THUMB} | Cowboy Bebop Episode title 4`
		]);
	});

	it('settles on the poster when the episode details are slow, and keeps it when they land', async () => {
		const episodes = held<KitsuEpisode[]>();
		server.use(...rowHandlers({ episodes: () => episodes.answer }));
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		expect(look()).toBe('pending');
		await until(() => look() === 'image', 'the wait to run out', EPISODE_WAIT_CAP_MS + 2000);
		expect(imageSource()).toBe(POSTER);

		const readBefore = fetches.read.length;
		episodes.release([episode(4, THUMB)]);
		await until(() => cell()?.textContent?.includes('Episode title 4') === true, 'the details');
		// The page has read the episode page it held, and drawn what
		// that answer set off.
		await until(
			() => fetches.read.slice(readBefore).some((f) => f.path.startsWith('/api/kitsu/episodes/')),
			'the episode page to be read'
		);
		await afterRead();
		expect(imageSource()).toBe(POSTER);
	});

	it('settles on the poster when the episode has no thumbnail', async () => {
		server.use(...rowHandlers({ episodes: () => [episode(4, null)] }));
		app = mount(HomePage, { target });
		await until(() => look() === 'image', 'the card to settle');
		expect(imageSource()).toBe(POSTER);
	});

	it('settles on the poster when the episode details come back empty', async () => {
		server.use(...rowHandlers({ episodes: () => [] }));
		app = mount(HomePage, { target });
		await until(() => look() === 'image', 'the card to settle');
		expect(imageSource()).toBe(POSTER);
		expect(cell()?.textContent).toContain('Episode 4');
	});

	it('settles on the two-letter placeholder when there is no picture at all', async () => {
		server.use(
			...rowHandlers({ search: () => [show('1', 'Cowboy Bebop', null)], episodes: () => [] })
		);
		app = mount(HomePage, { target });
		await until(() => look() === 'placeholder', 'the card to settle');
		expect(artwork()?.textContent).toContain('CO');
	});

	it('settles on the placeholder when the row matches nothing', async () => {
		server.use(...rowHandlers({ search: () => [] }));
		app = mount(HomePage, { target });
		await until(() => look() === 'placeholder', 'the unmatched card');
		expect(cell()?.querySelector('a.resume-card')).not.toBeNull();
	});

	it('falls back to the poster, then the placeholder, when the artwork fails to load', async () => {
		server.use(...rowHandlers());
		app = mount(HomePage, { target });
		await until(() => imageSource() === THUMB, 'the thumbnail');
		image()?.dispatchEvent(new Event('error'));
		await until(() => imageSource() === POSTER, 'the poster');
		image()?.dispatchEvent(new Event('error'));
		await until(() => look() === 'placeholder', 'the placeholder');
	});

	it('takes a held-back still over the poster it shows, in the same image', async () => {
		// The episode's still was held back by AniList's pacing: its
		// page comes back without one and a refill ticket, and the still
		// lands when the ticket does.
		const TICKET = 41;
		let land: () => void = () => {};
		const landed = new Promise<void>((r) => (land = r));
		let hasLanded = false;
		void landed.then(() => (hasLanded = true));
		server.use(
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(
					[episode(4, hasLanded ? THUMB : null)],
					hasLanded ? undefined : { headers: { 'x-ani-gui-refill': String(TICKET) } }
				)
			),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 })),
			...rowHandlers()
		);
		app = mount(HomePage, { target });
		await until(() => imageSource() === POSTER, 'the card to settle on the poster');
		const shown = image();
		shown?.dispatchEvent(new Event('load'));
		await until(() => shown?.dataset.revealed === 'fade', 'the poster to be shown');
		const looks = watchLooks();

		land();
		await until(() => imageSource() === THUMB, 'the still to land');
		looks.stop();
		// The poster stays up until the still replaces it: the same
		// element, still shown, the card never back to a skeleton.
		expect(image()).toBe(shown);
		expect(image()?.dataset.revealed).toBe('fade');
		expect(looks.seen).toEqual([
			`image | ${POSTER} | Cowboy Bebop Episode title 4`,
			`image | ${THUMB} | Cowboy Bebop Episode title 4`
		]);
	});

	it('takes a held-back still over the two-letter placeholder, which stays under it until shown', async () => {
		const TICKET = 42;
		let land: () => void = () => {};
		const landed = new Promise<void>((r) => (land = r));
		let hasLanded = false;
		void landed.then(() => (hasLanded = true));
		server.use(
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(
					[episode(4, hasLanded ? THUMB : null)],
					hasLanded ? undefined : { headers: { 'x-ani-gui-refill': String(TICKET) } }
				)
			),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 })),
			...rowHandlers({ search: () => [show('1', 'Cowboy Bebop', null)] })
		);
		app = mount(HomePage, { target });
		await until(() => look() === 'placeholder', 'the card to settle on the placeholder');

		land();
		await until(() => imageSource() === THUMB, 'the still to land');
		// Until the still has decoded, the card still shows its initials,
		// not a skeleton.
		expect(artwork()?.querySelector('.look-skeleton')).toBeNull();
		expect(artwork()?.querySelector('.resume-poster-placeholder')?.textContent).toContain('CO');
		expect(artwork()?.hasAttribute('data-under')).toBe(true);
		image()?.dispatchEvent(new Event('load'));
		await until(() => image()?.dataset.revealed === 'fade', 'the still to fade in');
	});

	it('takes a held-back still over a poster that failed to load, keeping the initials under it', async () => {
		const TICKET = 43;
		let land: () => void = () => {};
		const landed = new Promise<void>((r) => (land = r));
		let hasLanded = false;
		void landed.then(() => (hasLanded = true));
		server.use(
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(
					[episode(4, hasLanded ? THUMB : null)],
					hasLanded ? undefined : { headers: { 'x-ani-gui-refill': String(TICKET) } }
				)
			),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 })),
			...rowHandlers()
		);
		app = mount(HomePage, { target });
		await until(() => imageSource() === POSTER, 'the card to settle on the poster');
		// The poster does not load: the card shows its initials.
		image()?.dispatchEvent(new Event('error'));
		await until(() => look() === 'placeholder', 'the initials');

		land();
		await until(() => imageSource() === THUMB, 'the still to land');
		expect(artwork()?.querySelector('.look-skeleton')).toBeNull();
		expect(artwork()?.querySelector('.resume-poster-placeholder')?.textContent).toContain('CO');
		expect(artwork()?.hasAttribute('data-under')).toBe(true);

		// The still fails too: the card is back on the initials it showed,
		// drawn as they were rather than landing again.
		image()?.dispatchEvent(new Event('error'));
		await until(() => look() === 'placeholder', 'the initials again');
		expect(artwork()?.classList.contains('look-instant')).toBe(true);
	});

	it('draws a card in its final look at once on a return to Home, naming its episode once answered', async () => {
		server.use(...rowHandlers());
		app = mount(HomePage, { target });
		await until(() => imageSource() === THUMB, 'the first visit to settle');
		await until(() => cell()?.textContent?.includes('Episode title 4') === true, 'its details');
		unmount(app);
		app = null;

		// The second visit's match is held, and then its episode page:
		// whatever the card draws before they land came from the first
		// visit, its artwork and the show it names, and its artwork does
		// not change as they do. It names its episode once where it goes
		// is answered, the episode it named on the first visit.
		const search = held<KitsuAnimeRef[] | null>();
		const episodes = held<KitsuEpisode[]>();
		server.use(...rowHandlers({ search: () => search.answer, episodes: () => episodes.answer }));
		const looks = watchLooks();
		app = mount(HomePage, { target });
		await until(() => cell() !== null, 'the card');
		expect(look()).toBe('image');
		expect(imageSource()).toBe(THUMB);
		expect(cell()?.querySelector('.resume-show')?.textContent).toBe('Cowboy Bebop');
		expect(cell()?.textContent).not.toContain('Episode title 4');
		expect(cell()?.querySelector('.resume-ep-tag')).toBeNull();
		expect(resumeButton()).toBeNull();

		search.release([show('1', 'Cowboy Bebop')]);
		await until(() => resumeButton() !== null, 'the card to become clickable');
		const readBefore = fetches.read.length;
		episodes.release([episode(4, THUMB)]);
		// The page has read the episode page it held, and drawn what
		// that answer set off.
		await until(
			() => fetches.read.slice(readBefore).some((f) => f.path.startsWith('/api/kitsu/episodes/')),
			'the episode page to be read'
		);
		await afterRead();
		looks.stop();
		expect(looks.seen).toEqual([
			`image | ${THUMB} | Cowboy Bebop`,
			`image | ${THUMB} | Cowboy Bebop Episode title 4`
		]);
	});

	it('keeps a card in its final look on a return to Home while where it goes is asked again, naming its episode once answered', async () => {
		server.use(...rowHandlers());
		app = mount(HomePage, { target });
		await until(() => imageSource() === THUMB, 'the first visit to settle');
		await until(() => cell()?.textContent?.includes('Episode title 4') === true, 'its details');
		unmount(app);
		app = null;

		// Kitsu's count moved since, so the card asks where it goes anew,
		// and that answer is held: the card has nothing new to draw
		// until it lands, and it lands on the same episode.
		const gate = held<void>();
		let asked = 0;
		server.use(
			...rowHandlers({ search: () => [{ ...show('1', 'Cowboy Bebop'), episode_count: 25 }] }),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				asked += 1;
				await gate.answer;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		);
		const looks = watchLooks();
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the card to be matched');
		// The question is the page's to wait on: none answered it before.
		await until(() => asked > 0, 'the card to ask where it goes');
		gate.release();
		await fetches.settled('the page to settle');
		await afterRead();
		looks.stop();
		expect(looks.seen).toEqual([
			`image | ${THUMB} | Cowboy Bebop`,
			`image | ${THUMB} | Cowboy Bebop Episode title 4`
		]);
	});

	it.each([false, true])(
		'on a first visit, shows no artwork, name or episode until its check lands, then all three at once (switch on: %s)',
		async (on) => {
			const flags = (window as unknown as { aniGui?: { flags?: Record<string, boolean> } }).aniGui;
			if (on) {
				(window as unknown as { aniGui?: unknown }).aniGui = {
					...flags,
					flags: { ...flags?.flags, video_sources: true }
				};
			}
			try {
				// The visit's check of the row is held; nothing was drawn before.
				factsSeen(`first-visit-check-${on}-before`);
				factsSeen(`first-visit-check-${on}`);
				const check = held<void>();
				const isCheck = (f: { method: string; path: string }) =>
					f.method === 'POST' && f.path === '/api/availability';
				server.use(
					http.post(`${API_BASE}/api/availability`, async () => {
						await check.answer;
					}),
					...rowHandlers()
				);
				const looks = watchLooks();
				app = mount(HomePage, { target });
				await until(() => resumeButton() !== null, 'the card to be matched');
				await until(() => fetches.sent.some(isCheck), "the card's check");
				// Every other read the visit sent is in and drawn: what the card
				// shows now it shows until the check lands.
				await fetches.settled('every read but the check', { except: isCheck });
				await afterRead();
				expect(look()).toBe('pending');
				expect(image()).toBeNull();
				expect(cell()?.querySelector('.resume-show')?.textContent?.trim()).toBe('');
				expect(cell()?.textContent).not.toContain('Episode title 4');
				expect(cell()?.querySelector('.resume-ep-tag')).toBeNull();
				expect(resumeButton()?.getAttribute('aria-busy')).toBe('true');

				check.release();
				await until(
					() => cell()?.textContent?.includes('Episode title 4') === true,
					'the card to name its episode'
				);
				expect(resumeButton()?.getAttribute('aria-busy')).toBe('false');
				looks.stop();
				// From the skeleton straight to the still, the name and the
				// episode together: no state in between draws one of them alone.
				expect(looks.seen).toEqual([
					'pending | - |',
					`image | ${THUMB} | Cowboy Bebop Episode title 4`
				]);
			} finally {
				(window as unknown as { aniGui?: unknown }).aniGui = flags;
			}
		}
	);

	it.each([false, true])(
		'keeps its remembered artwork on a return to Home, naming no episode, until its check lands (switch on: %s)',
		async (on) => {
			const flags = (window as unknown as { aniGui?: { flags?: Record<string, boolean> } }).aniGui;
			if (on) {
				(window as unknown as { aniGui?: unknown }).aniGui = {
					...flags,
					flags: { ...flags?.flags, video_sources: true }
				};
			}
			try {
				server.use(...rowHandlers());
				app = mount(HomePage, { target });
				await until(() => imageSource() === THUMB, 'the first visit to settle');
				await until(() => cell()?.textContent?.includes('Episode title 4') === true, 'its details');
				unmount(app);
				app = null;

				// The second visit's check of the row is held.
				factsSeen(`remembered-check-${on}-before`);
				factsSeen(`remembered-check-${on}`);
				const check = held<void>();
				const isCheck = (f: { method: string; path: string }) =>
					f.method === 'POST' && f.path === '/api/availability';
				server.use(
					http.post(`${API_BASE}/api/availability`, async () => {
						await check.answer;
					}),
					...rowHandlers()
				);
				const looks = watchLooks();
				// The first visit asked its own check: this visit's is one
				// sent after it.
				const checksBefore = fetches.sent.filter(isCheck).length;
				app = mount(HomePage, { target });
				await until(() => resumeButton() !== null, 'the card to be matched');
				// This visit's check is out, and every other read the visit
				// sent is in and drawn: what the card shows now it shows until
				// the check lands.
				await until(() => fetches.sent.filter(isCheck).length > checksBefore, "this visit's check");
				await fetches.settled('every read but the check', { except: isCheck });
				await afterRead();
				expect(imageSource()).toBe(THUMB);
				expect(cell()?.querySelector('.resume-show')?.textContent).toBe('Cowboy Bebop');
				expect(cell()?.textContent).not.toContain('Episode title 4');
				expect(cell()?.querySelector('.resume-ep-tag')).toBeNull();
				expect(resumeButton()?.getAttribute('aria-busy')).toBe('true');

				check.release();
				await until(
					() => cell()?.textContent?.includes('Episode title 4') === true,
					'the card to name its episode'
				);
				expect(resumeButton()?.getAttribute('aria-busy')).toBe('false');
				looks.stop();
				expect(looks.seen.every((a) => a.startsWith(`image | ${THUMB} |`))).toBe(true);
			} finally {
				(window as unknown as { aniGui?: unknown }).aniGui = flags;
			}
		}
	);

	it.each([false, true])(
		'keeps its remembered artwork on a return to Home, naming no episode, once where it goes cannot be asked (switch on: %s)',
		async (on) => {
			const flags = (window as unknown as { aniGui?: { flags?: Record<string, boolean> } }).aniGui;
			if (on) {
				(window as unknown as { aniGui?: unknown }).aniGui = {
					...flags,
					flags: { ...flags?.flags, video_sources: true }
				};
			}
			try {
				server.use(...rowHandlers());
				app = mount(HomePage, { target });
				await until(() => imageSource() === THUMB, 'the first visit to settle');
				await until(() => cell()?.textContent?.includes('Episode title 4') === true, 'its details');
				unmount(app);
				app = null;

				// No answer kept from the first visit is taken again, and the
				// question fails past its waits.
				factsSeen(`remembered-unanswered-${on}-before`);
				factsSeen(`remembered-unanswered-${on}`);
				server.use(
					...rowHandlers(),
					http.post(`${API_BASE}/api/availability/steps`, () => errorAnswer(500))
				);
				const looks = watchLooks();
				app = mount(HomePage, { target });
				await until(
					() => cell()?.textContent?.includes(m.detail_play_unchecked()) === true,
					'the card to say it could not check',
					15_000
				);
				looks.stop();
				// The artwork never moves: the still it was drawn with stays.
				expect(looks.seen.every((a) => a.startsWith(`image | ${THUMB} |`))).toBe(true);
				expect(cell()!.querySelector('.resume-ep-tag')).toBeNull();
				expect(cell()!.textContent).not.toContain('Episode title 4');
			} finally {
				(window as unknown as { aniGui?: unknown }).aniGui = flags;
			}
		}
	);

	it('gives a card whose episode moves on this visit its own full wait', async () => {
		const THUMB_5 = 'https://media.kitsu.app/episodes/5/thumb.jpg';
		const number = held<{ ep_no: string }>();
		let calls = 0;
		server.use(
			...rowHandlers({
				number: () => number.answer,
				// The first answer is immediate; the one for the moved-on
				// episode takes a moment, well inside the wait.
				episodes: async () => {
					if (calls++ > 0) await sleep(150);
					return [episode(4, THUMB), episode(5, THUMB_5)];
				}
			})
		);
		app = mount(HomePage, { target });
		await until(() => imageSource() === THUMB, 'the card to settle on episode 4');
		// Its wait has run out by now.
		await sleep(EPISODE_WAIT_CAP_MS + 100);
		const looks = watchLooks();
		// Read again, the row records episode 4: the card offers 5.
		number.release({ ep_no: '4' });
		await until(() => imageSource() === THUMB_5, 'the card to settle on episode 5', 3000);
		looks.stop();
		expect(looks.seen.some((a) => a.includes(POSTER))).toBe(false);
		expect(cell()?.querySelector('.resume-ep-num')?.textContent?.trim()).toBe('5');
	});

	it('resolves a remembered card afresh when it now offers another episode', async () => {
		const THUMB_3 = 'https://media.kitsu.app/episodes/3/thumb.jpg';
		const both = () => [episode(3, THUMB_3), episode(4, THUMB)];
		// Episode 3 left part-way: the card offers 3 again.
		savePosition('1', 3, 600, 1420);
		server.use(...rowHandlers({ episodes: both }));
		app = mount(HomePage, { target });
		await until(() => imageSource() === THUMB_3, 'the first visit to settle on episode 3');
		unmount(app);
		app = null;

		// Episode 3 finished since: the card offers 4.
		savePosition('1', 3, 1400, 1420);
		server.use(...rowHandlers({ episodes: both }));
		app = mount(HomePage, { target });
		await until(() => imageSource() === THUMB, 'the card to settle on episode 4');
		// Nothing the page asked is still out, and what the answers set
		// off has been drawn: the card has nothing left to change on.
		await fetches.settled('the page to settle');
		await afterRead();
		expect(imageSource()).toBe(THUMB);
		expect(cell()?.textContent).toContain('Episode title 4');
		expect(cell()?.querySelector('.resume-ep-num')?.textContent?.trim()).toBe('4');
	});

	it('names the show as the card will, before the match lands, on a return to Home', async () => {
		// The history row carries the provider's title; the card names
		// the show by its Kitsu title once matched.
		const row = { ep_no: '3', id: 'allanime-9', title: 'Kauboi Bibappu', kitsu_id: '1' };
		const detail = (answer?: Promise<ReturnType<typeof show>>) =>
			http.get(`${API_BASE}/api/kitsu/anime/1`, async () =>
				HttpResponse.json<KitsuAnimeRef>(await (answer ?? show('1', 'Cowboy Bebop')))
			);
		// The row's episode page answers as in the scenarios above.
		const [, episodes] = rowHandlers();
		server.use(...homeHandlers({ history: [row] }, [detail(), episodes]));
		app = mount(HomePage, { target });
		await until(() => look(row.id) === 'image', 'the first visit to settle');
		expect(cell(row.id)?.textContent).toContain('Cowboy Bebop');
		unmount(app);
		app = null;

		const held_ = held<ReturnType<typeof show>>();
		server.use(...homeHandlers({ history: [row] }, [detail(held_.answer)]));
		app = mount(HomePage, { target });
		await until(() => cell(row.id) !== null, 'the card');
		expect(cell(row.id)?.querySelector('.resume-show')?.textContent).toBe('Cowboy Bebop');
		expect(cell(row.id)?.textContent).not.toContain('Kauboi Bibappu');
		held_.release(show('1', 'Cowboy Bebop'));
		await until(() => resumeButton(row.id) !== null, 'the card to become clickable');
	});

	it('leaves the other cards loading normally when one is deleted mid-load', async () => {
		const episodes = held<KitsuEpisode[]>();
		const deleted: string[] = [];
		server.use(
			http.delete(`${API_BASE}/api/history/:id`, ({ params }) => {
				deleted.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
			...rowHandlers({ rows: [ROW, OTHER], episodes: () => episodes.answer })
		);
		app = mount(HomePage, { target });
		await until(
			() => resumeButton(ROW.id) !== null && resumeButton(OTHER.id) !== null,
			'both cards'
		);
		expect(look(ROW.id)).toBe('pending');

		cell(ROW.id)?.querySelector<HTMLButtonElement>('.resume-delete')?.click();
		const confirmButton = () =>
			Array.from(document.querySelectorAll('button')).find(
				(b) => b.textContent?.trim() === m.home_delete_confirm_button()
			) ?? null;
		await until(() => confirmButton() !== null, 'the confirm dialog');
		confirmButton()?.click();
		await until(() => deleted.includes(ROW.id), 'the delete');
		await until(() => cell(ROW.id) === null, 'the card to leave');

		episodes.release([episode(2, THUMB)]);
		await until(() => look(OTHER.id) === 'image', 'the remaining card to settle');
	});
});

describe("Continue Watching card artwork while the strip's warm is out", () => {
	// A row that recorded its show's Kitsu id: Home warms that show's
	// stills with the whole strip, and the card is matched by the id.
	const RECORDED = { ...ROW, kitsu_id: '1' };

	function warmedRow(opts: {
		warm: () => Promise<HttpResponse<null>>;
		episodes: () => Promise<KitsuEpisode[]>;
	}) {
		return homeHandlers({ history: [RECORDED] }, [
			http.post(`${API_BASE}/api/continue/warm`, opts.warm),
			http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
				HttpResponse.json<KitsuAnimeRef>(show('1', 'Cowboy Bebop'))
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async () =>
				HttpResponse.json<KitsuEpisode[]>(await opts.episodes())
			)
		]);
	}

	it('waits past the cap for a cold launch, and lands on the thumbnail the warm filled', async () => {
		// A cold launch: the warm asks AniList for the whole strip and the
		// card's own episode read comes back with it, well past the cap.
		const warm = held<HttpResponse<null>>();
		const episodes = held<KitsuEpisode[]>();
		server.use(...warmedRow({ warm: () => warm.answer, episodes: () => episodes.answer }));
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		const looks = watchLooks();
		await sleep(EPISODE_WAIT_CAP_MS + 500);
		expect(look()).toBe('pending');
		warm.release(new HttpResponse(null, { status: 204 }));
		// The warm's answer is in, and what it set off has run, before
		// the episode page's: nothing else the page asked is still out.
		await fetches.settled("the warm's answer", {
			except: (f) => f.path.startsWith('/api/kitsu/episodes/')
		});
		await afterRead();
		episodes.release([episode(4, THUMB)]);
		await until(() => look() === 'image', 'the card to settle');
		expect(imageSource()).toBe(THUMB);
		looks.stop();
		expect(looks.seen).toEqual([
			'pending | - |',
			`image | ${THUMB} | Cowboy Bebop Episode title 4`
		]);
	});

	it('settles on the poster at the cap when the warm has already answered', async () => {
		const episodes = held<KitsuEpisode[]>();
		server.use(
			...warmedRow({
				warm: async () => new HttpResponse(null, { status: 204 }),
				episodes: () => episodes.answer
			})
		);
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		await until(() => look() === 'image', 'the wait to run out', EPISODE_WAIT_CAP_MS + 1000);
		expect(imageSource()).toBe(POSTER);
		episodes.release([episode(4, THUMB)]);
	});

	it('settles on the poster as soon as a warm out past the cap fails', async () => {
		const warm = held<HttpResponse<null>>();
		const episodes = held<KitsuEpisode[]>();
		server.use(...warmedRow({ warm: () => warm.answer, episodes: () => episodes.answer }));
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		await sleep(EPISODE_WAIT_CAP_MS + 300);
		warm.release(new HttpResponse(null, { status: 500 }));
		await until(() => look() === 'image', 'the card to settle', 1000);
		expect(imageSource()).toBe(POSTER);
		episodes.release([episode(4, THUMB)]);
	});

	it('settles on the poster at the ceiling when the warm never answers', async () => {
		const warm = held<HttpResponse<null>>();
		const episodes = held<KitsuEpisode[]>();
		server.use(...warmedRow({ warm: () => warm.answer, episodes: () => episodes.answer }));
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the matched card');
		await sleep(EPISODE_WAIT_CEILING_MS - 600);
		expect(look()).toBe('pending');
		await until(() => look() === 'image', 'the ceiling', 2000);
		expect(imageSource()).toBe(POSTER);
		warm.release(new HttpResponse(null, { status: 204 }));
		episodes.release([episode(4, THUMB)]);
	});
});
