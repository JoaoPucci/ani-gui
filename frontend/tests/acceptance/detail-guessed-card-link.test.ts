// Acceptance: the show page a guessed Continue card opened says, in
// one quiet line, which history title it was matched from, and lets
// the user name the show the card really is.
//
// A Continue card whose history row recorded no Kitsu id is shown as
// the show a guess matched it to — here, as Continue Watching does, by
// a remembered title match. The player's links up to the show page
// carry the card's row (`?guessed=<row>`), and that page alone carries
// the line. Linking writes, through the backend, the chosen show's id
// on every guessed row the card stands for (what the write leaves
// alone is the backend's: `backend/src/commands/history_link_test.rs`);
// the fake backend below only records the id on the rows named.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, homeHandlers, kitsuRef } from './home-handlers';
import { watchPageFetches, type PageFetch } from './page-fetches';
import { groupMembers } from '../../src/test/link-rules-fake';
import type { LinkGroupRequest } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => {
		const next = new URL(href, 'http://127.0.0.1:31337');
		setUrl(next.pathname, Object.fromEntries(next.searchParams));
		const id = next.pathname.match(/^\/anime\/([^/]+)$/)?.[1];
		if (id) setParams({ id });
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
// The steps reader is the app's own, asked again after waits shortened
// for the cases where the steps route fails (the same three waits).
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(availabilitySteps, [5, 5, 5]) };
});

import HomePage from '../../src/routes/+page.svelte';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests, markWatched } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { appLinkDeps } from '../../src/lib/history/link-deps';
import { rememberAudio, storedAudio } from '../../src/lib/play/audio-choice';
import { savePosition } from '../../src/lib/play/watch-position';
import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryEntry,
	LinkCandidate,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	LinkOutcome,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';
import { forgetNavigationListeners, startNavigation } from './navigation';
import { fakeSteps } from '../../src/test/steps-fake';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import type { StepsAnswers, StepsAsks } from '../../src/lib/availability/steps';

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

const TITLE = 'Black Clover';
/** The show the guess matched the card to. */
const GUESS = '12625';
const GUESS_TITLE = 'Black Clover Special';
/** The show the card really is. */
const RIGHT = '13209';
/** The card's row, and a row of the same title it hides: both have
 *  no watch moment, so the card is the one further along. */
const CARD = 'listing:black-clover-949';
const HIDDEN = 'black-clover-77';

interface Row {
	ep_no: string;
	id: string;
	title: string;
	kitsu_id?: string;
	named?: boolean;
}

let rows: Row[];
let linkCalls: { card: string; rows: string[]; kitsu_id: string }[];
let fetches: ReturnType<typeof watchPageFetches>;
let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	vi.mocked(goto).mockClear();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	for (const t of toastStore.items) toastStore.dismiss(t.id);
	fetches = watchPageFetches();
	rows = [
		{ ep_no: '5', id: CARD, title: TITLE },
		{ ep_no: '3', id: HIDDEN, title: TITLE }
	];
	linkCalls = [];
	target = document.createElement('div');
	document.body.appendChild(target);
	serveBackend();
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

/** Once nothing the page asked is out, or being read, across a whole
 *  turn: every answer has landed, and what it set off has asked what
 *  it asks (page-fetches.ts). A wait that ends on time instead lets a
 *  "nothing happened" pass on a slow run before the page has acted. A
 *  request the case holds on purpose is named in `except`. */
const settle = (except?: (f: PageFetch) => boolean) =>
	fetches.settled('the page to settle', { except });

/** The page's busy look while a press waits, and the notice of a press
 *  that gave up waiting for the settings ($lib/play/settings-press),
 *  which is not the notice of a check that failed. */
const overlay = () => target.querySelector('[role="status"].backdrop');
const gaveUp = () => toastStore.items.some((t) => t.message === m.settings_load_failed());
const checkFailed = () => toastStore.items.some((t) => t.message === m.detail_ep_recheck_failed());
/** How long a press waits for the settings ($lib/history/resume-waits). */
const SETTINGS_WAIT_MS = 5000;

/** Press Change once it is offered: it waits, disabled, for what the
 *  page's Play waits for before it is offered (the source's answer,
 *  what has aired). */
async function pressChange() {
	await until(() => button(m.detail_link_change())?.disabled === false, 'Change offered');
	button(m.detail_link_change())!.click();
}

function show(id: string) {
	return id === RIGHT
		? { ...kitsuRef(RIGHT, TITLE, 170), start_date: '2017-10-03' }
		: { ...kitsuRef(GUESS, GUESS_TITLE, 26), start_date: '2016-11-27' };
}

function serveBackend() {
	server.use(
		...homeHandlers({}, [
			http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>(rows)),
			http.get(`${API_BASE}/api/history/:id/number`, ({ params }) => {
				const row = rows.find((r) => r.id === params.id);
				return HttpResponse.json<HistoryNumber | null>(row ? { ep_no: row.ep_no } : null);
			}),
			http.get(`${API_BASE}/api/history/by-kitsu/:id`, ({ params }) =>
				HttpResponse.json<HistoryRowByKitsu | null>(
					rows.find((r) => r.kitsu_id === params.id) ?? null
				)
			),
			// Continue Watching remembers the title's guess.
			http.get(`${API_BASE}/api/title-match`, ({ request }) =>
				HttpResponse.json<string | null>(
					new URL(request.url).searchParams.get('title') === TITLE ? GUESS : null
				)
			),
			http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				if (query === TITLE) return HttpResponse.json<KitsuAnimeRef[]>([show(GUESS), show(RIGHT)]);
				if (query === 'black clover') return HttpResponse.json<KitsuAnimeRef[]>([show(RIGHT)]);
				return HttpResponse.json<KitsuAnimeRef[]>([]);
			}),
			http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
				HttpResponse.json<KitsuAnimeRef>(show(String(params.id)))
			),
			http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 26,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 26,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.post(`${API_BASE}/api/history/link`, async ({ request }) => {
				const body = (await request.json()) as { card: string; rows: string[]; kitsu_id: string };
				linkCalls.push(body);
				const linked = rows
					.filter((r) => body.rows.includes(r.id))
					.map((r) => ({
						row: r.id,
						previous: r.kitsu_id ?? null,
						ep_no: r.ep_no,
						watched_at: null
					}));
				rows = rows.map((r) =>
					body.rows.includes(r.id) ? { ...r, kitsu_id: body.kitsu_id, named: true } : r
				);
				return HttpResponse.json<LinkOutcome>({ kitsu_id: body.kitsu_id, linked });
			}),
			// Both rows are Black Clover's one listing: the card's own and
			// a retired provider's bare row with the same words.
			http.post(`${API_BASE}/api/history/link-group`, async ({ request }) => {
				const body = (await request.json()) as LinkGroupRequest;
				const members = groupMembers(body.card, body.show, body.saved, body.rows);
				return HttpResponse.json<string[]>(members.filter((r) => rows.some((h) => h.id === r)));
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
				HttpResponse.json<SkipInterval[]>(null)
			),
			http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null))
		])
	);
}

