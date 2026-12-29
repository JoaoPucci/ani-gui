// Acceptance: a guessed Continue card's own ways to the change-show
// picker, on Home.
//
// A guessed card carries, on hover or keyboard focus only, a "Not what
// you watched?" pill with the ≈ mark at the corner the delete chip leaves
// free; a card whose show the row recorded carries none, and no card
// carries an always-on mark. The pill opens the picker in place, and a
// link reads the cards again where they stand. Black Clover's guess —
// Kitsu's one-episode Jump Festa special — is not on the streaming
// source, so its resume fails on Home and never reaches the player: the
// failed resume says the show was guessed and offers "Pick the right
// show" beside "Got it", with focus on the offer.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig, homeHandlers, kitsuRef } from './home-handlers';
import { linkBackend, linkBackendHandlers, type LinkBackend } from './link-backend';
import { afterRead, watchPageFetches, type PageFetch } from './page-fetches';
import { forgetNavigationListeners, startNavigation } from './navigation';
import { cardLines } from '../../src/test/link-rules-fake';
import { appLinkDeps } from '../../src/lib/history/link-deps';
import type { CardLineRow } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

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
// The steps reader is the app's own, asked again after waits shortened
// for the cases where the steps route fails (the same three waits).
// A check out this long finds the site down: long enough that no case's
// own setup, however slow its run, reaches it unless it moves the clock.
vi.mock('$lib/history/site-stall', () => ({ STALL_MS: 60_000 }));
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(availabilitySteps, [5, 5, 5]) };
});

import HomePage from '../../src/routes/+page.svelte';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { isModalOpen } from '../../src/lib/components/modal-layer';
import { rememberAudio, storedAudio } from '../../src/lib/play/audio-choice';
import { CHECK_BOUND_MS } from '../../src/lib/availability/check-bound';
import { STALL_MS } from '../../src/lib/history/site-stall';
import type {
	AiringStatus,
	AvailabilityResponse,
	CardLine,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	LinkCandidate,
	LinkOutcome,
	LinkVerdict
} from '../../src/lib/api';
import { errorAnswer, availabilityAnswer } from '../answers';
import { episodeAnswer } from '../../src/lib/testing/wire-answers';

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

const BC_TITLE = 'Black Clover';
/** Kitsu's one-episode special, the guess for Black Clover's card. */
const BC_GUESS = '12625';
const BC_GUESS_TITLE = 'Black Clover: Jump Festa 2016 Special';
/** The TV series the card really is. */
const BC_RIGHT = '13209';
const BC_RIGHT_TITLE = 'Black Clover (TV)';
const BC_CARD = 'listing:black-clover-949';
/** A retired provider's bare row of the same listing, hidden behind the card. */
const BC_HIDDEN = 'black-clover-77';

const JOJO_TITLE = "JoJo's Bizarre Adventure";
const JOJO_GUESS = '7158';
const JOJO_GUESS_TITLE = 'JoJo no Kimyou na Bouken (TV)';
const JOJO_RIGHT = '4013';
const JOJO_RIGHT_TITLE = 'JoJo no Kimyou na Bouken (2000)';
const JOJO_CARD = 'listing:jojos-bizarre-adventure-2000-5182';
const JOJO_PLAYED = 'listing:jojos-bizarre-adventure-2012-708';

/** A show the row recorded: its card is no guess. */
const KNOWN = 'listing:gintama-1237';
const KNOWN_ID = '818';

let backend: LinkBackend;
let fetches: ReturnType<typeof watchPageFetches>;
let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

function show(id: string) {
	const shows: Record<string, ReturnType<typeof kitsuRef>> = {
		[BC_GUESS]: { ...kitsuRef(BC_GUESS, BC_GUESS_TITLE, 1), subtype: 'special' },
		[BC_RIGHT]: { ...kitsuRef(BC_RIGHT, BC_RIGHT_TITLE, 170), titles: { en: BC_TITLE } },
		[JOJO_GUESS]: { ...kitsuRef(JOJO_GUESS, JOJO_GUESS_TITLE, 26), titles: { en: JOJO_TITLE } },
		[JOJO_RIGHT]: {
			...kitsuRef(JOJO_RIGHT, JOJO_RIGHT_TITLE, 13),
			titles: { en: JOJO_TITLE },
			subtype: 'OVA'
		},
		[KNOWN_ID]: kitsuRef(KNOWN_ID, 'Gintama', 201)
	};
	return shows[id];
}