const note = () => m.detail_link_matched({ title: TITLE });
const hasNote = () => (target.textContent ?? '').includes(note());
const button = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').trim().includes(label)
	) ?? null;

async function openShowPage(id: string, query: Record<string, string> = {}) {
	setUrl(`/anime/${id}`, query);
	setParams({ id });
	app = mount(DetailPage, { target });
	await until(() => (target.querySelector('h1')?.textContent ?? '').length > 0, 'the title');
}

describe('the show page a guessed Continue card opened', () => {
	it('says which history title it was matched from', async () => {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		expect(button(m.detail_link_change())).not.toBeNull();
		// The app's one mark for a guess.
		expect(target.querySelector('.guess-note [data-guess-mark]')).not.toBeNull();
		// Quiet: no dialog on arrival.
		expect(target.querySelector('dialog')).toBeNull();
	});

	it('says nothing when opened any other way', async () => {
		await openShowPage(GUESS);
		await settle();
		expect(hasNote()).toBe(false);
		expect(button(m.detail_link_change())).toBeNull();
	});

	it('says nothing once the row records another show', async () => {
		rows = rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: RIGHT } : r));
		await openShowPage(GUESS, { guessed: CARD });
		await settle();
		expect(hasNote()).toBe(false);
		// The room held for the line goes once nothing is offered.
		expect(target.querySelector('.guess-note')).toBeNull();
	});

	it("keeps the line when the row records the page's show by the guessed session's own play", async () => {
		// The player's guessed play landed on the card's own listing and
		// recorded the guess: the session is still the guess its card
		// opened, and the page it goes up to still asks.
		await markWatched({
			title: TITLE,
			episode: '5',
			mode: 'sub',
			guess_row: CARD,
			guess_id: GUESS
		});
		rows = rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: GUESS } : r));
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		expect(button(m.detail_link_change())).not.toBeNull();
	});

	it('says nothing when revisited once the show was played from its own page, which recorded it', async () => {
		await markWatched({
			title: TITLE,
			episode: '5',
			mode: 'sub',
			guess_row: CARD,
			guess_id: GUESS
		});
		// The show played from its page records it on the card's row.
		await markWatched({ title: TITLE, episode: '6', mode: 'sub', kitsu_id: GUESS });
		rows = rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: GUESS } : r));
		// Back to the page the guessed player went up to.
		await openShowPage(GUESS, { guessed: CARD });
		await settle();
		expect(hasNote()).toBe(false);
	});

	it('plays as it always does with the line there', async () => {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await until(() => {
			const b = button(m.detail_play_button_episode_one());
			return b !== null && !b.disabled;
		}, 'the Play button');
		button(m.detail_play_button_episode_one())!.click();
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => new URL(i.url).searchParams.get('prefetch') !== 'true'
				),
			'the play to start'
		);
		expect(target.querySelector('dialog')).toBeNull();
	});
});

/** On the guessed page, pick the right show and link it. */
async function linkToTheRightShow() {
	await openShowPage(GUESS, { guessed: CARD });
	await until(hasNote, 'the matched-from line');
	await pressChange();
	await until(() => target.querySelector('dialog') !== null, 'the picker');
	const row = () =>
		Array.from(target.querySelectorAll('dialog li button')).find((b) =>
			/^Black Clover\s+2017\b/.test((b.textContent ?? '').trim())
		) as HTMLButtonElement | undefined;
	await until(() => row() !== undefined, 'the right show among the candidates');
	row()!.click();
	await until(
		() => (target.textContent ?? '').includes(m.detail_link_confirm_heading({ title: TITLE })),
		'the confirmation'
	);
	// The card hides another row of the same guess, which moves with it.
	await until(
		() => (target.textContent ?? '').includes(m.detail_link_confirm_rows()),
		'the note that the hidden row moves too'
	);
	await until(() => !button(m.detail_link_confirm_button())!.disabled, 'the Link button');
	button(m.detail_link_confirm_button())!.click();
	await until(() => linkCalls.length === 1, 'the link');
}

/** Home's Continue Watching cards, by their show line. */
async function homeCards(): Promise<string[]> {
	if (app) unmount(app);
	setUrl('/');
	app = mount(HomePage, { target });
	await until(
		() => target.querySelectorAll('.resume-card:not(.resume-card-loading)').length > 0,
		'the Continue cards'
	);
	await settle();
	return Array.from(target.querySelectorAll('.resume-card .resume-show')).map(
		(e) => e.textContent ?? ''
	);
}