function serve() {
	server.use(
		...homeHandlers({}, [
			...linkBackendHandlers(backend),
			// The JoJo card's own row leads here, watched last, and the
			// 2012 listing's row hides behind it. The case where the 2012
			// row was written by the card's own guessed play, and watched
			// later, is below ("the line clicked").
			http.get(`${API_BASE}/api/watched-at`, () =>
				HttpResponse.json<Record<string, number>>({ [JOJO_CARD]: 2_000, [JOJO_PLAYED]: 1_000 })
			),
			http.get(`${API_BASE}/api/title-match`, ({ request }) => {
				const title = new URL(request.url).searchParams.get('title') ?? '';
				if (title.startsWith(BC_TITLE)) return HttpResponse.json<string | null>(BC_GUESS);
				if (title.startsWith(JOJO_TITLE)) return HttpResponse.json<string | null>(JOJO_GUESS);
				return HttpResponse.json<string | null>(null);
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
			http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				if (query.toLowerCase().startsWith('black clover')) {
					return HttpResponse.json<KitsuAnimeRef[]>([show(BC_GUESS), show(BC_RIGHT)]);
				}
				if (query.includes('2000'))
					return HttpResponse.json<KitsuAnimeRef[]>([show(JOJO_RIGHT), show(JOJO_GUESS)]);
				if (query.toLowerCase().startsWith('jojo'))
					return HttpResponse.json<KitsuAnimeRef[]>([show(JOJO_GUESS)]);
				return HttpResponse.json<KitsuAnimeRef[]>([]);
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
		])
	);
}

beforeEach(() => {
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	for (const t of toastStore.items) toastStore.dismiss(t.id);
	fetches = watchPageFetches();
	backend = linkBackend([
		{ ep_no: '1', id: BC_CARD, title: BC_TITLE },
		{ ep_no: '1', id: BC_HIDDEN, title: BC_TITLE },
		{ ep_no: '2', id: JOJO_PLAYED, title: JOJO_TITLE },
		{ ep_no: '1', id: JOJO_CARD, title: JOJO_TITLE },
		{ ep_no: '5', id: KNOWN, title: 'Gintama', kitsu_id: KNOWN_ID }
	]);
	serve();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	vi.useRealTimers();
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
/** The availability probes the page has sent for `kitsuId`, counted as
 *  it sends them. */
const probesSent = (kitsuId: string) =>
	fetches.sent.filter(
		(f) => f.method === 'POST' && f.path === '/api/availability' && f.body.kitsu_id === kitsuId
	).length;
const probeFor =
	(...ids: string[]) =>
	(f: PageFetch) =>
		f.method === 'POST' && f.path === '/api/availability' && ids.includes(String(f.body.kitsu_id));
const cell = (row: string) =>
	target.querySelector<HTMLElement>(`.resume-cell[data-entry-id="${CSS.escape(row)}"]`);
const pill = (row: string) => cell(row)?.querySelector<HTMLButtonElement>('.resume-link') ?? null;
const showLine = (row: string) => cell(row)?.querySelector('.resume-show')?.textContent ?? '';
const dialog = () => target.querySelector('dialog');
const button = (label: string, within: ParentNode = target) =>
	Array.from(within.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').trim().includes(label)
	) ?? null;
const toastWith = (message: string) => toastStore.items.find((t) => t.message === message);

/** The video sources' switch in the state `on` names for this case, and
 *  a backend launched in it: no steps answer kept from another case is
 *  taken again. */
function switchFor(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	const w = window as unknown as FlagsBridge;
	const bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
	onTestFinished(() => {
		w.aniGui = bridge;
	});
}

/** `holding`: the first load's requests the case holds on purpose. */
/** Home, its cards drawn. A card whose check `holding` holds names
 *  nothing yet ($lib/history/checked-rows.svelte): `waiting` names its
 *  row, or rows, each waited for as a matched card. */
async function openHome(holding?: (f: PageFetch) => boolean, waiting?: string | string[]) {
	app = mount(HomePage, { target });
	const drawn = (row: string, title: string) =>
		[waiting].flat().includes(row)
			? cell(row)?.querySelector('button.resume-card') != null
			: showLine(row).includes(title);
	await until(
		() =>
			drawn(BC_CARD, BC_GUESS_TITLE) &&
			drawn(JOJO_CARD, JOJO_GUESS_TITLE) &&
			drawn(KNOWN, 'Gintama'),
		'the Continue cards'
	);
	await settle(holding);
}

/** Link `row`'s card to `title` from the picker its failed resume
 *  offers: the way to link a card whose check is still out, as its pill
 *  waits for that check ($lib/history/checked-rows.svelte). The click
 *  reads the show's count on its own. */
async function linkFromFailedResume(row: string, title: string) {
	const before = FakeEventSource.instances.length;
	cell(row)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
	await until(() => FakeEventSource.instances.length > before, 'the resume play stream');
	FakeEventSource.instances
		.at(-1)!
		.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
	await until(
		() => target.querySelector('[role="alertdialog"]') !== null,
		'the failed resume overlay'
	);
	const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
	await until(() => button(m.home_link_pick_button(), overlay) !== null, 'the pick button');
	button(m.home_link_pick_button(), overlay)!.click();
	await until(() => dialog()?.open === true, 'the picker');
	await pickAndLink(title);
}

/** A search typed into the open picker, and sent. */
function searchPicker(query: string) {
	const input = dialog()!.querySelector<HTMLInputElement>('input[type="search"]')!;
	input.value = query;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	input.form!.requestSubmit();
}

async function pickAndLink(title: string) {
	const row = () =>
		Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
			(b.textContent ?? '').includes(title)
		);
	await until(() => row() !== undefined, `${title} among the candidates`);
	row()!.click();
	await until(() => !button(m.detail_link_confirm_button())?.disabled, 'the Link button');
	button(m.detail_link_confirm_button())!.click();
	await until(() => backend.linkCalls.length > 0, 'the link');
}

describe("a guessed Continue card's pill", () => {
	it('is on guessed cards only, with the ≈ mark, and no card carries an always-on mark', async () => {
		await openHome();
		// Home's own words, tied to what the user watched: "Not this show?"
		// on Home did not say compared to what. The ≈ mark is hidden from
		// assistive tech, so the words are the button's whole name.
		expect(pill(BC_CARD)?.textContent?.trim()).toBe(m.home_link_not_watched());
		expect(pill(BC_CARD)?.getAttribute('aria-label')).toBeNull();
		expect(pill(BC_CARD)!.querySelector('svg[data-guess-mark]')?.getAttribute('aria-hidden')).toBe(
			'true'
		);
		expect(pill(JOJO_CARD)).not.toBeNull();
		expect(pill(KNOWN)).toBeNull();
		// The mark is the pill's alone.
		for (const card of target.querySelectorAll('.resume-card')) {
			expect(card.querySelector('[data-guess-mark]')).toBeNull();
		}
	});

	it('opens the picker in place, on the card it was made from', async () => {
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		const text = dialog()!.textContent ?? '';
		expect(text).toContain(m.detail_link_dialog_title());
		// The card offers episode 2 (the row is at 1): the picker says so,
		// with the title the history saved.
		expect(text).toContain(m.detail_link_dialog_body({ episode: '2', title: BC_TITLE }));
		// No show page is open: the guess is the one on the card.
		await until(
			() => (dialog()!.textContent ?? '').includes(m.home_link_on_card()),
			'the current show labelled'
		);
		expect(dialog()!.textContent).not.toContain(m.detail_link_shown_now());
		expect(goto).not.toHaveBeenCalled();
	});

	it('opens nothing once a navigation away started before the card was read', async () => {
		forgetNavigationListeners();
		await openHome();
		pill(BC_CARD)!.click();
		// The click waits for the card's lines and steps, however soon
		// they are in: the viewer follows a link meanwhile.
		startNavigation();
		await settle();
		expect(dialog()?.open ?? false).toBe(false);
	});

	it('moves focus to Link on a pick, and back to the picked row on Back', async () => {
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		const rowOf = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(BC_RIGHT_TITLE)
			);
		await until(() => rowOf() !== undefined, 'the series among the candidates');
		const id = rowOf()!.dataset.id!;
		rowOf()!.click();
		await until(
			() => document.activeElement === button(m.detail_link_confirm_button()),
			'focus on Link'
		);
		button(m.detail_link_back_button())!.click();
		await until(
			() =>
				document.activeElement === dialog()?.querySelector(`button[data-id="${CSS.escape(id)}"]`),
			"focus on the picked show's row"
		);
		expect(id).toBe(BC_RIGHT);
	});

	it("links the card's listing and reads the card again where it stands", async () => {
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(BC_RIGHT_TITLE);
		// The card's own row and the bare row of its listing.
		expect(backend.rows.filter((r) => r.kitsu_id === BC_RIGHT).map((r) => r.id)).toEqual([
			BC_CARD,
			BC_HIDDEN
		]);
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the card as the linked show');
		expect(goto).not.toHaveBeenCalled();
		// The card keeps its pill, to change the show again.
		await until(() => pill(BC_CARD) !== null, 'the pill, to change it again');
	});

	it('says nothing was saved when a correction asked later saved first', async () => {
		server.use(
			http.post(`${API_BASE}/api/history/link`, async ({ request }) => {
				const body = (await request.json()) as { kitsu_id: string };
				backend.linkCalls.push(body as never);
				return HttpResponse.json<LinkOutcome>({
					kitsu_id: body.kitsu_id,
					linked: [],
					overtaken: true
				});
			})
		);
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(BC_RIGHT_TITLE);
		await until(() => dialog()?.open !== true, 'the picker closed');
		await settle();
		expect(toastWith(m.detail_link_done_toast({ title: BC_RIGHT_TITLE }))).toBeUndefined();
	});

	it('says the show was saved, with no Undo on the notice', async () => {
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(BC_RIGHT_TITLE);
		await until(
			() => toastWith(m.detail_link_done_toast({ title: BC_RIGHT_TITLE })) !== undefined,
			'the saved notice'
		);
		const toast = toastWith(m.detail_link_done_toast({ title: BC_RIGHT_TITLE }))!;
		expect(toast.actionLabel).toBeNull();
		expect(toast.onAction).toBeNull();
	});

	it('carries the card’s audio to the show picked for it, when that show has none', async () => {
		rememberAudio(BC_GUESS, 'dub');
		// The OVA's own choice differs from what JoJo's card plays in.
		rememberAudio(JOJO_RIGHT, 'dub');
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(BC_RIGHT_TITLE);
		await until(() => storedAudio(BC_RIGHT) !== undefined, 'the audio carried');
		expect(storedAudio(BC_RIGHT)).toBe('dub');
		// A show with its own choice keeps it.
		const linked = backend.linkCalls.length;
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, "JoJo's picker");
		await until(
			() =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).some((b) =>
					(b.textContent ?? '').includes(JOJO_RIGHT_TITLE)
				),
			'the OVA among the candidates'
		);
		Array.from(dialog()!.querySelectorAll<HTMLButtonElement>('li button'))
			.find((b) => (b.textContent ?? '').includes(JOJO_RIGHT_TITLE))!
			.click();
		await until(() => !button(m.detail_link_confirm_button())?.disabled, 'the Link button');
		button(m.detail_link_confirm_button())!.click();
		await until(() => backend.linkCalls.length > linked, 'the second link');
		await settle();
		expect(storedAudio(JOJO_RIGHT)).toBe('dub');
	});

	it('opens the picker past the check’s bound while the settings hang, naming no episode and linking nothing', async () => {
		// The card's check asks in the audio the settings name, so it waits
		// for them; the pill waits for the check, and past its bound opens
		// the picker naming no episode. Without one the candidates cannot
		// be measured, so none is offered and a search fails too: nothing
		// is linked, and no audio is carried, even once the settings land.
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		let answer!: () => void;
		const opened = new Promise<void>((resolve) => (answer = resolve));
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await opened;
				return HttpResponse.json<Config>(appConfig());
			})
		);
		await openHome((f) => f.path === '/api/settings', [BC_CARD, JOJO_CARD, KNOWN]);
		await until(() => pill(BC_CARD) !== null, 'the pill');
		pill(BC_CARD)!.click();
		await tick();
		expect(pill(BC_CARD)!.getAttribute('aria-busy')).toBe('true');
		await settle((f) => f.path === '/api/settings');
		expect(dialog()?.open).not.toBe(true);
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS + 100);
		await until(() => dialog()?.open === true, 'the picker');
		expect(dialog()!.textContent).toContain(
			m.detail_link_dialog_body_no_episode({ title: BC_TITLE })
		);
		const listed = () => dialog()!.querySelectorAll('li button').length;
		await until(
			() => (dialog()!.textContent ?? '').includes(m.detail_link_candidates_failed()),
			'the candidates to fail'
		);
		expect(listed()).toBe(0);
		answer();
		await settle();
		searchPicker(BC_RIGHT_TITLE);
		await settle();
		expect(dialog()!.textContent).toContain(m.detail_link_candidates_failed());
		expect(listed()).toBe(0);
		expect(backend.linkCalls).toEqual([]);
		expect(storedAudio(BC_RIGHT)).toBeUndefined();
	});

	for (const own of ['dub', undefined] as const) {
		it(`links, once the settings read has failed, carrying ${own ? 'the card’s own audio' : 'no audio for a card with none'}`, async () => {
			// The card's check asks in Sub once the read has failed, so the
			// pill opens on its episode and a link is made with no settings
			// ever in. What is carried is the card's own choice: the Sub the
			// failed read falls back on is no choice of the viewer's.
			if (own) rememberAudio(BC_GUESS, own);
			server.use(
				http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 }))
			);
			await openHome();
			pill(BC_CARD)!.click();
			await until(() => dialog()?.open === true, 'the picker');
			await pickAndLink(BC_RIGHT_TITLE);
			await until(
				() => toastWith(m.detail_link_done_toast({ title: BC_RIGHT_TITLE })) !== undefined,
				'the notice'
			);
			await settle();
			expect(storedAudio(BC_RIGHT)).toBe(own);
		});
	}

	it('links only the JoJo card, and the 2012 row comes out as a card of its own', async () => {
		await openHome();
		expect(cell(JOJO_PLAYED)).toBeNull();
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(JOJO_RIGHT_TITLE);
		expect(backend.linkCalls[0].card).toBe(JOJO_CARD);
		expect(backend.rows.find((r) => r.id === JOJO_CARD)?.kitsu_id).toBe(JOJO_RIGHT);
		expect(backend.rows.find((r) => r.id === JOJO_PLAYED)?.kitsu_id).toBeUndefined();
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		await until(
			() => showLine(JOJO_PLAYED).includes(JOJO_GUESS_TITLE),
			'the 2012 row as the 2012 series'
		);
	});
});

describe('a card linked while no check of its former show has answered', () => {
	// The background check of JoJo's guess never answers, and the card's
	// click cannot read the count either: the card has had no check when
	// it is linked from its failed resume. The link sends the OVA's own
	// check ($lib/history/linked-check), and the card names its episode
	// as the OVA once that lands.
	beforeEach(() => {
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id, background } = (await request.json()) as {
					kitsu_id?: string;
					background?: boolean;
				};
				if (kitsu_id === JOJO_GUESS) {
					if (background !== false) await new Promise<never>(() => {});
					return errorAnswer(500);
				}
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 26 })
				);
			})
		);
	});

	it('names its episode once linked', async () => {
		await openHome(probeFor(JOJO_GUESS), JOJO_CARD);
		await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
		await until(
			() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE),
			'the card as the OVA, naming its episode'
		);
	});
});

describe('a card linked on Home, checked for the show it is linked to', () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`names no episode until the linked show's probe lands, sent once for the link, with the switch ${on ? 'on' : 'off'}`, async () => {
			factsSeen(`linked-check-${on}-before`);
			factsSeen(`linked-check-${on}`);
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			// The guess's check never lands; its click reads no count. The
			// linked show's probe is held until `release`.
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			const linkedProbes: { background: boolean | undefined; linked: boolean }[] = [];
			server.use(
				http.post(`${API_BASE}/api/availability`, async ({ request }) => {
					const { kitsu_id, background } = (await request.json()) as {
						kitsu_id?: string;
						background?: boolean;
					};
					if (kitsu_id === JOJO_GUESS) {
						if (background !== false) await new Promise<never>(() => {});
						return errorAnswer(500);
					}
					if (kitsu_id === JOJO_RIGHT) {
						const linked = backend.linkCalls.length > 0;
						linkedProbes.push({ background, linked });
						if (linked) await held;
					}
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 26 })
					);
				})
			);
			const ep2 = m.home_resume_episode_label({ episode: 2 });
			const card = () => cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('button.resume-card')!;
			await openHome(probeFor(JOJO_GUESS), JOJO_CARD);
			await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
			await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
			await until(() => linkedProbes.some((p) => p.linked), "the linked show's probe");
			// Everything else the link set off is in and drawn: what the
			// card shows now it shows until the held probe lands.
			await settle(probeFor(JOJO_GUESS, JOJO_RIGHT));
			await afterRead();
			// Drawn as the linked show, waiting for its check: its artwork
			// and name, never a skeleton, and no episode.
			expect(card().textContent).not.toContain(ep2);
			expect(card().getAttribute('aria-busy')).toBe('true');
			expect(showLine(JOJO_CARD)).toContain(JOJO_RIGHT_TITLE);
			expect(card().querySelector('.resume-line-skeleton')).toBeNull();
			expect(card().querySelector('.resume-poster')?.getAttribute('data-look')).not.toBe('pending');
			expect(card().textContent).not.toContain(m.detail_play_unchecked());
			release();
			await until(() => card().textContent?.includes(ep2) ?? false, 'the card naming episode 2');
			await settle(probeFor(JOJO_GUESS));
			// The ordinary probe, sent once for the link.
			expect(linkedProbes.filter((p) => p.linked)).toEqual([{ background: true, linked: true }]);
		});
	}
});

describe('a card linked on Home, its check queued behind checks that never answer', () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`is drawn without a number past the bound from the link, its probe never sent, with the switch ${on ? 'on' : 'off'}`, async () => {
			factsSeen(`linked-queued-${on}-before`);
			factsSeen(`linked-queued-${on}`);
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			// Every card's background check hangs, which fills the lane the
			// linked show's probe goes in: it waits behind them, never sent.
			// The guess's click reads no count.
			server.use(
				http.post(`${API_BASE}/api/availability`, async ({ request }) => {
					const { background } = (await request.json()) as { background?: boolean };
					if (background !== false) await new Promise<never>(() => {});
					return errorAnswer(500);
				})
			);
			const card = () => cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('button.resume-card')!;
			const hung = (f: PageFetch) => probeFor(BC_GUESS, JOJO_GUESS, KNOWN_ID)(f);
			await openHome(hung, [BC_CARD, JOJO_CARD, KNOWN]);
			await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
			await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
			await settle(hung);
			expect(probesSent(JOJO_RIGHT)).toBe(0);
			expect(card().textContent).not.toContain(m.home_resume_next_episode());
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS + 100);
			await until(
				() => (card().textContent ?? '').includes(m.home_resume_next_episode()),
				'the linked card drawn without a number'
			);
			expect(card().textContent).not.toContain(m.detail_play_unchecked());
			expect(probesSent(JOJO_RIGHT)).toBe(0);
		});
	}
});

describe("a card linked on Home while its former show's check was out", () => {
	it("is given up at once when the former show's check fails: the site is down", async () => {
		factsSeen('linked-former-failed');
		let releaseFormer!: () => void;
		const former = new Promise<void>((r) => (releaseFormer = r));
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { background, kitsu_id } = (await request.json()) as {
					background?: boolean;
					kitsu_id?: string;
				};
				if (background === false) return errorAnswer(500);
				if (kitsu_id === JOJO_GUESS) {
					await former;
					return new HttpResponse(null, { status: 503 });
				}
				// The linked show's check hangs; the other rows' answer, so
				// no check of theirs stalls and finds the site down first.
				if (kitsu_id === JOJO_RIGHT) return new Promise<never>(() => {});
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 26 })
				);
			})
		);
		const card = () => cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('button.resume-card')!;
		await openHome(probeFor(JOJO_GUESS), JOJO_CARD);
		await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		expect(card().textContent).not.toContain(m.home_resume_next_episode());
		// The former show's check fails: what it says of the site stands,
		// and the linked card, waiting on the site, is given up.
		releaseFormer();
		await until(
			() => (card().textContent ?? '').includes(m.home_resume_next_episode()),
			'the linked card drawn without a number',
			2000
		);
	});

	it("is given up with the rest once the site is found down, after the former show's check landed", async () => {
		factsSeen('linked-former-landed');
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		// The guessed show's check is held, then answers; every other
		// background check hangs, the linked show's included, and the
		// guess's click reads no count.
		let releaseFormer!: () => void;
		const former = new Promise<void>((r) => (releaseFormer = r));
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { background, kitsu_id } = (await request.json()) as {
					background?: boolean;
					kitsu_id?: string;
				};
				if (background === false) return errorAnswer(500);
				if (kitsu_id === JOJO_GUESS) {
					await former;
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 26 })
					);
				}
				return new Promise<never>(() => {});
			})
		);
		const card = () => cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('button.resume-card')!;
		await openHome(probeFor(BC_GUESS, JOJO_GUESS, KNOWN_ID), [BC_CARD, JOJO_CARD, KNOWN]);
		await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		// The former show's check lands: it counts for nothing, and the
		// linked card still waits on the site.
		releaseFormer();
		await settle(probeFor(BC_GUESS, KNOWN_ID, JOJO_RIGHT));
		expect(card().textContent).not.toContain(m.home_resume_next_episode());
		// The checks still out stall: the site is found down, and the
		// linked card, waiting on it, is given up with the rest.
		await vi.advanceTimersByTimeAsync(STALL_MS + 100);
		await until(
			() => (card().textContent ?? '').includes(m.home_resume_next_episode()),
			'the linked card drawn without a number',
			2000
		);
	});
});

describe("a card linked on Home, its former show's episode read", () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`never draws the former show's episode as the linked show's, with the switch ${on ? 'on' : 'off'}`, async () => {
			factsSeen(`linked-episode-${on}-before`);
			factsSeen(`linked-episode-${on}`);
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			const GUESS_TWO = 'The Guess Episode Two';
			// The guess's episode 2 has a title; the linked show's page is
			// never answered.
			server.use(
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ params }) =>
					String(params.id) === JOJO_GUESS
						? HttpResponse.json<KitsuEpisode[]>([
								episodeAnswer({
									id: 'guess-2',
									number: 2,
									relative_number: 2,
									canonical_title: GUESS_TWO,
									thumbnail: { original: 'https://t/guess-2.jpg' }
								})
							])
						: String(params.id) === JOJO_RIGHT
							? new Promise<never>(() => {})
							: HttpResponse.json<KitsuEpisode[]>([])
				)
			);
			const text = () => cell(JOJO_CARD)?.textContent ?? '';
			const still = () =>
				cell(JOJO_CARD)?.querySelector('.resume-poster img')?.getAttribute('src') ?? '';
			const look = () =>
				cell(JOJO_CARD)?.querySelector<HTMLElement>('.resume-poster')?.dataset.look ?? null;
			const linkedPage = (f: PageFetch) => f.path === `/api/kitsu/episodes/${JOJO_RIGHT}`;
			await openHome();
			await until(() => text().includes(GUESS_TWO), "the guess's episode 2");
			// Every look the card is drawn in as the linked show.
			const drawnAsLinked: string[] = [];
			const record = () => {
				if (showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE))
					drawnAsLinked.push(`${look()} | ${still()} | ${text()}`);
			};
			const observer = new MutationObserver(record);
			observer.observe(target, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			});
			pill(JOJO_CARD)!.click();
			await until(() => dialog()?.open === true, 'the picker');
			await pickAndLink(JOJO_RIGHT_TITLE);
			await until(
				() =>
					showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE) &&
					cell(JOJO_CARD)?.querySelector('button.resume-card')?.getAttribute('aria-busy') ===
						'false',
				'the card as the OVA, its episode named'
			);
			// Drawn in its final look, everything the link set off in but
			// the linked show's page, which never answers.
			await until(() => look() !== null && look() !== 'pending', 'the card in its final look');
			await settle(linkedPage);
			await afterRead();
			observer.disconnect();
			record();
			expect(drawnAsLinked.length).toBeGreaterThan(0);
			expect(drawnAsLinked.filter((a) => a.includes(GUESS_TWO) || a.includes('guess-2'))).toEqual(
				[]
			);
		});
	}
});

describe('a card whose row moved on, read again by a link of another card', () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`reads the title and still of the episode it offers now, with the switch ${on ? 'on' : 'off'}`, async () => {
			factsSeen(`moved-row-${on}-before`);
			factsSeen(`moved-row-${on}`);
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			// Gintama's episodes, each by its title.
			server.use(
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ params }) =>
					HttpResponse.json<KitsuEpisode[]>(
						String(params.id) === KNOWN_ID
							? [6, 8].map((n) =>
									episodeAnswer({
										id: `gintama-${n}`,
										number: n,
										relative_number: n,
										canonical_title: `Gintama Episode Title ${n}`,
										thumbnail: { original: `https://t/gintama-${n}.jpg` }
									})
								)
							: []
					)
				)
			);
			const titled = (n: number) =>
				cell(KNOWN)?.textContent?.includes(`Gintama Episode Title ${n}`) ?? false;
			await openHome();
			await until(() => titled(6), "Gintama's episode 6 by its title");
			// A watch of Gintama's episode 7 lands after Home read its
			// history: a card's play, still resolving as the viewer left
			// Home and came back, marks its episode once it resolves.
			backend.rows = backend.rows.map((r) => (r.id === KNOWN ? { ...r, ep_no: '7' } : r));
			pill(JOJO_CARD)!.click();
			await until(() => dialog()?.open === true, 'the picker');
			await pickAndLink(JOJO_RIGHT_TITLE);
			await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
			// Its episode's title and still are read for the episode it
			// offers now.
			await until(() => titled(8), "Gintama's episode 8 by its title");
			const still = () => {
				const src = cell(KNOWN)?.querySelector('.resume-poster img')?.getAttribute('src');
				return src ? new URL(src).searchParams.get('url') : null;
			};
			await until(() => still() === 'https://t/gintama-8.jpg', "Gintama's episode 8 still");
		});
	}
});

describe('a card linked on Home to a show still airing', () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`never names the show it was linked away from while the linked show's schedule is read, with the switch ${on ? 'on' : 'off'}`, async () => {
			factsSeen(`linked-airing-${on}-before`);
			factsSeen(`linked-airing-${on}`);
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			const airingRight = { ...show(JOJO_RIGHT), status: 'current' };
			// The linked show's schedule is held until `release`.
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			let scheduleAsked = false;
			server.use(
				http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
					HttpResponse.json<KitsuAnimeRef>(
						String(params.id) === JOJO_RIGHT ? airingRight : show(String(params.id))
					)
				),
				http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
					const { query } = (await request.clone().json()) as { query: string };
					if (query.includes('2000'))
						return HttpResponse.json<KitsuAnimeRef[]>([airingRight, show(JOJO_GUESS)]);
					return undefined;
				}),
				http.get(`${API_BASE}/api/kitsu/airing/:id`, async ({ params }) => {
					if (String(params.id) !== JOJO_RIGHT) return undefined;
					scheduleAsked = true;
					await held;
					return HttpResponse.json<AiringStatus>({
						aired: 13,
						next_episode: null,
						next_airing_at: null,
						upcoming: []
					});
				})
			);
			await openHome(undefined, JOJO_CARD);
			await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
			// Matched to the linked show, its schedule out: never the
			// former show's name. Every name the card is drawn with, from
			// the schedule's ask until the card names the linked show, is
			// recorded.
			const shown: string[] = [];
			const record = () => {
				const line = showLine(JOJO_CARD);
				if (shown[shown.length - 1] !== line) shown.push(line);
			};
			const isSchedule = (f: PageFetch) => f.path === `/api/kitsu/airing/${JOJO_RIGHT}`;
			await until(() => scheduleAsked, "the linked show's schedule asked");
			record();
			const observer = new MutationObserver(record);
			observer.observe(target, { subtree: true, childList: true, characterData: true });
			// Everything else the link set off is in and drawn, the
			// schedule still out: the card names neither show yet. The
			// linked show's drawn with no wait for its schedule fails it.
			await settle(isSchedule);
			await afterRead();
			expect([...new Set(shown)]).toEqual(['']);
			release();
			await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
			observer.disconnect();
			record();
			// Neither while the schedule was out nor as it landed was the
			// former show named.
			expect(shown.filter((line) => line.includes(JOJO_GUESS_TITLE))).toEqual([]);
		});
	}
});