describe('the show page of a line the user named a show for', () => {
	it('shows the Change line, opened with the line as its player links up', async () => {
		// The player's link up carries the line (play-change-show).
		rows = rows.map((r) => ({ ...r, kitsu_id: RIGHT, named: true }));
		await openShowPage(RIGHT, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		expect(button(m.detail_link_change())).not.toBeNull();
	});
});

describe('changing the show', () => {
	it('links every guessed row of the card, goes to the show, and Home follows', async () => {
		expect(await homeCards()).toEqual([GUESS_TITLE]);
		unmount(app!);
		app = null;

		await linkToTheRightShow();

		expect(linkCalls[0]).toEqual({ card: CARD, rows: [CARD, HIDDEN], kitsu_id: RIGHT });
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the show page');
		expect(String(vi.mocked(goto).mock.calls.at(-1)?.[0])).toBe(`/anime/${RIGHT}`);
		await until(() => !hasNote(), 'the line to go');
		const done = toastStore.items.find(
			(t) => t.message === m.detail_link_done_toast({ title: TITLE })
		);
		expect(done).toBeDefined();

		// A fresh load of Home: one card, as the linked show, and no
		// hidden row surfacing as the old guess.
		expect(await homeCards()).toEqual([TITLE]);
	});

	it('says the show was saved, with no Undo on the notice', async () => {
		await linkToTheRightShow();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the show page');
		const done = toastStore.items.find(
			(t) => t.message === m.detail_link_done_toast({ title: TITLE })
		);
		expect(done).toBeDefined();
		expect(done!.actionLabel).toBeNull();
		expect(done!.onAction).toBeNull();
	});

	it('leaves the user where they went while the link was out, and keeps the link', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		server.use(
			http.post(`${API_BASE}/api/history/link`, async ({ request }) => {
				const body = (await request.json()) as { card: string; rows: string[]; kitsu_id: string };
				linkCalls.push(body);
				await held;
				return HttpResponse.json<LinkOutcome>({ kitsu_id: body.kitsu_id, linked: [] });
			})
		);
		await linkToTheRightShow();
		// Back, while the link is out.
		setUrl('/');
		release();
		await until(
			() => toastStore.items.some((t) => t.message === m.detail_link_done_toast({ title: TITLE })),
			'the saved notice'
		);
		await settle();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});
});

describe('the picker', () => {
	it('opens in the top layer, as a modal dialog, so it shows over a fullscreen player', async () => {
		const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
		try {
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			await until(() => showModal.mock.calls.length === 1, 'showModal');
			expect(target.querySelector('dialog')!.open).toBe(true);
			// The show the card shows now is labelled as this page.
			await until(
				() =>
					(target.querySelector('dialog')!.textContent ?? '').includes(m.detail_link_shown_now()),
				'the current show'
			);
		} finally {
			showModal.mockRestore();
		}
	});
});

describe('the episode the picker names', () => {
	it('is the one Continue Watching picks up at, as the card shows it', async () => {
		// The row saved episode 5; the card offers episode 6. The page
		// resumes no row (Play offers episode 1), so the picker names what
		// Play's rule gives from the card's line: 6.
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		const text = target.querySelector('dialog')!.textContent ?? '';
		expect(text).toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		expect(text).not.toContain(m.detail_link_dialog_body({ episode: '5', title: TITLE }));
	});
});

describe('the episode the picker names, for a show still airing', () => {
	// The row saved episode 5, and only 5 have aired: Continue offers 5
	// again, on the card and on the page, in both switch states, and the
	// picker names it.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function switchState(on: boolean) {
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		// A backend launched in this switch state: no steps answer kept
		// from another case is taken again.
		factsSeen(`aired-cap-${on}-before`);
		factsSeen(`aired-cap-${on}`);
	}

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [true, false]) {
		it(`stops at the aired count for a show still airing, as Continue does, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on);
			server.use(
				http.get(`${API_BASE}/api/kitsu/anime/${GUESS}`, () =>
					HttpResponse.json<KitsuAnimeRef>({ ...show(GUESS), status: 'current' })
				),
				http.get(`${API_BASE}/api/kitsu/airing/${GUESS}`, () =>
					HttpResponse.json<AiringStatus>({
						aired: 5,
						next_episode: 6,
						next_airing_at: 4_000_000_000,
						upcoming: []
					})
				)
			);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await settle();
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			const text = target.querySelector('dialog')!.textContent ?? '';
			expect(text).toContain(m.detail_link_dialog_body({ episode: '5', title: TITLE }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		});
	}
});

describe('the episode the picker names, for a row left part-way', () => {
	// Episode 5 of the show the row is guessed as was left part-way: the
	// card's Continue opens 5 again, in both switch states, so the
	// picker names 5.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function switchState(on: boolean) {
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		// A backend launched in this switch state: no steps answer kept
		// from another case is taken again.
		factsSeen(`part-way-${on}-before`);
		factsSeen(`part-way-${on}`);
	}

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [true, false]) {
		it(`is the row’s own episode again, as the card’s Continue reopens it, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on);
			savePosition(GUESS, 5, 600, 1400);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			const text = target.querySelector('dialog')!.textContent ?? '';
			expect(text).toContain(m.detail_link_dialog_body({ episode: '5', title: TITLE }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		});
	}
});

describe('the episode the picker names, as the page’s Play opens it', () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function switchState(on: boolean, name: string) {
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		// A backend launched in this switch state: no steps answer kept
		// from another case is taken again.
		factsSeen(`${name}-${on}-before`);
		factsSeen(`${name}-${on}`);
	}

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	async function pickerText(waitMs?: number): Promise<string> {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		// The page's count and the row it resumes are in.
		await settle();
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker', waitMs);
		return target.querySelector('dialog')!.textContent ?? '';
	}

	for (const on of [true, false]) {
		it(`is the one Play opens when the page resumes a newer row than the card’s line, with the switch ${on ? 'on' : 'off'}`, async () => {
			// The card's line is at 5 and records no show. A later play of
			// the guess, on another listing, finished episode 6 and
			// recorded the guessed show: the page resumes that row, as
			// Continue Watching shows it, and its Play continues at 7.
			switchState(on, 'newer-row');
			rows = [
				{ ep_no: '5', id: CARD, title: TITLE },
				{ ep_no: '6', id: 'listing:black-clover-special-1', title: GUESS_TITLE, kitsu_id: GUESS }
			];
			const text = await pickerText();
			expect(button(m.detail_play_button_resume({ episode: '7' }))).not.toBeNull();
			expect(text).toContain(m.detail_link_dialog_body({ episode: '7', title: TITLE }));
		});

		it(`is none when the page resumes a row and Play’s question fails, not the card’s line’s, with the switch ${on ? 'on' : 'off'}`, async () => {
			// The page resumes the newer row, at 6, and the backend cannot
			// say where Play goes from it: Play opens nothing, and the
			// picker names nothing rather than where the card's line, at
			// 5, would go.
			switchState(on, 'newer-row-failed');
			rows = [
				{ ep_no: '5', id: CARD, title: TITLE },
				{ ep_no: '6', id: 'listing:black-clover-special-1', title: GUESS_TITLE, kitsu_id: GUESS }
			];
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					if (body.asks.some((a) => a.last_watched === 6))
						return new HttpResponse(null, { status: 503 });
					return HttpResponse.json<StepsAnswers>({ steps: fakeSteps(body.asks) });
				})
			);
			// Play's question is asked again before it is given up on, as
			// a press of Play waits for it.
			const text = await pickerText(20_000);
			expect(text).toContain(m.detail_link_dialog_body_no_episode({ title: TITLE }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		}, 30_000);

		it(`is counted as the page counts the show, not by Kitsu’s count alone, with the switch ${on ? 'on' : 'off'}`, async () => {
			// Kitsu lists 26 episodes, but the source has 5: the page counts
			// 5, as the card does, so the line, finished at 5, goes no
			// further than 5, as the page's Play would take it.
			switchState(on, 'page-count');
			server.use(
				http.post(`${API_BASE}/api/availability`, () =>
					HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({
							available: true,
							episode_count: 5,
							extra_episodes: [],
							episode_count_approximate: false
						})
					)
				)
			);
			const text = await pickerText();
			expect(text).toContain(m.detail_link_dialog_body({ episode: '5', title: TITLE }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		});
	}
});