describe("a guessed card's pill, where the card's Continue goes cannot be asked", () => {
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});

	for (const on of [false, true]) {
		it(`shows it waits, then opens the picker naming no episode, with the switch ${on ? 'on' : 'off'}`, async () => {
			// A backend launched for this case: no steps answer kept from
			// another is taken again.
			factsSeen(`pill-unanswered-${on}-before`);
			factsSeen(`pill-unanswered-${on}`);
			if (on) {
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			}
			let asked = 0;
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, () => {
					asked += 1;
					return errorAnswer(500);
				})
			);
			app = mount(HomePage, { target });
			await until(
				() => pill(BC_CARD) !== null && asked >= 4,
				"the pill, the cards' question failed"
			);
			await settle();
			pill(BC_CARD)!.click();
			// Read once the page has drawn what the press changed.
			await tick();
			expect(pill(BC_CARD)!.getAttribute('aria-busy')).toBe('true');
			await until(() => dialog()?.open === true, 'the picker');
			expect(dialog()!.textContent).toContain(
				m.detail_link_dialog_body_no_episode({ title: BC_TITLE })
			);
			expect(pill(BC_CARD)?.getAttribute('aria-busy')).not.toBe('true');
		});
	}
});

describe('a card that stopped being a guess while Home was open', () => {
	it('drops its pill rather than open nothing', async () => {
		await openHome();
		// Linked from elsewhere since Home read the cards.
		backend.rows = backend.rows.map((r) =>
			r.id === JOJO_CARD ? { ...r, kitsu_id: JOJO_RIGHT } : r
		);
		pill(JOJO_CARD)!.click();
		await until(() => pill(JOJO_CARD) === null, 'the pill to go');
		expect(dialog()).toBeNull();
		// And it stays gone once the card is read again as the show the
		// row records: no one named it, so there is nothing to change.
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as its show');
		await settle();
		expect(pill(JOJO_CARD)).toBeNull();
	});

	it('gets its pill back once it shows the show a link from elsewhere named for it', async () => {
		await openHome();
		// A link made on an earlier visit lands now, naming the show: the
		// pill is clicked before the cards are read again, and the check
		// finds the named show, not the one shown.
		backend.rows = backend.rows.map((r) =>
			r.id === JOJO_CARD ? { ...r, kitsu_id: JOJO_RIGHT, named: true } : r
		);
		pill(JOJO_CARD)!.click();
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the named show');
		await settle();
		expect(dialog()).toBeNull();
		// The way to change it again, as on every line the user named.
		expect(pill(JOJO_CARD)).not.toBeNull();
	});

	it('keeps its pill when the check cannot read the history, and opens on the next click', async () => {
		await openHome();
		// The database is busy for the check's read, once.
		server.use(
			http.get(`${API_BASE}/api/history`, () => new HttpResponse(null, { status: 503 }), {
				once: true
			})
		);
		pill(JOJO_CARD)!.click();
		await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
		expect(pill(JOJO_CARD)).not.toBeNull();
		expect(dialog()?.open ?? false).toBe(false);
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
	});

	it("keeps its pill when Kitsu cannot answer the card's match, and says so", async () => {
		await openHome();
		// Kitsu fails every read while the check is out.
		let kitsuDown = true;
		const down = () => (kitsuDown ? new HttpResponse(null, { status: 503 }) : undefined);
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/:id`, down),
			http.post(`${API_BASE}/api/kitsu/search`, down),
			http.get(`${API_BASE}/api/title-match`, down)
		);
		pill(JOJO_CARD)!.click();
		await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
		expect(pill(JOJO_CARD)).not.toBeNull();
		expect(dialog()?.open ?? false).toBe(false);
		kitsuDown = false;
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
	});

	it('offers no pick on its failed resume', async () => {
		await openHome();
		backend.rows = backend.rows.map((r) => (r.id === BC_CARD ? { ...r, kitsu_id: BC_RIGHT } : r));
		cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		await settle();
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		expect(button(m.home_link_pick_button(), overlay)).toBeNull();
		expect(overlay.textContent).not.toContain(m.home_resume_guess_note({ title: BC_TITLE }));
	});
});

describe("a guessed card's failed resume", () => {
	async function failResume() {
		await openHome();
		const card = cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!;
		card.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		return target.querySelector<HTMLElement>('[role="alertdialog"]')!;
	}

	it('says the show was guessed and offers the picker, focused, beside Got it', async () => {
		const overlay = await failResume();
		expect(overlay.textContent).toContain(m.home_resume_guess_note({ title: BC_TITLE }));
		const pick = button(m.home_link_pick_button(), overlay)!;
		expect(pick.querySelector('svg[data-guess-mark]')).not.toBeNull();
		expect(button(m.errors_dismiss_default_label(), overlay)).not.toBeNull();
		await until(() => document.activeElement === pick, 'focus on Pick the right show');
	});

	it('offers the pick when its check cannot read the history, and the pick checks again', async () => {
		// The failure overlay's check, and the pick's own, find the
		// database busy.
		let busy = false;
		server.use(
			http.get(`${API_BASE}/api/history`, () =>
				busy ? new HttpResponse(null, { status: 503 }) : undefined
			)
		);
		await openHome();
		busy = true;
		const card = cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!;
		card.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		await until(() => button(m.home_link_pick_button(), overlay) !== null, 'the pick');
		button(m.home_link_pick_button(), overlay)!.click();
		await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
		expect(dialog()?.open ?? false).toBe(false);
		expect(pill(BC_CARD)).not.toBeNull();
	});

	it('shows the failure, with the pick, when its check never answers', async () => {
		// The resume's loading overlay used to stay up over it for good.
		let hung = false;
		let checks = 0;
		server.use(
			http.get(`${API_BASE}/api/history`, () => {
				if (!hung) return undefined;
				checks++;
				return new Promise<never>(() => {});
			})
		);
		await openHome();
		hung = true;
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
		cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(() => checks > 0, 'the check');
		expect(target.querySelector('[role="status"].backdrop')).not.toBeNull();

		await vi.advanceTimersByTimeAsync(5000);
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		expect(overlay.textContent).toContain(m.home_resume_guess_note({ title: BC_TITLE }));
		const pick = button(m.home_link_pick_button(), overlay);
		expect(pick).not.toBeNull();
		expect(target.querySelector('[role="status"].backdrop')).toBeNull();

		// The pick checks again, and says so when that never answers.
		const before = checks;
		pick!.click();
		await until(() => checks > before, 'the check again');
		await vi.advanceTimersByTimeAsync(5000);
		await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
		expect(dialog()?.open ?? false).toBe(false);
	});

	it('opens the picker from the overlay, which goes', async () => {
		const overlay = await failResume();
		button(m.home_link_pick_button(), overlay)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		expect(target.querySelector('[role="alertdialog"]')).toBeNull();
		await pickAndLink(BC_RIGHT_TITLE);
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the card as the linked show');
	});

	it('gives focus back to the card when the picker it opened closes', async () => {
		const overlay = await failResume();
		button(m.home_link_pick_button(), overlay)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		button(m.detail_link_cancel_button())!.click();
		await until(() => dialog() === null || dialog()?.open === false, 'the picker to close');
		const card = cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!;
		await until(() => document.activeElement === card, 'focus on the card');
	});

	it('closes on Got it, leaving the viewer on Home and the card as it was', async () => {
		const overlay = await failResume();
		button(m.errors_dismiss_default_label(), overlay)!.click();
		await until(() => target.querySelector('[role="alertdialog"]') === null, 'the overlay to go');
		await settle();
		expect(dialog()).toBeNull();
		expect(goto).not.toHaveBeenCalled();
		expect(backend.linkCalls).toEqual([]);
		expect(showLine(BC_CARD)).toContain(BC_GUESS_TITLE);
	});

	it('says nothing of a guess for a card whose show the row recorded', async () => {
		await openHome();
		cell(KNOWN)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		expect(button(m.home_link_pick_button(), overlay)).toBeNull();
		expect(overlay.textContent).not.toContain(m.home_resume_guess_note({ title: 'Gintama' }));
	});
});

describe('a card whose guessed play wrote a row on another listing stands for the line clicked', () => {
	// JoJo's 2000 card, guessed as the 2012 series, played the 2012
	// series, whose resolve landed on the 2012 listing and wrote that row
	// later than the card's own. The backend names the card that row
	// came from (`guessed_from`). The merged card still shows the latest
	// progress, and stands for the 2000 line: its pill, its failed resume
	// and its player all correct that line.
	beforeEach(() => {
		backend.rows = backend.rows.map((r) =>
			r.id === JOJO_PLAYED ? { ...r, guessed_from: JOJO_CARD } : r
		);
		server.use(
			http.get(`${API_BASE}/api/watched-at`, () =>
				HttpResponse.json<Record<string, number>>({ [JOJO_CARD]: 1_000, [JOJO_PLAYED]: 2_000 })
			)
		);
	});

	async function openMerged() {
		app = mount(HomePage, { target });
		await until(() => showLine(JOJO_PLAYED).includes(JOJO_GUESS_TITLE), 'the merged JoJo card');
		await settle();
		// One card for the two lines: the newer row's.
		expect(cell(JOJO_CARD)).toBeNull();
	}

	it('its pill links the 2000 line alone; then each line is a card of its own show', async () => {
		await openMerged();
		pill(JOJO_PLAYED)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(JOJO_RIGHT_TITLE);
		expect(backend.linkCalls[0].card).toBe(JOJO_CARD);
		expect(backend.linkCalls[0].rows).toEqual([JOJO_CARD]);
		expect(backend.rows.find((r) => r.id === JOJO_CARD)?.kitsu_id).toBe(JOJO_RIGHT);
		expect(backend.rows.find((r) => r.id === JOJO_PLAYED)?.kitsu_id).toBeUndefined();
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the 2000 line as the OVA');
		await until(
			() => showLine(JOJO_PLAYED).includes(JOJO_GUESS_TITLE),
			'the 2012 row as the 2012 series'
		);
	});

	it('its resume plays as a guess of the 2000 line, from the newer progress', async () => {
		await openMerged();
		cell(JOJO_PLAYED)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		const url = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x');
		expect(url.searchParams.get('guess_row')).toBe(JOJO_CARD);
		// The 2012 row is at episode 2: Continue goes on to 3.
		expect(url.searchParams.get('episode')).toBe('3');
	});

	it("its failed resume picks the 2000 line's show", async () => {
		await openMerged();
		cell(JOJO_PLAYED)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		await until(() => button(m.home_link_pick_button(), overlay) !== null, 'the pick button');
		button(m.home_link_pick_button(), overlay)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(JOJO_RIGHT_TITLE);
		expect(backend.linkCalls[0].card).toBe(JOJO_CARD);
		expect(backend.linkCalls[0].rows).toEqual([JOJO_CARD]);
	});

	// Codex review: the merged card keeps drawing the last answer while
	// one for changed rows fails, so its pill still stands for the 2000
	// line. A click must not act on the 2012 row instead: that would
	// relabel the 2012 listing and leave the line the pill stood for as
	// it was.
	describe('when the lines cannot be asked again after another card changed', () => {
		let linesUp = true;
		let linesAsked = 0;

		async function openWithLinesDown() {
			linesUp = true;
			linesAsked = 0;
			server.use(
				http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
					linesAsked++;
					if (!linesUp) return errorAnswer(500, { kind: 'internal', key: 'error.internal' });
					const { rows } = (await request.json()) as { rows: CardLineRow[] };
					return HttpResponse.json<Record<string, CardLine>>(cardLines(rows));
				})
			);
			await openMerged();
			await until(() => pill(JOJO_PLAYED) !== null, 'the merged card pill');
			linesUp = false;
			const asked = linesAsked;
			// Another card is linked, from anywhere: Home reads its cards
			// again and asks for their lines, which fail.
			await appLinkDeps().link(BC_CARD, [BC_CARD], BC_RIGHT);
			await until(
				() => showLine(BC_CARD).includes(BC_RIGHT_TITLE),
				'the Black Clover card relinked'
			);
			await until(() => linesAsked > asked, 'the lines asked again');
			await settle();
			// The pill still stands for the 2000 line, as last answered.
			expect(pill(JOJO_PLAYED)).not.toBeNull();
			expect(cell(JOJO_PLAYED)!.dataset.cardRow).toBe(JOJO_CARD);
		}

		it('its pill asks again, and says the card could not be checked rather than correct the 2012 row', async () => {
			await openWithLinesDown();
			const links = backend.linkCalls.length;
			const asked = linesAsked;
			pill(JOJO_PLAYED)!.click();
			await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
			expect(linesAsked).toBeGreaterThan(asked);
			await settle();
			expect(dialog()?.open ?? false).toBe(false);
			expect(backend.linkCalls.length).toBe(links);
			// The pill stays, to try again.
			expect(pill(JOJO_PLAYED)).not.toBeNull();
		});

		it('its pill corrects the 2000 line once the lines answer again', async () => {
			await openWithLinesDown();
			const links = backend.linkCalls.length;
			linesUp = true;
			pill(JOJO_PLAYED)!.click();
			await until(() => dialog()?.open === true, 'the picker');
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(JOJO_RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the OVA among the candidates');
			row()!.click();
			await until(() => !button(m.detail_link_confirm_button())?.disabled, 'the Link button');
			button(m.detail_link_confirm_button())!.click();
			await until(() => backend.linkCalls.length > links, 'the link');
			expect(backend.linkCalls.at(-1)!.card).toBe(JOJO_CARD);
			expect(backend.linkCalls.at(-1)!.rows).toEqual([JOJO_CARD]);
		});

		it('its pill corrects nothing when the answer that lands after the click names another line', async () => {
			// §16 review: a click waits for the answer out for changed rows,
			// and acted on whatever line it named, not the one clicked.
			let hold: Promise<void> | null = null;
			let release: () => void = () => {};
			let apart = false;
			let asked = 0;
			server.use(
				http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
					asked++;
					const { rows } = (await request.json()) as { rows: CardLineRow[] };
					if (hold) await hold;
					const lines = cardLines(rows);
					// The answer now: the 2012 row stands for itself, still correctable.
					if (apart) lines[JOJO_PLAYED] = { line: JOJO_PLAYED, correctable: true };
					return HttpResponse.json<Record<string, CardLine>>(lines);
				})
			);
			await openMerged();
			await until(() => pill(JOJO_PLAYED) !== null, 'the merged card pill');
			expect(cell(JOJO_PLAYED)!.dataset.cardRow).toBe(JOJO_CARD);
			hold = new Promise((r) => (release = r));
			apart = true;
			const before = asked;
			try {
				await appLinkDeps().link(BC_CARD, [BC_CARD], BC_RIGHT);
				await until(() => asked > before, 'the lines asked again');
				const links = backend.linkCalls.length;
				pill(JOJO_PLAYED)!.click();
				release();
				hold = null;
				await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
				await settle();
				expect(dialog()?.open ?? false).toBe(false);
				expect(backend.linkCalls.length).toBe(links);
			} finally {
				release();
				await settle();
			}
		});

		it('its pill opens no picker over a resume clicked while the lines were asked', async () => {
			// §16 review: the pill's click waits for the lines, and a resume
			// clicked meanwhile put its loading overlay up; the picker then
			// opened over it.
			let hold: Promise<void> | null = null;
			let release: () => void = () => {};
			let asked = 0;
			server.use(
				http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
					asked++;
					const { rows } = (await request.json()) as { rows: CardLineRow[] };
					if (hold) await hold;
					return HttpResponse.json<Record<string, CardLine>>(cardLines(rows));
				})
			);
			await openMerged();
			await until(() => pill(JOJO_PLAYED) !== null, 'the merged card pill');
			hold = new Promise((r) => (release = r));
			const before = asked;
			try {
				await appLinkDeps().link(BC_CARD, [BC_CARD], BC_RIGHT);
				await until(() => asked > before, 'the lines asked again');
				pill(JOJO_PLAYED)!.click();
				cell(JOJO_PLAYED)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
				release();
				hold = null;
				await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
				await settle();
				expect(dialog()?.open ?? false).toBe(false);
			} finally {
				release();
				await settle();
			}
		});

		it('its resume still plays, and its failure offers no pick it could not tie to the line', async () => {
			await openWithLinesDown();
			cell(JOJO_PLAYED)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
			await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
			FakeEventSource.instances
				.at(-1)!
				.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
			await until(
				() => target.querySelector('[role="alertdialog"]') !== null,
				'the failed resume overlay'
			);
			await settle();
			const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
			expect(button(m.home_link_pick_button(), overlay)).toBeNull();
		});
	});

	// A card's click waits for its line. An answer that never came held
	// the resume's loading overlay, with every card disabled, and the
	// pill, for good. The wait ends with Home's history wait
	// (HISTORY_WAIT_MS), as a failed ask.
	describe('when the lines are asked again after another card changed, and never answer', () => {
		let linesHang = false;
		const isLines = (f: PageFetch) => f.method === 'POST' && f.path === '/api/history/card-lines';

		async function openWithLinesHung() {
			linesHang = false;
			let linesAsked = 0;
			server.use(
				http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
					linesAsked++;
					if (linesHang) return new Promise<never>(() => {});
					const { rows } = (await request.json()) as { rows: CardLineRow[] };
					return HttpResponse.json<Record<string, CardLine>>(cardLines(rows));
				})
			);
			await openMerged();
			await until(() => pill(JOJO_PLAYED) !== null, 'the merged card pill');
			linesHang = true;
			const asked = linesAsked;
			await appLinkDeps().link(BC_CARD, [BC_CARD], BC_RIGHT);
			await until(
				() => showLine(BC_CARD).includes(BC_RIGHT_TITLE),
				'the Black Clover card relinked'
			);
			await until(() => linesAsked > asked, 'the lines asked again');
			await settle(isLines);
		}

		it('its pill gives up and says the card could not be checked', async () => {
			await openWithLinesHung();
			const links = backend.linkCalls.length;
			pill(JOJO_PLAYED)!.click();
			await until(() => toastWith(m.home_link_check_failed()) !== undefined, 'the notice');
			expect(dialog()?.open ?? false).toBe(false);
			expect(backend.linkCalls.length).toBe(links);
			expect(pill(JOJO_PLAYED)).not.toBeNull();
		});

		for (const on of [false, true]) {
			it(`its pill says nothing on the next page to a viewer who left meanwhile, with the switch ${on ? 'on' : 'off'}`, async () => {
				switchFor(on, 'pill-lines-hung-left');
				await openWithLinesHung();
				const hung = fetches.sent.filter(isLines).at(-1)!;
				vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
				pill(JOJO_PLAYED)!.click();
				unmount(app!);
				app = null;
				// The hung read was cancelled with the Home it was asked on.
				await until(() => fetches.failed.includes(hung), 'the hung lines read to be cancelled');
				await afterRead();
				// Checked while a notice would still be up, whenever it came.
				for (let s = 0; s < 20; s++) {
					await vi.advanceTimersByTimeAsync(1000);
					expect(toastWith(m.home_link_check_failed())).toBeUndefined();
				}
			});
		}

		it('its resume still plays once the wait is over', async () => {
			await openWithLinesHung();
			const streams = FakeEventSource.instances.length;
			cell(JOJO_PLAYED)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
			await until(() => FakeEventSource.instances.length > streams, 'the resume play stream');
		});
	});
});

describe("a link forgets what Home kept for the card's former show", () => {
	// The special has one episode, the series 170: each probe answers
	// for the show it is asked about.
	beforeEach(() => {
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id } = (await request.json()) as { kitsu_id?: string };
				const count = kitsu_id === BC_GUESS ? 1 : kitsu_id === BC_RIGHT ? 170 : 26;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: count })
				);
			})
		);
	});

	it("a failed special's exact cap does not hold the linked series at episode 1", async () => {
		await openHome();
		const card = () => cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!;
		// The special's resume asks for its one episode, and fails: the
		// click pinned that cap as exact.
		card().click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		const first = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x');
		expect(first.searchParams.get('episode')).toBe('1');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		await until(() => button(m.home_link_pick_button(), overlay) !== null, 'the pick button');
		button(m.home_link_pick_button(), overlay)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(BC_RIGHT_TITLE);
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the card as the series');
		await settle();
		// Continue goes on to episode 2 of the series.
		const before = FakeEventSource.instances.length;
		card().click();
		await until(() => FakeEventSource.instances.length > before, 'the second resume');
		const second = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x');
		expect(second.searchParams.get('episode')).toBe('2');
	});
});

describe("a probe still on its way for the card's former show", () => {
	// The first load's availability probe for JoJo's guess is held: the
	// card is drawn from the match alone, and the user can link it from
	// its failed resume before the probe answers.
	let answerProbe: () => void = () => {};
	beforeEach(() => {
		const answered = new Promise<void>((resolve) => {
			answerProbe = resolve;
		});
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id, background } = (await request.json()) as {
					kitsu_id?: string;
					background?: boolean;
				};
				if (kitsu_id === JOJO_GUESS && background !== false) await answered;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 26 })
				);
			})
		);
	});

	it('lands without putting the guess back on the linked card', async () => {
		await openHome(probeFor(JOJO_GUESS), JOJO_CARD);
		await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		answerProbe();
		await settle();
		expect(showLine(JOJO_CARD)).toContain(JOJO_RIGHT_TITLE);
		// Its next resume is a play of the OVA.
		const before = FakeEventSource.instances.length;
		cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > before, 'the resume play stream');
		const url = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x');
		expect(url.searchParams.get('kitsu_id')).toBe(JOJO_RIGHT);
	});
});

describe("the cap retry for a card's former show", () => {
	// JoJo's guess answers its first probe unconfirmed, so the row goes
	// into the cap retry, which starts once every first probe answered.
	// Black Clover's first probe is held until the card is linked, so the
	// retry starts after the link. Asked again, the guess would confirm a
	// cap of 1 — the series' would hold the OVA at episode 1. Gintama's
	// first probe is held with Black Clover's and answers unconfirmed
	// too, so the retry asks about it after JoJo's turn: the witness
	// that JoJo's turn has passed.
	let releaseBc: () => void = () => {};
	let guessProbes = 0;
	let knownProbes = 0;
	beforeEach(() => {
		guessProbes = 0;
		knownProbes = 0;
		// The 2012 row probes the same guess, legitimately: leave it out.
		backend.rows = backend.rows.filter((r) => r.id !== JOJO_PLAYED);
		const bcHeld = new Promise<void>((resolve) => {
			releaseBc = resolve;
		});
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id } = (await request.json()) as { kitsu_id?: string };
				if (kitsu_id === BC_GUESS) await bcHeld;
				if (kitsu_id === KNOWN_ID) {
					await bcHeld;
					knownProbes++;
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({
							available: true,
							episode_count: 201,
							episode_count_approximate: knownProbes === 1
						})
					);
				}
				if (kitsu_id === JOJO_GUESS) {
					guessProbes++;
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({
							available: true,
							episode_count: 1,
							episode_count_approximate: guessProbes === 1
						})
					);
				}
				const count = kitsu_id === JOJO_RIGHT ? 13 : 26;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: count })
				);
			})
		);
	});

	it('asks nothing more about the guess once the card is linked, and keeps the linked cap', async () => {
		// Black Clover's and Gintama's checks are held: their cards wait,
		// naming nothing yet.
		await openHome(probeFor(BC_GUESS, KNOWN_ID), [BC_CARD, KNOWN]);
		expect(probesSent(JOJO_GUESS)).toBe(1);
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(JOJO_RIGHT_TITLE);
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		const asked = probesSent(JOJO_GUESS);
		// The retry starts, and takes the rows one at a time in the order
		// their first probes answered: JoJo's turn comes first, and
		// Gintama's probe goes out after its first step (half a second).
		// Once Gintama's is sent, JoJo's turn has passed.
		releaseBc();
		await until(() => probesSent(KNOWN_ID) === 2, "Gintama's retry");
		expect(probesSent(JOJO_GUESS)).toBe(asked);
		// The card still has the OVA's cap: Continue goes on to episode 2.
		cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		const url = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x');
		expect(url.searchParams.get('kitsu_id')).toBe(JOJO_RIGHT);
		expect(url.searchParams.get('episode')).toBe('2');
	}, 15_000);
});

describe('a guessed card whose resume is running', () => {
	it('cannot open its picker until the resume ends', async () => {
		await openHome();
		cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		expect(pill(JOJO_CARD)!.disabled).toBe(true);
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		await until(() => pill(JOJO_CARD)?.disabled === false, 'the pill back');
	});
});

describe('a card linked while its first probe waits in the queue', () => {
	// Four rows of a recorded show take the four probe slots first and
	// hold them; JoJo's card, matched by a slower title search, waits in
	// the queue behind them, and is linked there, from its failed resume.
	let releaseSlots: () => void = () => {};
	beforeEach(() => {
		backend.rows = [
			{ ep_no: '1', id: JOJO_CARD, title: JOJO_TITLE },
			...['1', '2', '3', '4'].map((i) => ({
				ep_no: '5',
				id: `listing:gintama-${i}`,
				title: 'Gintama',
				kitsu_id: KNOWN_ID
			}))
		];
		const slots = new Promise<void>((resolve) => {
			releaseSlots = resolve;
		});
		server.use(
			http.get(`${API_BASE}/api/title-match`, async ({ request }) => {
				const title = new URL(request.url).searchParams.get('title') ?? '';
				if (!title.startsWith(JOJO_TITLE)) return HttpResponse.json<string | null>(null);
				await new Promise((r) => setTimeout(r, 200));
				return HttpResponse.json<string | null>(JOJO_GUESS);
			}),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id } = (await request.json()) as { kitsu_id?: string };
				if (kitsu_id === KNOWN_ID) await slots;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 26 })
				);
			})
		);
	});

	it('is not probed for its former show once a slot frees', async () => {
		app = mount(HomePage, { target });
		await until(() => pill(JOJO_CARD) !== null, 'the JoJo card and its pill');
		await linkFromFailedResume(JOJO_CARD, JOJO_RIGHT_TITLE);
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		const asked = probesSent(JOJO_GUESS);
		// The slots free as the held probes answer, and a probe still
		// queued is sent from the answer that frees its slot.
		releaseSlots();
		await settle();
		expect(probesSent(JOJO_GUESS)).toBe(asked);
		expect(showLine(JOJO_CARD)).toContain(JOJO_RIGHT_TITLE);
	});
});

describe('a link that answers after the user left Home', () => {
	// The link's notice and its write outlive the Home it was made on:
	// the Home the user came back to reads its cards again when it lands.
	it('shows the card as the linked show on the Home the user came back to', async () => {
		let release: () => void = () => {};
		const saved = new Promise<void>((resolve) => {
			release = resolve;
		});
		// Held, then answered by the fake backend's own route.
		server.use(
			http.post(`${API_BASE}/api/history/link`, async () => {
				await saved;
			})
		);
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(BC_RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the series among the candidates');
		row()!.click();
		await until(() => !button(m.detail_link_confirm_button())?.disabled, 'the Link button');
		button(m.detail_link_confirm_button())!.click();
		// Home is left while the link is out, and opened again.
		unmount(app!);
		app = null;
		await openHome((f) => f.path === '/api/history/link');
		release();
		await until(() => backend.linkCalls.length === 1, 'the link');
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the card as the series');
		expect(toastWith(m.detail_link_done_toast({ title: BC_RIGHT_TITLE }))).toBeDefined();
	});
});

describe('a pill whose card is still being checked when the viewer leaves Home', () => {
	// The check never answers a viewer who left, and its wait still
	// ends: nobody on the next page asked about the card.
	const isCheck = (f: PageFetch) => f.path === '/api/history';

	async function clickWithCheckHeld() {
		await openHome();
		const before = fetches.sent.filter(isCheck).length;
		server.use(
			http.get(`${API_BASE}/api/history`, async ({ request }) => {
				await new Promise<void>((resolve) =>
					request.signal.addEventListener('abort', () => resolve())
				);
				return new HttpResponse(null, { status: 503 });
			})
		);
		pill(BC_CARD)!.click();
		await until(() => fetches.sent.filter(isCheck).length > before, "the card's check");
	}

	for (const on of [false, true]) {
		it(`says nothing on the page they went to, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchFor(on, 'pill-check-held-left');
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await clickWithCheckHeld();
			const held = fetches.sent.filter(isCheck).at(-1)!;
			unmount(app!);
			app = null;
			// The check was cancelled with the Home it was asked on.
			await until(() => fetches.failed.includes(held), "the card's check to be cancelled");
			await afterRead();
			for (let s = 0; s < 8; s++) {
				await vi.advanceTimersByTimeAsync(1000);
				expect(toastWith(m.home_link_check_failed())).toBeUndefined();
			}
		});

		it(`says nothing once they have followed a link away, Home still on screen, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchFor(on, 'pill-check-held-away');
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await clickWithCheckHeld();
			startNavigation();
			await vi.advanceTimersByTimeAsync(6000);
			expect(toastWith(m.home_link_check_failed())).toBeUndefined();
		});

		it(`says so to a viewer still on Home, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchFor(on, 'pill-check-held-stays');
			vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
			await clickWithCheckHeld();
			await vi.advanceTimersByTimeAsync(6000);
			expect(toastWith(m.home_link_check_failed())).toBeDefined();
		});
	}
});