describe('Change, before the page has what Play reads', () => {
	// Play is not offered until the source's answer is in, nor enabled
	// while what has aired of a show still airing is read: Change waits
	// for the same, so the picker names the episode Play's rule gives
	// (here from the card's line, as the page resumes no row), not one
	// from Kitsu's count alone.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	function switchState(on: boolean, name: string) {
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		factsSeen(`${name}-${on}-before`);
		factsSeen(`${name}-${on}`);
	}

	async function pressedEarly(held: Promise<void>, release: () => void): Promise<string> {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		// Not offered: a disabled button takes no press.
		expect(button(m.detail_link_change())!.disabled).toBe(true);
		release();
		await held;
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		// Read as the picker opens: it opens on Play's episode, not on one
		// it later corrects.
		return target.querySelector('dialog')!.textContent ?? '';
	}

	it('waits for a row that is put right only once the settings are in', async () => {
		// An earlier version numbered the recap at 12.5 as 24.5. The source
		// counts nothing, so the page resolves the episode to put the row
		// right, in the audio the settings name.
		delete g.EventSource;
		rows = [
			{ ep_no: '5', id: CARD, title: TITLE },
			{ ep_no: '24.5', id: 'listing:black-clover-special-1', title: GUESS_TITLE, kitsu_id: GUESS }
		];
		let answer!: () => void;
		const held = new Promise<void>((r) => (answer = r));
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await held;
				return HttpResponse.json<Config>(appConfig('sub'));
			}),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: null,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.post(`${API_BASE}/api/play`, () => {
				rows = rows.map((r) => (r.ep_no === '24.5' ? { ...r, ep_no: '12.5' } : r));
				return HttpResponse.json<CreateSessionResponse>(
					sessionAnswer({
						session_id: 'session-1',
						media_url: `${API_BASE}/s/session-1/master.m3u8`,
						media_kind: 'hls',
						episode: '24.5'
					})
				);
			})
		);
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await settle((f) => f.path === '/api/settings');
		// Change opens on the episode Play names, which waits for the audio
		// it is asked in: offered as Play is, a press waits, busy, for the
		// settings, and opens nothing before them.
		await pressChange();
		await until(() => overlay() !== null, 'the busy look');
		await settle((f) => f.path === '/api/settings');
		expect(target.querySelector('dialog')).toBeNull();
		answer();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		expect(target.querySelector('dialog')!.textContent).toContain(
			m.detail_link_dialog_body({ episode: '13', title: TITLE })
		);
	});

	it('opens once settings that turn the audio to Dub are in, and the source has answered in it', async () => {
		// The settings name Dub: the source is asked again in it once they
		// land, and the press waits for that answer too, as Play's does.
		let answer!: () => void;
		const held = new Promise<void>((r) => (answer = r));
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await held;
				return HttpResponse.json<Config>(appConfig('dub'));
			})
		);
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await settle((f) => f.path === '/api/settings');
		await pressChange();
		await until(() => overlay() !== null, 'the busy look');
		answer();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		expect(gaveUp()).toBe(false);
		expect(checkFailed()).toBe(false);
	});

	it('gives up after five seconds of settings that never answer, as Play does', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		try {
			let answer!: () => void;
			const held = new Promise<void>((r) => (answer = r));
			server.use(
				http.get(`${API_BASE}/api/settings`, async () => {
					await held;
					return HttpResponse.json<Config>(appConfig('sub'));
				})
			);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await settle((f) => f.path === '/api/settings');
			await pressChange();
			await until(() => overlay() !== null, 'the busy look');
			await vi.advanceTimersByTimeAsync(SETTINGS_WAIT_MS + 100);
			expect(overlay()).toBeNull();
			expect(gaveUp()).toBe(true);
			expect(checkFailed()).toBe(false);
			// Not left grey: offered again, and settings that come later do
			// not open the picker the press gave up on.
			expect(button(m.detail_link_change())!.disabled).toBe(false);
			answer();
			await settle();
			expect(target.querySelector('dialog')).toBeNull();
			// Pressed again, with the settings in, it opens.
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
		} finally {
			vi.useRealTimers();
		}
	});

	for (const on of [true, false]) {
		it(`waits for the source’s answer, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'early-count');
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			server.use(
				http.post(`${API_BASE}/api/availability`, async () => {
					await held;
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({
							available: true,
							episode_count: 5,
							extra_episodes: [],
							episode_count_approximate: false
						})
					);
				})
			);
			const text = await pressedEarly(held, release);
			expect(text).toContain(m.detail_link_dialog_body({ episode: '5', title: TITLE }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		});

		it(`waits for what has aired of a show still airing, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'early-airing');
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			server.use(
				http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
					HttpResponse.json<KitsuAnimeRef>({ ...show(String(params.id)), status: 'current' })
				),
				http.get(`${API_BASE}/api/kitsu/airing/:id`, async () => {
					await held;
					return HttpResponse.json<AiringStatus>({
						aired: 5,
						next_episode: 6,
						next_airing_at: null,
						upcoming: []
					});
				})
			);
			const text = await pressedEarly(held, release);
			expect(text).toContain(m.detail_link_dialog_body({ episode: '5', title: TITLE }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
		});
	}
});