describe('two pills clicked close together', () => {
	// Each pill checks its card's guess again before its picker opens,
	// reading the history. JoJo's pill is clicked, then Black Clover's,
	// and JoJo's check answers first, while Black Clover's is still out.
	const held: (() => void)[] = [];
	let hold = false;
	beforeEach(() => {
		hold = false;
		held.length = 0;
		// Held reads answer nothing on release: the fake backend's own
		// route answers them.
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				if (hold) await new Promise<void>((resolve) => held.push(resolve));
			})
		);
	});

	it("leaves the first card's pill, and opens the later card's picker", async () => {
		await openHome();
		hold = true;
		pill(JOJO_CARD)!.click();
		await until(() => held.length === 1, "JoJo's check");
		pill(BC_CARD)!.click();
		await until(() => held.length === 2, "Black Clover's check");
		const bcCheck = fetches.sent.filter((f) => f.path === '/api/history').at(-1);
		hold = false;
		held[0]();
		// JoJo's check runs out; Black Clover's is still held.
		await settle((f) => f === bcCheck);
		// JoJo's card is no less a guess for being overtaken.
		expect(pill(JOJO_CARD)).not.toBeNull();
		held[1]();
		await until(() => dialog()?.open === true, "Black Clover's picker");
		expect(dialog()!.textContent).toContain(
			m.detail_link_dialog_body({ episode: '2', title: BC_TITLE })
		);
		await settle();
		expect(pill(JOJO_CARD)).not.toBeNull();
	});
});