describe('the picker with no episode to name', () => {
	// The backend cannot say where the card's line goes: the picker
	// names no episode, in words that need none.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [true, false]) {
		it(`says where the history saved the row, with no empty episode, with the switch ${on ? 'on' : 'off'}`, async () => {
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			factsSeen(`no-episode-${on}-before`);
			factsSeen(`no-episode-${on}`);
			server.use(
				http.post(
					`${API_BASE}/api/availability/steps`,
					() => new HttpResponse(null, { status: 503 })
				)
			);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			const dialog = () => target.querySelector('dialog')!.textContent ?? '';
			await until(
				() => dialog().includes(m.detail_link_dialog_body_no_episode({ title: TITLE })),
				`the words without an episode: ${dialog()}`
			);
			expect(dialog()).not.toContain(m.detail_link_dialog_body({ episode: '', title: TITLE }));
		});
	}
});

describe('the line held open for the offer', () => {
	it('is marked busy until the offer is decided', async () => {
		// The card's history is held: the offer cannot be decided yet.
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				await held;
				return HttpResponse.json<HistoryEntry[]>(rows);
			})
		);
		const busy = () => target.querySelector('.guess-note')?.getAttribute('aria-busy');
		await openShowPage(GUESS, { guessed: CARD });
		expect(busy()).toBe('true');
		release();
		await until(hasNote, 'the matched-from line');
		expect(busy()).toBeNull();
	});
});

describe('Change, while the episode the picker names is asked for', () => {
	// The press waits for the backend's answer before the picker opens:
	// Change says it is busy meanwhile, and stops once the picker opens.
	const changeBusy = () => button(m.detail_link_change())?.getAttribute('aria-busy') === 'true';
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function switchState(on: boolean, name: string) {
		factsSeen(`${name}-${on}-before`);
		factsSeen(`${name}-${on}`);
		if (!on) return;
		const w = window as unknown as FlagsBridge;
		bridge = w.aniGui;
		w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
	}

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`shows it waits for where Play goes, on a page that resumes a row, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'change-busy-resumes');
			// The page resumes the newer row, at 8; where Play goes from it is
			// held until the case releases it.
			rows = [
				{ ep_no: '5', id: CARD, title: TITLE },
				{ ep_no: '8', id: 'listing:black-clover-special-1', title: GUESS_TITLE, kitsu_id: GUESS }
			];
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					if (body.asks.some((a) => a.last_watched === 8)) await held;
					return HttpResponse.json<StepsAnswers>({ steps: fakeSteps(body.asks) });
				})
			);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await pressChange();
			expect(changeBusy()).toBe(true);
			release();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			expect(target.querySelector('dialog')!.textContent).toContain(
				m.detail_link_dialog_body({ episode: '9', title: TITLE })
			);
			expect(changeBusy()).toBe(false);
		});

		it(`shows it waits for where the card’s line goes, on a page that resumes none, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'change-busy-line');
			let failing = true;
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					if (failing) return new HttpResponse(null, { status: 503 });
					await held;
					return HttpResponse.json<StepsAnswers>({ steps: fakeSteps(body.asks) });
				})
			);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			failing = false;
			await pressChange();
			expect(changeBusy()).toBe(true);
			release();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			expect(target.querySelector('dialog')!.textContent).toContain(
				m.detail_link_dialog_body({ episode: '6', title: TITLE })
			);
			expect(changeBusy()).toBe(false);
		});
	}

	it('is not busy once the picker was closed, though its candidates are still on their way', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		server.use(
			http.post(`${API_BASE}/api/history/link-candidates`, async () => {
				await held;
				return HttpResponse.json<LinkCandidate[]>([]);
			})
		);
		try {
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			(document.activeElement ?? document.body).dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
			);
			await until(() => target.querySelector('dialog') === null, 'the picker to close');
			expect(changeBusy()).toBe(false);
		} finally {
			release();
		}
	});
});

describe('the picker while its episode is asked again', () => {
	// With the video sources on, an answer can say when to ask again (one
	// that read a hole). The picker open when it lapses names no episode
	// while the question is out, as no page names one from a lapsed
	// answer, which that question may not give again, and names it once
	// answered. With the switch off no answer lapses.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;
	// The question asked again, held until the case ends.
	let release: () => void = () => {};

	afterEach(() => {
		release();
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [true, false]) {
		it(`names no episode until it is answered again, with the switch ${on ? 'on' : 'off'}`, async () => {
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			factsSeen(`asked-again-${on}-before`);
			factsSeen(`asked-again-${on}`);
			let lineAsked = 0;
			const held = new Promise<void>((r) => (release = r));
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					const steps = fakeSteps(body.asks);
					// The card's line, at 5: answered once, saying when to ask
					// again with the switch on; asked again, held.
					if (body.asks.some((a) => a.last_watched === 5)) {
						lineAsked += 1;
						if (lineAsked > 1) await held;
						if (on)
							return HttpResponse.json<StepsAnswers>({
								steps: steps.map((x) => ({ ...x, recheck_in: 1 }))
							});
					}
					return HttpResponse.json<StepsAnswers>({ steps });
				})
			);
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await pressChange();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			const dialog = () => target.querySelector('dialog')!.textContent ?? '';
			expect(dialog()).toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
			if (!on) {
				// Past the second an answer with the switch on holds for.
				await new Promise((r) => setTimeout(r, 1500));
				expect(dialog()).toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
				return;
			}
			// The answer lapses after its second and is asked again, held.
			await until(
				() =>
					lineAsked === 2 &&
					dialog().includes(m.detail_link_dialog_body_no_episode({ title: TITLE })),
				'the lapsed answer asked again'
			);
			expect(dialog()).not.toContain(m.detail_link_dialog_body({ episode: '6', title: TITLE }));
			release();
			await until(
				() => dialog().includes(m.detail_link_dialog_body({ episode: '6', title: TITLE })),
				'the picker to name episode 6 again'
			);
		});
	}
});

describe('the picker of a page whose Continue starts a video of several', () => {
	// The row saved 5, and the card's Continue offers 6 (the page
	// resumes no row, and the picker asks for the line as Play would).
	// With the video sources on, the show's sources keep 6 and 7 as one
	// video, which the page draws as one tile: the picker names that
	// video, and measures a pick's count against its last episode. A show listing
	// six episodes has 6, which the backend measured against, but not 7.
	const SHORT = '13300';
	const SHORT_TITLE = 'Black Clover Shorts';
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function serveJoined(on: boolean) {
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		const short = { ...kitsuRef(SHORT, SHORT_TITLE, 6), start_date: '2018-01-01' };
		server.use(
			http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				if (query === TITLE)
					return HttpResponse.json<KitsuAnimeRef[]>([show(GUESS), show(RIGHT), short]);
				return HttpResponse.json<KitsuAnimeRef[]>([]);
			}),
			http.get(`${API_BASE}/api/kitsu/anime/${SHORT}`, () =>
				HttpResponse.json<KitsuAnimeRef>(short)
			),
			http.post(`${API_BASE}/api/availability`, () => {
				const plain = availabilityAnswer({
					available: true,
					episode_count: 26,
					extra_episodes: [],
					episode_count_approximate: false
				});
				if (!on) return HttpResponse.json<AvailabilityResponse>(plain);
				return HttpResponse.json<AvailabilityResponse>({
					...plain,
					known_upto: 26,
					also_playable: [],
					withheld: [],
					joined: [{ first: 6, last: 7, secs: 2880 }],
					pending: false,
					revision: 'r1'
				} as AvailabilityResponse);
			})
		);
	}

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	async function openPicker() {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
	}

	async function pickTheShorts() {
		const row = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('dialog li button')).find((b) =>
				(b.textContent ?? '').includes(SHORT_TITLE)
			);
		await until(() => row() !== undefined, 'the shorts among the candidates');
		row()!.click();
		await until(() => button(m.detail_link_confirm_button()) !== null, 'the answer');
	}

	it('with the switch on, names the video as one and warns of a pick short of its last episode', async () => {
		serveJoined(true);
		await openPicker();
		const dialog = () => target.querySelector('dialog')!;
		await until(
			() =>
				(dialog().textContent ?? '').includes(
					m.detail_link_dialog_body_range({ range: '6–7', title: TITLE })
				),
			`the picker naming the video as one: ${dialog().textContent}`
		);
		await pickTheShorts();
		expect(dialog().textContent).toContain(
			m.detail_link_warning_episodes({ range: '6–7', count: '6' })
		);
	});

	// The special's own listing, played to episode 5 and recorded as
	// the page's show: the page's Play continues it, at 6.
	const PLAYED_SPECIAL: HistoryEntry = {
		ep_no: '5',
		id: 'listing:black-clover-special-1',
		title: GUESS_TITLE,
		kitsu_id: GUESS
	};

	it('with the switch on, its Play names the video as one, as its tile does', async () => {
		serveJoined(true);
		rows = [...rows, PLAYED_SPECIAL];
		await openShowPage(GUESS);
		await until(
			() => button(m.detail_play_button_resume_range({ range: '6–7' })) !== null,
			'Play naming episodes 6–7'
		);
	});

	it('with the switch off, its Play names episode 6', async () => {
		serveJoined(false);
		rows = [...rows, PLAYED_SPECIAL];
		await openShowPage(GUESS);
		await until(
			() => button(m.detail_play_button_resume({ episode: '6' })) !== null,
			'Play naming episode 6'
		);
	});

	it('with the switch off, names episode 6 and gives no warning of a show that lists it', async () => {
		serveJoined(false);
		await openPicker();
		const dialog = () => target.querySelector('dialog')!;
		expect(dialog().textContent).toContain(
			m.detail_link_dialog_body({ episode: '6', title: TITLE })
		);
		await pickTheShorts();
		expect(dialog().querySelector('.ls-warnings')).toBeNull();
	});
});

describe('the episode the picker names for a row the page does not resume', () => {
	// No row records the show, so the page resumes none, and the picker
	// asks where the card's line goes itself, as the page's Play would.
	// The card's row finished the extra 6.5, which a source lists beside
	// a file it keeps, in the sub, as holding 6 and 7: on from 6.5 is 7,
	// inside that file. The steps route reads the file only for an ask
	// naming the show, in the audio it names (the sub when it names
	// none), for the numbered copy, and the card's own Continue names
	// it: with the switch on it goes past the file, to 8, and the picker
	// names 8 too. With the switch off, or in the dub, 7.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function serveRows(on: boolean) {
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		// A backend launched in this switch state: no steps answer kept
		// from another case is taken again.
		factsSeen(`unresumed-${on}-before`);
		factsSeen(`unresumed-${on}`);
		rows = [{ ep_no: '6.5', id: CARD, title: TITLE }];
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				const steps = fakeSteps(body.asks).map((answer, i) => {
					const ask = body.asks[i];
					const past =
						on &&
						ask.kitsu_id === GUESS &&
						ask.mode !== 'dub' &&
						(ask.version == null || ask.version === 'standard') &&
						ask.last_watched === 6.5;
					return past ? { ...answer, resume: { ...answer.resume, episode: 8 } } : answer;
				});
				return HttpResponse.json<StepsAnswers>({ steps });
			})
		);
	}

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	async function pickerBody(): Promise<string> {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		const dialog = () => target.querySelector('dialog')!.textContent ?? '';
		await until(() => /\d/.test(dialog()), 'the episode named');
		return dialog();
	}

	it('with the switch on, names the episode past the file, as the card’s Continue does', async () => {
		serveRows(true);
		const body = await pickerBody();
		expect(body).toContain(m.detail_link_dialog_body({ episode: '8', title: TITLE }));
	});

	it('with the switch on and the page in the dub, names the episode after the extra, the file kept in the sub alone', async () => {
		// The page's own audio is the dub: the picker asks where the row's
		// Continue goes in it, and the file kept in the sub is not read.
		rememberAudio(GUESS, 'dub');
		serveRows(true);
		const body = await pickerBody();
		expect(body).toContain(m.detail_link_dialog_body({ episode: '7', title: TITLE }));
	});

	it('with the switch off, names the episode after the extra', async () => {
		serveRows(false);
		const body = await pickerBody();
		expect(body).toContain(m.detail_link_dialog_body({ episode: '7', title: TITLE }));
	});
});