describe('the picker while Clear history runs', () => {
	// Clear history holds its dialog open while the clear is out, and
	// opens no other dialog over it: a guessed card's pill neither.
	const clearing = (f: PageFetch) => f.method === 'DELETE' && f.path === '/api/history';
	let releaseClear: () => void = () => {};
	let clearAsked = false;
	beforeEach(() => {
		clearAsked = false;
		const cleared = new Promise<void>((resolve) => {
			releaseClear = resolve;
		});
		server.use(
			http.delete(`${API_BASE}/api/history`, async () => {
				clearAsked = true;
				await cleared;
				backend.rows = [];
				return new HttpResponse(null, { status: 204 });
			})
		);
	});

	it('is not opened by a pill whose check answers once a clear is running', async () => {
		await openHome();
		// The pill's check reads the history, held until the clear runs.
		let releaseRead: () => void = () => {};
		let readAsked = false;
		const read = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				readAsked = true;
				await read;
			})
		);
		pill(BC_CARD)!.click();
		await until(() => readAsked, "the pill's check");
		button(m.home_clear_history_action())!.click();
		await until(() => button(m.home_clear_confirm_button()) !== null, 'the confirm dialog');
		button(m.home_clear_confirm_button())!.click();
		await until(() => clearAsked, 'the clear');
		releaseRead();
		await settle(clearing);
		expect(dialog()?.open).not.toBe(true);
		releaseClear();
		await until(() => cell(BC_CARD) === null, 'the cards cleared');
		await settle();
		expect(dialog()?.open).not.toBe(true);
	});

	/** The pill's check of BC's card, held until `release`, then failing:
	 *  where the card's line stands could not be read. */
	function heldFailingCheck() {
		let release: () => void = () => {};
		let asked = false;
		const read = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				asked = true;
				await read;
				return new HttpResponse(null, { status: 503 });
			})
		);
		return { release: () => release(), asked: () => asked };
	}

	async function confirmClear() {
		button(m.home_clear_history_action())!.click();
		await until(() => button(m.home_clear_confirm_button()) !== null, 'the confirm dialog');
		button(m.home_clear_confirm_button())!.click();
		await until(() => clearAsked, 'the clear');
	}

	it('says nothing of a check that failed once the clear it waited through has landed', async () => {
		await openHome();
		const check = heldFailingCheck();
		pill(BC_CARD)!.click();
		await until(check.asked, "the pill's check");
		await confirmClear();
		releaseClear();
		await until(() => cell(BC_CARD) === null, 'the cards cleared');
		check.release();
		await settle();
		expect(toastWith(m.home_link_check_failed())).toBeUndefined();
		expect(dialog()?.open).not.toBe(true);
	});

	it('says nothing of a check that failed while a clear is running', async () => {
		await openHome();
		const check = heldFailingCheck();
		pill(BC_CARD)!.click();
		await until(check.asked, "the pill's check");
		await confirmClear();
		check.release();
		await settle(clearing);
		expect(toastWith(m.home_link_check_failed())).toBeUndefined();
		releaseClear();
		await until(() => cell(BC_CARD) === null, 'the cards cleared');
		await settle();
		expect(toastWith(m.home_link_check_failed())).toBeUndefined();
	});

	it('is not opened from a pill until the clear has answered', async () => {
		await openHome();
		button(m.home_clear_history_action())!.click();
		await until(() => button(m.home_clear_confirm_button()) !== null, 'the confirm dialog');
		button(m.home_clear_confirm_button())!.click();
		await until(() => clearAsked, 'the clear');
		// A keyboard user reaches the pill behind the busy dialog.
		const p = pill(BC_CARD)!;
		expect(p.disabled).toBe(true);
		p.disabled = false;
		p.click();
		await settle(clearing);
		expect(dialog()?.open).not.toBe(true);
		releaseClear();
		await until(() => cell(BC_CARD) === null, 'the cards cleared');
		await settle();
		expect(dialog()?.open).not.toBe(true);
	});
});

describe("a named line whose card's play landed on another listing", () => {
	// The user answered Yes for JoJo's 2000 line, so it records the 2012
	// series. Its next play — from Home, or "Switch to it now" after a
	// pick — is the 2012 series' own stream, which lands on the 2012
	// listing and writes that row later than the line's own. Home shows
	// the two as one card, the newer row's; the backend notes beside it
	// the card its play came from (`guessed_from`). The card stands for
	// the line the user named, and keeps its pill to change it again.
	beforeEach(() => {
		backend.rows = backend.rows.map((r) =>
			r.id === JOJO_CARD
				? { ...r, kitsu_id: JOJO_GUESS, named: true }
				: r.id === JOJO_PLAYED
					? { ...r, kitsu_id: JOJO_GUESS, guessed_from: JOJO_CARD }
					: r
		);
		server.use(
			http.get(`${API_BASE}/api/watched-at`, () =>
				HttpResponse.json<Record<string, number>>({ [JOJO_CARD]: 1_000, [JOJO_PLAYED]: 2_000 })
			)
		);
	});

	it('keeps the pill on the merged card, and it changes the named line', async () => {
		app = mount(HomePage, { target });
		await until(() => showLine(JOJO_PLAYED).includes(JOJO_GUESS_TITLE), 'the merged JoJo card');
		await settle();
		expect(cell(JOJO_CARD)).toBeNull();
		expect(cell(JOJO_PLAYED)?.dataset.cardRow).toBe(JOJO_CARD);
		pill(JOJO_PLAYED)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(JOJO_RIGHT_TITLE);
		expect(backend.linkCalls[0].card).toBe(JOJO_CARD);
		expect(backend.linkCalls[0].rows).toEqual([JOJO_CARD]);
	});
});

describe('a named bare line whose play wrote its walked row', () => {
	// The user named Black Clover for a retired provider's bare line. Its
	// next play landed on the walked listing with the same words, which
	// records the show and is newer, and notes no card: the play stayed
	// on the line's own listing. The card shows the walked row and stands
	// for the line the user named, with its pill.
	it('keeps the pill on the walked row, and it changes the named line', async () => {
		backend.rows = backend.rows.map((r) =>
			r.id === BC_HIDDEN
				? { ...r, kitsu_id: BC_RIGHT, named: true }
				: r.id === BC_CARD
					? { ...r, kitsu_id: BC_RIGHT }
					: r
		);
		server.use(
			http.get(`${API_BASE}/api/watched-at`, () =>
				HttpResponse.json<Record<string, number>>({ [BC_HIDDEN]: 1_000, [BC_CARD]: 2_000 })
			)
		);
		app = mount(HomePage, { target });
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the walked row as Black Clover');
		await settle();
		expect(cell(BC_HIDDEN)).toBeNull();
		expect(cell(BC_CARD)?.dataset.cardRow).toBe(BC_HIDDEN);
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(BC_GUESS_TITLE);
		expect(backend.linkCalls[0].card).toBe(BC_HIDDEN);
		expect(backend.linkCalls[0].rows).toContain(BC_HIDDEN);
	});
});

describe('a card the user named a show for, after the app restarted', () => {
	it('keeps its pill, which opens the picker on the show it was named', async () => {
		backend.rows = backend.rows.map((r) =>
			r.id === BC_CARD || r.id === BC_HIDDEN ? { ...r, kitsu_id: BC_RIGHT, named: true } : r
		);
		app = mount(HomePage, { target });
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the card as the named show');
		await settle();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await until(
			() => (dialog()!.textContent ?? '').includes(BC_RIGHT_TITLE),
			'the named show in the picker'
		);
		// A card whose show a play recorded, with no naming, has none.
		expect(pill(KNOWN)).toBeNull();
	});
});

describe('a resume clicked while a later answer is still matching the card', () => {
	// JoJo's card is named as the OVA from its pill, then answered again
	// as the 2012 series. While the card is matched as the series (its
	// detail held), it still shows the OVA and is clicked: the click
	// resumes the OVA, whose cap lookup (held too) answers 1 only once
	// the card is the series. That cap is the OVA's: the series' next
	// resume must not replay episode 1 because of it. The OVA's own
	// check finds no count, so the click looks the cap up.
	let holdDetail = false;
	let releaseDetail: () => void = () => {};
	let releaseLookup: () => void = () => {};
	let detailAsks = 0;
	let lookupAsked = false;
	beforeEach(() => {
		holdDetail = false;
		detailAsks = 0;
		lookupAsked = false;
		const detail = new Promise<void>((resolve) => {
			releaseDetail = resolve;
		});
		const lookup = new Promise<void>((resolve) => {
			releaseLookup = resolve;
		});
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/:id`, async ({ params }) => {
				if (String(params.id) === JOJO_GUESS && holdDetail) {
					detailAsks++;
					await detail;
				}
				return HttpResponse.json<KitsuAnimeRef>(show(String(params.id)));
			}),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id, background } = (await request.json()) as {
					kitsu_id?: string;
					background?: boolean;
				};
				if (kitsu_id === JOJO_RIGHT && background !== false)
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: null })
					);
				if (kitsu_id === JOJO_RIGHT && background === false) {
					lookupAsked = true;
					await lookup;
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 1 })
					);
				}
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 26 })
				);
			})
		);
	});

	it("does not keep the OVA's cap on the card once it is the series", async () => {
		await openHome();
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(JOJO_RIGHT_TITLE);
		await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the card as the OVA');
		await settle();
		// Answered again: the series, matched with its detail held.
		await until(() => pill(JOJO_CARD) !== null, 'the pill, to change it again');
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker again');
		holdDetail = true;
		const calls = backend.linkCalls.length;
		const series = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(JOJO_GUESS_TITLE)
			);
		await until(() => series() !== undefined, 'the series among the candidates');
		series()!.click();
		await until(() => !button(m.detail_link_confirm_button())?.disabled, 'the Link button');
		button(m.detail_link_confirm_button())!.click();
		await until(() => backend.linkCalls.length > calls, 'the second link');
		await until(() => detailAsks > 0, 'the card being matched again');
		// The card still shows the OVA, and is clicked.
		const card = () => cell(JOJO_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!;
		card().click();
		await until(() => lookupAsked, "the click's cap lookup");
		releaseDetail();
		await until(() => showLine(JOJO_CARD).includes(JOJO_GUESS_TITLE), 'the card as the series');
		releaseLookup();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		await settle();
		// The series' resume goes on to episode 2.
		const before = FakeEventSource.instances.length;
		card().click();
		await until(() => FakeEventSource.instances.length > before, 'the second resume');
		const url = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x');
		expect(url.searchParams.get('kitsu_id')).toBe(JOJO_GUESS);
		expect(url.searchParams.get('episode')).toBe('2');
	});
});

describe("a named card's pill clicked while its new show is still being matched", () => {
	it('comes back once the card shows the show it was named', async () => {
		let releaseDetail: () => void = () => {};
		let hold = false;
		let asked = false;
		const detail = new Promise<void>((resolve) => {
			releaseDetail = resolve;
		});
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/:id`, async ({ params }) => {
				if (String(params.id) === BC_RIGHT && hold) {
					asked = true;
					await detail;
				}
				return HttpResponse.json<KitsuAnimeRef>(show(String(params.id)));
			})
		);
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		hold = true;
		await pickAndLink(BC_RIGHT_TITLE);
		await until(() => asked, 'the card being matched as the series');
		// The pill is there at once, the card still showing the special.
		await until(() => pill(BC_CARD) !== null, 'the pill');
		pill(BC_CARD)!.click();
		await settle((f) => f.path === `/api/kitsu/anime/${BC_RIGHT}`);
		releaseDetail();
		await until(() => showLine(BC_CARD).includes(BC_RIGHT_TITLE), 'the card as the series');
		await settle();
		expect(pill(BC_CARD)).not.toBeNull();
	});
});