describe('the picker, by keyboard and while it links', () => {
	it('gives focus back to Change when closed', async () => {
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await until(() => !button(m.detail_link_change())!.disabled, 'Change offered');
		const change = button(m.detail_link_change())!;
		change.focus();
		change.click();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		// Escape where focus is, as a key press is.
		(document.activeElement ?? document.body).dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		await until(() => target.querySelector('dialog') === null, 'the picker to close');
		await until(() => document.activeElement === button(m.detail_link_change()), 'focus on Change');
	});

	it('gives focus back to Change when closed, though focus had left it as the picker opened', async () => {
		// Focus can be off Change as the picker opens: a press that waits
		// for the row Play goes on from disables Change under a busy
		// overlay, which may leave nothing focused once it goes. Focus
		// still comes back to Change.
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await until(() => !button(m.detail_link_change())!.disabled, 'Change offered');
		(document.activeElement as HTMLElement | null)?.blur();
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		(document.activeElement ?? document.body).dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		await until(() => target.querySelector('dialog') === null, 'the picker to close');
		await until(() => document.activeElement === button(m.detail_link_change()), 'focus on Change');
	});

	it('says it is linking while the link is out', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		server.use(
			http.post(`${API_BASE}/api/history/link`, async ({ request }) => {
				const body = (await request.json()) as { card: string; rows: string[]; kitsu_id: string };
				linkCalls.push(body);
				await held;
				return HttpResponse.json<LinkOutcome>({ kitsu_id: body.kitsu_id, linked: [] });
			})
		);
		await linkToTheRightShow();
		await until(() => button(m.detail_link_linking()) !== null, 'the linking label');
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the show page');
	});
});

describe('from Home to a relinked card', () => {
	it('a guessed card’s play leads up to its show page, which relinks the card', async () => {
		// Home: the guessed card, shown as the guess.
		setUrl('/');
		app = mount(HomePage, { target });
		const card = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
				(b.textContent ?? '').includes(GUESS_TITLE)
			) ?? null;
		await until(() => card() !== null, 'the guessed card');
		card()!.click();
		await until(() => FakeEventSource.instances.length > 0, "the card's play");
		FakeEventSource.instances[0].dispatch(
			'done',
			JSON.stringify({
				session_id: 's-1',
				media_url: `${API_BASE}/s/s-1/file.mp4`,
				media_kind: 'mp4'
			})
		);
		await until(
			() => String(vi.mocked(goto).mock.calls.at(-1)?.[0] ?? '').startsWith(`/play/${GUESS}`),
			'the player'
		);
		const played = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://app.test');
		expect(played.searchParams.get('guess')).toBe('1');
		unmount(app);
		app = null;

		// The player: its link up to the show page carries the card's row.
		setParams({ id: GUESS });
		app = mount(PlayPage, { target });
		const up = () => target.querySelector<HTMLAnchorElement>('a.np-link');
		await until(() => (up()?.textContent ?? '').includes(GUESS_TITLE), 'the now-playing link');
		await settle();
		const href = new URL(up()!.getAttribute('href') ?? '', 'http://app.test');
		expect(href.pathname).toBe(`/anime/${GUESS}`);
		expect(href.searchParams.get('guessed')).toBe(CARD);
		unmount(app);
		app = null;

		// The show page: the line, Change, the right show, Link.
		await openShowPage(GUESS, Object.fromEntries(href.searchParams));
		await until(hasNote, 'the matched-from line');
		await pressChange();
		const right = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('dialog li button')).find((b) =>
				/^Black Clover\s+2017\b/.test((b.textContent ?? '').trim())
			);
		await until(() => right() !== undefined, 'the right show among the candidates');
		right()!.click();
		await until(() => {
			const link = button(m.detail_link_confirm_button());
			return link !== null && !link.disabled;
		}, 'the Link button');
		button(m.detail_link_confirm_button())!.click();
		await until(() => linkCalls.length === 1, 'the link');
		expect(linkCalls[0]).toEqual({ card: CARD, rows: [CARD, HIDDEN], kitsu_id: RIGHT });

		// Home again: the card is the right show.
		expect(await homeCards()).toEqual([TITLE]);
	});
});

describe('a show page on screen when a link answers elsewhere', () => {
	// A link can answer after the page it was made on was left — a pick
	// on the player saved once the viewer went to a show page. The page
	// on screen reads its history again, so its Continue follows the rows.
	it("reads the show's history again, and Continue comes with the link", async () => {
		await openShowPage(RIGHT);
		await until(
			() => (target.textContent ?? '').includes(m.detail_play_button_episode_one()),
			'Play from episode 1'
		);
		await appLinkDeps().link(CARD, [CARD, HIDDEN], RIGHT);
		await until(
			() => (target.textContent ?? '').includes(m.detail_play_button_continue()),
			'Continue from the linked rows'
		);
	});

	it("keeps Continue gone when the page's first lookup, sent before a link moved the rows away, answers after it", async () => {
		rows = rows.map((r) => ({ ...r, kitsu_id: RIGHT }));
		// The page's first lookup reads the rows as they are, then is held.
		let releaseFirst: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let asks = 0;
		server.use(
			http.get(`${API_BASE}/api/history/by-kitsu/:id`, async ({ params }) => {
				const found = rows.find((r) => r.kitsu_id === params.id) ?? null;
				if (++asks === 1) await held;
				return HttpResponse.json<HistoryRowByKitsu | null>(found);
			})
		);
		await openShowPage(RIGHT);
		await until(() => asks === 1, "the page's first lookup");
		// A link elsewhere records the rows as another show.
		await appLinkDeps().link(CARD, [CARD, HIDDEN], GUESS);
		// The link's own lookup has answered, an empty answer asked twice
		// ($lib/detail/resume-lookup), before the first one does.
		await until(() => asks === 3, "the link's lookup");
		const first = fetches.sent.find((f) => f.path === `/api/history/by-kitsu/${RIGHT}`);
		await settle((f) => f === first);
		releaseFirst();
		await settle();
		expect(target.textContent).not.toContain(m.detail_play_button_continue());
		expect(target.textContent).toContain(m.detail_play_button_episode_one());
	});
});

describe('the audio a correction from the show page carries', () => {
	it('is the shown show’s own before the settings have arrived', async () => {
		rememberAudio(GUESS, 'dub');
		let answer!: () => void;
		const opened = new Promise<void>((resolve) => (answer = resolve));
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await opened;
				return HttpResponse.json<Config>(appConfig());
			})
		);
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		const row = () =>
			Array.from(target.querySelectorAll('dialog li button')).find((b) =>
				/^Black Clover\s+2017\b/.test((b.textContent ?? '').trim())
			) as HTMLButtonElement | undefined;
		await until(() => row() !== undefined, 'the right show among the candidates');
		row()!.click();
		await until(
			() => button(m.detail_link_confirm_button())?.disabled === false,
			'the Link button'
		);
		button(m.detail_link_confirm_button())!.click();
		await until(() => linkCalls.length === 1, 'the link');
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the page of the right show');
		expect(storedAudio(RIGHT)).toBe('dub');
		answer();
	});

	it('is the shown show’s, even when the link answers on another show’s page', async () => {
		rememberAudio(GUESS, 'dub');
		rememberAudio('777', 'sub');
		let release: () => void = () => {};
		const saved = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			http.post(`${API_BASE}/api/history/link`, async () => {
				await saved;
			})
		);
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await pressChange();
		await until(() => target.querySelector('dialog') !== null, 'the picker');
		const row = () =>
			Array.from(target.querySelectorAll('dialog li button')).find((b) =>
				/^Black Clover\s+2017\b/.test((b.textContent ?? '').trim())
			) as HTMLButtonElement | undefined;
		await until(() => row() !== undefined, 'the right show among the candidates');
		row()!.click();
		await until(
			() => button(m.detail_link_confirm_button())?.disabled === false,
			'the Link button'
		);
		button(m.detail_link_confirm_button())!.click();
		// Another show's page opens while the link is out.
		setUrl('/anime/777');
		setParams({ id: '777' });
		release();
		await until(() => linkCalls.length === 1, 'the link');
		await until(() => storedAudio(RIGHT) !== undefined, 'the audio carried');
		expect(storedAudio(RIGHT)).toBe('dub');
	});
});

describe('the change-show picker, opened while the page goes', () => {
	it('opens nothing once a navigation away started while its episode was asked', async () => {
		// The page resumes a row of its own, newer than the card's line:
		// the picker opens where the page's Play goes, and the question
		// for that is held. Episode 7, which no other case here stands
		// at: answers are kept for the session, and a kept one is not
		// asked again.
		rows = [
			...rows,
			{ ep_no: '7', id: 'listing:black-clover-special-1', title: GUESS_TITLE, kitsu_id: GUESS }
		];
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = 0;
		forgetNavigationListeners();
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				// Where the page's Play goes, from the row it resumes: only
				// that is held. The picker's own question is the line's, at 5.
				if (body.asks.some((a) => a.kitsu_id === GUESS && a.last_watched === 7)) {
					asked += 1;
					await held;
				}
				return HttpResponse.json<StepsAnswers>({ steps: fakeSteps(body.asks) });
			})
		);
		await openShowPage(GUESS, { guessed: CARD });
		await until(hasNote, 'the matched-from line');
		await until(() => asked > 0, 'the question where Continue goes');
		await pressChange();
		startNavigation();
		release();
		await settle();
		expect(target.querySelector('dialog')).toBeNull();
	});
});

for (const on of [false, true]) {
	describe(`Change, pressed before the page has read its history row, with the switch ${on ? 'on' : 'off'}`, () => {
		// The page's own first read of its history row is held. A press of
		// Change waits for it, held, as Play's does, so the picker names
		// where the page's Play goes from that row rather than the card's
		// line. A read that fails lets it open on the card's line, as for a
		// page that resumes no row; a read still out past the wait's bound
		// opens nothing, and says so. Episode 9, which no other case here
		// stands at: answers are kept for the session.
		// Each case runs with the video sources' switch off and on. The
		// answers kept for the session are let go before each case, so the
		// switch-on run of a case is not answered by its switch-off run's.
		type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
		let bridge: FlagsBridge['aniGui'] | null = null;
		let release: () => void = () => {};
		beforeEach(() => {
			factsSeen(`early-history-read-${on}-before`);
			factsSeen(`early-history-read-${on}`);
			if (!on) return;
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		});
		afterEach(() => {
			release();
			if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
			bridge = null;
		});

		function holdFirstRead(fails: boolean) {
			rows = [
				...rows,
				{ ep_no: '9', id: 'listing:black-clover-special-1', title: GUESS_TITLE, kitsu_id: GUESS }
			];
			const held = new Promise<void>((r) => (release = r));
			let asked = false;
			server.use(
				http.get(`${API_BASE}/api/history/by-kitsu/:id`, async ({ params }) => {
					asked = true;
					await held;
					if (fails) return new HttpResponse(null, { status: 500 });
					return HttpResponse.json<HistoryRowByKitsu | null>(
						rows.find((r) => r.kitsu_id === params.id) ?? null
					);
				})
			);
			return () => asked;
		}

		async function pressedWhileOut(asked: () => boolean, held: boolean): Promise<string> {
			await openShowPage(GUESS, { guessed: CARD });
			await until(hasNote, 'the matched-from line');
			await until(asked, 'the history row asked');
			await pressChange();
			if (held) await until(() => button(m.detail_link_change())!.disabled, 'Change held');
			release();
			await until(() => target.querySelector('dialog') !== null, 'the picker');
			return target.querySelector('dialog')!.textContent ?? '';
		}

		it("opens on where the page's Play goes from the row read", async () => {
			const asked = holdFirstRead(false);
			expect(await pressedWhileOut(asked, true)).toContain(
				m.detail_link_dialog_body({ episode: '10', title: TITLE })
			);
		});

		it('opens nothing when the read is still out past the wait, and says so', async () => {
			// Opening would name the card's line, as for a page that resumes no
			// row, where the page's Play goes on to 10. The clock is faked from
			// the mount, running on its own, so the case can step it past the
			// wait's bound.
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				const asked = holdFirstRead(false);
				await openShowPage(GUESS, { guessed: CARD });
				await until(hasNote, 'the matched-from line');
				await until(asked, 'the history row asked');
				await pressChange();
				await until(() => button(m.detail_link_change())!.disabled, 'Change held');
				await vi.advanceTimersByTimeAsync(16_000);
				await until(
					() => target.querySelector('dialog') !== null || checkFailed(),
					'the press to end'
				);
				expect(target.querySelector('dialog')).toBeNull();
				expect(checkFailed()).toBe(true);
				expect(button(m.detail_link_change())!.disabled).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});

		it("opens on the card's line when the read fails", async () => {
			// Pinned as it is: that the press waits for a read that fails is
			// the case above.
			const asked = holdFirstRead(true);
			expect(await pressedWhileOut(asked, false)).toContain(
				m.detail_link_dialog_body({ episode: '6', title: TITLE })
			);
		});
	});
}