describe('the picker holds the keyboard while it is up', () => {
	// As every dialog of the app does ($lib/components/modal-layer): focus
	// goes in, Tab and Shift+Tab cycle inside it, the page behind it is
	// inert, Escape closes it, and focus goes back to what opened it.
	const inert = (el: Element | null) => el !== null && el.closest('[inert]') !== null;
	function press(key: string, shiftKey = false): boolean {
		const at = (document.activeElement ?? document.body) as HTMLElement;
		const ev = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
		at.dispatchEvent(ev);
		return ev.defaultPrevented;
	}

	it('from a pill', async () => {
		await openHome();
		const opener = pill(BC_CARD)!;
		opener.focus();
		opener.click();
		await until(() => dialog()?.open === true, 'the picker');
		await until(() => dialog()!.contains(document.activeElement), 'focus in the picker');
		expect(isModalOpen()).toBe(true);
		expect(inert(cell(JOJO_CARD))).toBe(true);
		expect(inert(dialog())).toBe(false);
		for (const shift of [false, true, false, false, false, false, false, false]) {
			expect(press('Tab', shift)).toBe(true);
			expect(dialog()!.contains(document.activeElement)).toBe(true);
		}
		expect(press('Escape')).toBe(true);
		await until(() => dialog() === null || dialog()?.open === false, 'the picker to close');
		expect(isModalOpen()).toBe(false);
		expect(inert(cell(JOJO_CARD))).toBe(false);
		// Focus back on what opened it: the pill, or its card while the
		// pill shows on hover or focus only.
		const card = cell(BC_CARD)!.querySelector<HTMLElement>('.resume-card')!;
		await until(
			() => document.activeElement === opener || document.activeElement === card,
			'focus back on the card'
		);
	});

	it('opened from a failed resume, one modal at a time', async () => {
		await openHome();
		cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!.click();
		await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
		FakeEventSource.instances
			.at(-1)!
			.dispatch('error', JSON.stringify({ kind: 'no_results', message: 'not found' }));
		await until(
			() => target.querySelector('[role="alertdialog"]') !== null,
			'the failed resume overlay'
		);
		const overlay = target.querySelector<HTMLElement>('[role="alertdialog"]')!;
		button(m.home_link_pick_button(), overlay)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		expect(target.querySelector('[role="alertdialog"]')).toBeNull();
		await until(() => dialog()!.contains(document.activeElement), 'focus in the picker');
		expect(isModalOpen()).toBe(true);
		expect(press('Tab')).toBe(true);
		expect(dialog()!.contains(document.activeElement)).toBe(true);
		expect(press('Escape')).toBe(true);
		await until(() => dialog() === null || dialog()?.open === false, 'the picker to close');
		const card = cell(BC_CARD)!.querySelector<HTMLButtonElement>('.resume-card')!;
		await until(() => document.activeElement === card, 'focus back on the card');
		expect(isModalOpen()).toBe(false);
	});
});

// The pill, the picker's list and its warnings, and whether a card's
// line is asked about at all are the backend's to say
// (commands/card_line.rs, link_rules.rs, link_verdict.rs): Home draws
// what it answers, whatever the renderer would have made of the rows.
describe("Home draws the backend's answers", () => {
	it('shows the pill on the cards the backend says can be corrected, and only those', async () => {
		server.use(
			http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
				const { rows } = (await request.json()) as { rows: { id: string }[] };
				return HttpResponse.json<Record<string, CardLine>>(
					Object.fromEntries(rows.map((r) => [r.id, { line: r.id, correctable: r.id === KNOWN }]))
				);
			})
		);
		await openHome();
		await until(() => pill(KNOWN) !== null, 'the pill the backend names');
		expect(pill(BC_CARD)).toBeNull();
		expect(pill(JOJO_CARD)).toBeNull();
	});

	it('stands a card for the line the backend names', async () => {
		server.use(
			http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
				const { rows } = (await request.json()) as { rows: { id: string }[] };
				return HttpResponse.json<Record<string, CardLine>>(
					Object.fromEntries(
						rows.map((r) => [
							r.id,
							{ line: r.id === BC_CARD ? BC_HIDDEN : r.id, correctable: r.id === BC_CARD }
						])
					)
				);
			})
		);
		await openHome();
		await until(
			() => cell(BC_CARD)?.dataset.cardRow === BC_HIDDEN,
			'the card standing for the line'
		);
	});

	it('lists the candidates the backend answers, with the warnings it names', async () => {
		const asked: { title: string; episode: number; query: string | null }[] = [];
		server.use(
			http.post(`${API_BASE}/api/history/link-candidates`, async ({ request }) => {
				const body = (await request.json()) as {
					title: string;
					episode: number;
					query: string | null;
				};
				asked.push({ title: body.title, episode: body.episode, query: body.query });
				return HttpResponse.json<LinkCandidate[]>([
					{ ref: show(BC_RIGHT), current: false, warnings: ['season', 'episode'] }
				]);
			})
		);
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		const rowOf = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(BC_RIGHT_TITLE)
			);
		await until(() => rowOf() !== undefined, 'the candidate the backend answered');
		// The guess the renderer would have put first is not listed.
		expect(dialog()!.textContent).not.toContain(BC_GUESS_TITLE);
		expect(asked).toEqual([{ title: BC_TITLE, episode: 2, query: null }]);
		rowOf()!.click();
		await until(
			() => (dialog()!.textContent ?? '').includes(m.detail_link_warning_season()),
			'the season warning'
		);
	});

	it("keeps a card's pill, and the focus on it, while the lines are asked again", async () => {
		let hold: Promise<void> | null = null;
		let release!: () => void;
		let linesAsked = 0;
		server.use(
			http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
				const { rows } = (await request.json()) as { rows: CardLineRow[] };
				linesAsked++;
				if (hold) await hold;
				return HttpResponse.json<Record<string, CardLine>>(cardLines(rows));
			})
		);
		await openHome();
		await until(() => pill(BC_CARD) !== null, 'the pill');
		pill(BC_CARD)!.focus();
		hold = new Promise((r) => (release = r));
		try {
			const asked = linesAsked;
			// Another card is linked, from anywhere: Home reads its cards again,
			// the JoJo card is matched again, and the cards ask for their lines.
			await appLinkDeps().link(JOJO_CARD, [JOJO_CARD], JOJO_RIGHT);
			await until(() => showLine(JOJO_CARD).includes(JOJO_RIGHT_TITLE), 'the JoJo card relinked');
			await until(() => linesAsked > asked, 'the lines asked again');
			expect(pill(BC_CARD)).not.toBeNull();
			expect(document.activeElement).toBe(pill(BC_CARD));
		} finally {
			// No ask is left unanswered when the page goes.
			release();
			await settle();
		}
	});

	it("lists the card's own show, and says the list could not be loaded, when the backend cannot answer", async () => {
		server.use(
			http.post(`${API_BASE}/api/history/link-candidates`, () =>
				errorAnswer(500, { kind: 'internal', key: 'error.internal' })
			)
		);
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await until(
			() => (dialog()!.textContent ?? '').includes(m.detail_link_candidates_failed()),
			'the failure said'
		);
		expect(dialog()!.textContent).toContain(BC_GUESS_TITLE);
	});

	it('opens no picker on a card the backend says is not asked about', async () => {
		server.use(
			http.post(`${API_BASE}/api/history/link-verdict`, () =>
				HttpResponse.json<LinkVerdict>({ offer: null, kept: false })
			)
		);
		await openHome();
		pill(BC_CARD)!.click();
		await until(() => pill(BC_CARD) === null, 'the pill gone');
		expect(dialog()?.open ?? false).toBe(false);
	});
});

describe('the picker of a card whose episode starts a video of several', () => {
	// JoJo's card stands at 12, watched through: it offers 13. With the
	// video sources on, the guessed show's sources keep 13 and 14 as one
	// video, and the card names "Episodes 13–14" ($lib/history/card-look).
	// The picker names the same video, and measures a pick's count
	// against its last episode: the OVA lists 13, short of 14.
	type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
	let bridge: FlagsBridge['aniGui'] | null = null;

	function serveJoined(on: boolean) {
		backend.rows = backend.rows.map((r) => (r.id === JOJO_CARD ? { ...r, ep_no: '12' } : r));
		if (on) {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		}
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { kitsu_id } = (await request.json()) as { kitsu_id?: string };
				const plain = availabilityAnswer({ available: true, episode_count: 26 });
				if (!on || kitsu_id !== JOJO_GUESS) return HttpResponse.json<AvailabilityResponse>(plain);
				return HttpResponse.json<AvailabilityResponse>({
					...plain,
					known_upto: 26,
					also_playable: [],
					withheld: [],
					joined: [{ first: 13, last: 14, secs: 2880 }],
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

	async function pickTheOva() {
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(JOJO_RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the OVA among the candidates');
		row()!.click();
		await until(() => button(m.detail_link_confirm_button()) !== null, 'the answer');
	}

	it('with the switch on, names the video as one and warns of a pick short of its last episode', async () => {
		serveJoined(true);
		await openHome();
		await until(
			() => (cell(JOJO_CARD)?.textContent ?? '').includes('13–14'),
			'the card naming the video as one'
		);
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		expect(dialog()!.textContent).toContain(
			m.detail_link_dialog_body_range({ range: '13–14', title: JOJO_TITLE })
		);
		await pickTheOva();
		expect(dialog()!.textContent).toContain(
			m.detail_link_warning_episodes({ range: '13–14', count: '13' })
		);
	});

	it('with the switch off, names episode 13 and gives no warning of the OVA, which lists it', async () => {
		serveJoined(false);
		await openHome();
		pill(JOJO_CARD)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		expect(dialog()!.textContent).toContain(
			m.detail_link_dialog_body({ episode: '13', title: JOJO_TITLE })
		);
		await pickTheOva();
		expect(dialog()!.querySelector('.ls-warnings')).toBeNull();
	});
});
