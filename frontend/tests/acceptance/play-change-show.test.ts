// Acceptance: the player of a guessed Continue session asks whether
// this is the show the user meant.
//
// The JoJo card's own row is a source's 2000 OVA listing, which a guess
// from its title matched to the 2012 series; its play landed on the
// 2012 listing and wrote a row there, which the same guess matches.
// The player's slip — a line attached to the now-playing row, never
// over the picture — names the history title and asks. Yes records the
// show without a word. No opens the picker ("Which show is it?"), as
// the ⋯ menu does; it holds playback while it is open. A pick of
// another show covers the card's own row only, and the user switches
// to it now or keeps watching this: the slip alone says which, with no
// toast and no Undo, and the ⋯ entry stays to change it again. Hide
// sets the slip aside for the card's row until the app restarts.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { rememberChoice } from '../../src/lib/versions/version-choice';
import { fakeStep } from '../../src/test/steps-fake';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { page, setParams, setUrl } from './page-state.svelte';
import { landAt, landOnErrorAt, openPlayerAt } from './navigation';
import { appConfig, kitsuRef } from './home-handlers';
import { linkBackend, linkBackendHandlers, type LinkBackend } from './link-backend';
import { appLinkDeps } from '../../src/lib/history/link-deps';
import { watchPageFetches } from './page-fetches';
import { m } from '../../src/lib/paraglide/messages';
import { externalOpenLabel } from '../../src/lib/play/external-label';
import { formatTime } from '../../src/lib/play/format';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => {
		const next = new URL(href, 'http://127.0.0.1:31337');
		setUrl(next.pathname, Object.fromEntries(next.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import PlayRoute from './PlayRoute.svelte';
import { StepsBook } from '../../src/lib/availability/steps-book.svelte';
import { askSteps } from '../../src/lib/availability/steps-ask';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests, getOrFireNow, makeKey } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { rememberAudio, storedAudio } from '../../src/lib/play/audio-choice';
import { __resetSwitchAudioForTests } from '../../src/lib/play/switch-audio';

/** Where the per-show Sub or Dub choices are kept ($lib/play/audio-choice). */
const AUDIO_KEY = 'ani-gui.audio-choices';
import { __resetHiddenRowsForTests } from '../../src/lib/history/in-place-link.svelte';
import { recoveryResume } from '../../src/lib/play/resume-after-recovery';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { readKept, savePosition } from '../../src/lib/play/watch-position';
import type {
	AiringStatus,
	AvailabilityResponse,
	CandidatesRequest,
	Config,
	HistoryEntry,
	KitsuAnimeRef,
	KitsuEpisode,
	LinkOutcome,
	PlaySource,
	SkipInterval,
	SwitchEpisode,
	SwitchEpisodeRequest
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';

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

const TITLE = "JoJo's Bizarre Adventure";
/** The 2012 series: the guess, and what plays. */
const GUESS = '7158';
const GUESS_TITLE = 'JoJo no Kimyou na Bouken (TV)';
/** The 2000 OVA: what the card really is. */
const RIGHT = '4013';
const RIGHT_TITLE = 'JoJo no Kimyou na Bouken (2000)';
/** A third show, to pick after a first pick. */
const THIRD = '9999';
const THIRD_TITLE = 'JoJo no Kimyou na Bouken (2007)';
/** The card's own row, and the row its guessed play wrote. */
const CARD = 'listing:jojos-bizarre-adventure-2000-5182';
const PLAYED = 'listing:jojos-bizarre-adventure-2012-708';
/** The pick's own row, from plays of the OVA on its own listing. */
const PICK_OWN = 'listing:jojos-bizarre-adventure-ova-77';

let backend: LinkBackend;
let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

function show(id: string) {
	const en = { en: TITLE };
	if (id === THIRD)
		return { ...kitsuRef(THIRD, THIRD_TITLE, 1), titles: en, slug: 'jojo-2007', subtype: 'movie' };
	return id === RIGHT
		? {
				...kitsuRef(RIGHT, RIGHT_TITLE, 13),
				titles: en,
				slug: 'jojo-no-kimyou-na-bouken-2000',
				subtype: 'OVA',
				start_date: '2000-03-03'
			}
		: {
				...kitsuRef(GUESS, GUESS_TITLE, 26),
				titles: en,
				slug: 'jojo-no-kimyou-na-bouken-tv',
				start_date: '2012-10-06'
			};
}

function serve() {
	server.use(
		...linkBackendHandlers(backend),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('sub'))),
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
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, () =>
			HttpResponse.json<string | null>(null)
		),
		// Continue Watching remembers the title's guess, for both rows.
		http.get(`${API_BASE}/api/title-match`, ({ request }) =>
			HttpResponse.json<string | null>(
				(new URL(request.url).searchParams.get('title') ?? '').startsWith(TITLE) ? GUESS : null
			)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([show(GUESS), show(RIGHT), show(THIRD)])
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
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>(null)),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null))
	);
}

beforeEach(() => {
	vi.mocked(goto).mockClear();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	__resetHiddenRowsForTests();
	__resetSwitchAudioForTests();
	// A point a case carried that no attach took is no later case's.
	recoveryResume.forgetAll();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	for (const t of toastStore.items) toastStore.dismiss(t.id);
	backend = linkBackend([
		{ ep_no: '2', id: PLAYED, title: TITLE },
		{ ep_no: '1', id: CARD, title: TITLE }
	]);
	serve();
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

const settle = () => new Promise((r) => setTimeout(r, 300));
const slip = () => target.querySelector<HTMLElement>('[data-testid="guess-slip"]');
const slipText = () => slip()?.textContent ?? '';
const guessNote = () => m.play_link_guess_note({ title: TITLE });
const button = (label: string, within: ParentNode = target) =>
	Array.from(within.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').trim().includes(label)
	) ?? null;
const dialog = () => target.querySelector('dialog');
const toastWith = (message: string) => toastStore.items.find((t) => t.message === message);

/** What the page asks of the network, from the last `openPlayer`. */
let fetches: ReturnType<typeof watchPageFetches>;
/** Every answer the page asked for is in, the line's check and a
 *  pick's link among them, and what each set off has run up to its
 *  next request. */
const pageSettled = () => fetches.settled('the page');

/** The player of the JoJo card's guessed session, at episode 2. */
async function openPlayer(query: Record<string, string> = { guess: '1', row: CARD }) {
	fetches = watchPageFetches();
	setParams({ id: GUESS });
	setUrl(`/play/${GUESS}`, { session: 'session-1', kind: 'mp4', episode: '2', ...query });
	app = mount(PlayPage, { target });
	await until(
		() => (target.querySelector('a.np-link')?.textContent ?? '').includes(GUESS_TITLE),
		'the now-playing row'
	);
}

async function openPicker() {
	await until(() => slipText().includes(guessNote()), 'the slip');
	button(m.play_link_change_button(), slip()!)!.click();
	await until(() => dialog()?.open === true, 'the picker');
}

/** Pick `title` in the open picker and answer its last step with
 *  `answer`: the one button of a pick of the show playing, or on the
 *  player, "Keep watching this" or "Switch to it now". */
async function pickAndLink(title: string, answer = m.play_link_keep_watching()) {
	const row = () =>
		Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
			(b.textContent ?? '').includes(title)
		);
	await until(() => row() !== undefined, `${title} among the candidates`);
	row()!.click();
	await until(() => !button(answer, dialog()!)?.disabled, `the ${answer} button`);
	button(answer, dialog()!)!.click();
	await until(() => backend.linkCalls.length > 0, 'the link');
}

/** Pick `title` and answer "Keep watching this", the save held. */
async function pickAndLinkHeld(title: string) {
	const row = () =>
		Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
			(b.textContent ?? '').includes(title)
		);
	await until(() => row() !== undefined, `${title} among the candidates`);
	row()!.click();
	const keep = () => button(m.play_link_keep_watching(), dialog()!);
	await until(() => keep() !== null && !keep()!.disabled, 'Keep watching this');
	keep()!.click();
}

const moreMenu = async () => {
	target
		.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
		.click();
	await until(() => target.querySelector('#np-more-menu') !== null, 'the menu');
};

describe('the slip of a guessed session', () => {
	it('names the history title and asks whether this is the show meant, under the player', async () => {
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
		expect(button(m.play_link_guess_right(), slip()!)).not.toBeNull();
		// One label, worded as one phrase in every language.
		expect(button(m.play_link_change_button(), slip()!)?.textContent?.trim()).toBe(
			m.play_link_change_button()
		);
		expect(slip()!.querySelector('svg[data-guess-mark]')).not.toBeNull();
		// Attached to the now-playing row, outside the frame fullscreen
		// shows.
		expect(slip()!.closest('.watch-column')).not.toBeNull();
		expect(target.querySelector('.player-frame')!.contains(slip())).toBe(false);
		// Quiet: no dialog on arrival.
		expect(dialog()).toBeNull();
	});

	it('holds its room with nothing in it while the guess is decided, and goes if there is none', async () => {
		// The card's row records its show by now: nothing to offer.
		backend.rows = backend.rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: RIGHT } : r));
		let answer: () => void = () => {};
		const asked = new Promise<void>((r) => (answer = r));
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				await asked;
				return HttpResponse.json<HistoryEntry[]>(backend.rows);
			})
		);
		await openPlayer();
		await until(() => slip()?.dataset.state === 'holding', 'the held room');
		// No mark, no text and no buttons in a room that may come to nothing.
		expect(slip()!.querySelector('button')).toBeNull();
		expect(slip()!.querySelector('svg')).toBeNull();
		expect(slipText().trim()).toBe('');
		answer();
		await until(() => slip() === null, 'the room to go');
	});

	it('is not there for a session no guess opened', async () => {
		await openPlayer({ row: CARD });
		await pageSettled();
		expect(slip()).toBeNull();
	});

	it('shows the same whichever controls the player uses', async () => {
		server.use(
			http.get(`${API_BASE}/api/settings`, () =>
				HttpResponse.json<Config>({ ...appConfig('sub'), use_custom_player_controls: true })
			)
		);
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
	});
});

describe('the ⋯ menu of a guessed session', () => {
	it('offers "Not this show…" with the guessed mark, which opens the picker', async () => {
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
		await until(() => button(m.play_link_menu_item()) !== null, 'the menu entry');
		const entry = button(m.play_link_menu_item())!;
		expect(entry.getAttribute('role')).toBe('menuitem');
		expect(entry.querySelector('svg[data-guess-mark]')).not.toBeNull();
		entry.click();
		await until(() => dialog()?.open === true, 'the picker');
		const text = dialog()!.textContent ?? '';
		// The episode the player and breadcrumb show, named as the one
		// playing: Continue Watching picks up at the next one.
		expect(text).toContain(m.detail_link_dialog_title());
		expect(text).toContain(m.play_link_dialog_body({ episode: '2', title: TITLE }));
		expect(text).not.toContain(m.detail_link_dialog_body({ episode: '2', title: TITLE }));
		// The guessed show is the one playing, not one "on this page".
		await until(
			() => (dialog()!.textContent ?? '').includes(m.play_link_playing_now()),
			'the current show labelled'
		);
		expect(dialog()!.textContent).not.toContain(m.detail_link_shown_now());
	});

	it('has no such entry for a session no guess opened', async () => {
		await openPlayer({ row: CARD });
		await pageSettled();
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
		await until(() => target.querySelector('#np-more-menu') !== null, 'the menu');
		expect(button(m.play_link_menu_item())).toBeNull();
	});
});

describe('the player of a line the user named a show for', () => {
	// The naming outlives the app's restart: a later session of the
	// line, opened as no guess, still offers to change the show again.
	it('offers "Not this show…" in the ⋯ menu, and its link up carries the line', async () => {
		backend.rows = backend.rows.map((r) =>
			r.id === CARD ? { ...r, kitsu_id: GUESS, named: true } : r
		);
		await openPlayer({ row: CARD });
		await moreMenu();
		await until(() => button(m.play_link_menu_item()) !== null, 'the menu entry');
		const up = target.querySelector<HTMLAnchorElement>('a.np-link')!;
		expect(new URL(up.href, 'http://x').searchParams.get('guessed')).toBe(CARD);
		// It asks nothing: no slip, not even its held room.
		expect(slip()).toBeNull();
	});

	it('holds no slip room while it checks the line, for a session no guess opened', async () => {
		let release: () => void = () => {};
		const read = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		// The session's check of the line reads the history, held here;
		// answered then by the fake backend's own route.
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				held = true;
				await read;
			})
		);
		await openPlayer({ row: CARD });
		await until(() => held, "the line's check");
		expect(slip()).toBeNull();
		release();
		await pageSettled();
		expect(slip()).toBeNull();
	});

	it('offers nothing for a line a play recorded, with no naming', async () => {
		backend.rows = backend.rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: GUESS } : r));
		await openPlayer({ row: CARD });
		await pageSettled();
		await moreMenu();
		expect(button(m.play_link_menu_item())).toBeNull();
	});
});

describe('the picker on the player', () => {
	function video(playing: boolean) {
		const v = target.querySelector<HTMLVideoElement>('.player-video-slot video')!;
		let paused = !playing;
		Object.defineProperty(v, 'paused', { configurable: true, get: () => paused });
		const pause = vi.fn(() => {
			paused = true;
		});
		const play = vi.fn(async () => {
			paused = false;
		});
		v.pause = pause;
		v.play = play;
		return { pause, play };
	}

	it('pauses a playing video while open, and plays it again when closed', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		const v = video(true);
		await openPicker();
		expect(v.pause).toHaveBeenCalledTimes(1);
		button(m.detail_link_cancel_button())!.click();
		await until(() => dialog() === null, 'the picker to close');
		await until(() => v.play.mock.calls.length === 1, 'playback again');
	});

	it('holds back a stream that starts while it is open, and plays it when closed', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		const v = video(false);
		await openPicker();
		// The stream starts on its own under the picker: its autoplay, or
		// its resume seek landing.
		target.querySelector('.player-video-slot video')!.dispatchEvent(new Event('play'));
		expect(v.pause).toHaveBeenCalledTimes(1);
		button(m.detail_link_cancel_button())!.click();
		await until(() => dialog() === null, 'the picker to close');
		await until(() => v.play.mock.calls.length === 1, 'playback again');
	});

	it('leaves a paused video paused when it closes', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		const v = video(false);
		await openPicker();
		button(m.detail_link_cancel_button())!.click();
		await until(() => dialog() === null, 'the picker to close');
		await settle();
		expect(v.pause).not.toHaveBeenCalled();
		expect(v.play).not.toHaveBeenCalled();
	});
});

describe('the player behind the picker', () => {
	it('takes none of its shortcuts while the picker is open', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		const v = target.querySelector<HTMLVideoElement>('.player-video-slot video')!;
		await openPicker();
		const before = v.muted;
		const inside = dialog()!.querySelector('button')!;
		inside.focus();
		inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
		await settle();
		expect(v.muted).toBe(before);
		// …and takes them again once it closes.
		button(m.detail_link_cancel_button())!.click();
		await until(() => dialog() === null, 'the picker to close');
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
		await until(() => v.muted !== before, 'the mute shortcut');
	});
});

describe('a pick of another show on the player, kept watching here', () => {
	it("records the card's own row only, and the slip alone says so", async () => {
		await openPlayer();
		await openPicker();
		// Picking another show asks whether to switch to it now.
		const pick = () =>
			Array.from(dialog()!.querySelectorAll<HTMLButtonElement>('li button')).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => pick() !== undefined, 'the candidates');
		pick()!.click();
		await until(() => button(m.play_link_switch_now(), dialog()!) !== null, 'the switch question');
		expect(dialog()!.textContent).toContain(m.play_link_switch_heading({ title: RIGHT_TITLE }));
		expect(dialog()!.textContent).toContain(
			m.play_link_switch_hint({ episode: '2', time: '0:00' })
		);
		expect(button(m.detail_link_confirm_button(), dialog()!)).toBeNull();
		// Switch is the answer the focus is on.
		await until(
			() => document.activeElement === button(m.play_link_switch_now(), dialog()!),
			'focus on Switch'
		);
		button(m.play_link_keep_watching(), dialog()!)!.click();
		await until(() => backend.linkCalls.length > 0, 'the pick to be saved');
		expect(backend.linkCalls[0].card).toBe(CARD);
		// The 2012 listing's row stays the 2012 series' history.
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(RIGHT);
		expect(backend.rows.find((r) => r.id === PLAYED)?.kitsu_id).toBeUndefined();
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			'the note'
		);
		// Said once, in the player: no toast, so no Undo.
		expect(toastStore.items).toEqual([]);
		expect(button(m.play_link_switch_now(), slip()!)).not.toBeNull();
		// The ⋯ entry stays, to change the show again.
		await moreMenu();
		expect(button(m.play_link_menu_item())).not.toBeNull();
	});

	it('plays later episodes of the session as the pick, which history keeps', async () => {
		// A backend that records whatever id a watch names, on the card's
		// row: only the renderer stands between the pick and the old guess.
		const watched: Record<string, unknown>[] = [];
		server.use(
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				const body = (await request.json()) as Record<string, unknown>;
				watched.push(body);
				const id = (body.kitsu_id ?? undefined) as string | undefined;
				if (id)
					backend.rows = backend.rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: id } : r));
				return new HttpResponse(null, { status: 204 });
			})
		);
		await openPlayer();
		await openPicker();
		await pickAndLink(RIGHT_TITLE);
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			'the note'
		);
		const next = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		)!;
		await until(() => !next.disabled, 'the next episode button');
		const before = FakeEventSource.instances.length;
		next.click();
		await until(() => FakeEventSource.instances.length > before, 'the next episode play');
		const play = FakeEventSource.instances.at(-1)!;
		const asked = new URL(play.url, 'http://x').searchParams;
		expect(asked.get('episode')).toBe('3');
		// Named as the pick, on the card's row; never as the old guess.
		expect(asked.get('guess_row')).toBe(CARD);
		expect(asked.get('guess_id')).toBe(RIGHT);
		expect(asked.get('kitsu_id')).toBeNull();
		// It lands on the card's own listing.
		play.dispatch(
			'done',
			JSON.stringify({
				session_id: 'session-2',
				master_url: '/s/t/master.m3u8',
				media_kind: 'mp4',
				own_listing: true
			})
		);
		await until(() => watched.length > 0, 'the watch');
		expect(watched.every((w) => w.kitsu_id !== GUESS && w.guess_id !== GUESS)).toBe(true);
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(RIGHT);
	});
});

describe('a pick on the player that a correction made elsewhere overtook', () => {
	// The viewer picks on the player, and while that save is out, the
	// same line is corrected again from another surface (as Home's pill
	// does, through the app's link dependency), which saves first. The
	// player's pick saves nothing; the player reads its line again and
	// shows the later answer, not its own question.
	it('reads the line again and shows the answer that stands', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let calls = 0;
		server.use(
			http.post(`${API_BASE}/api/history/link`, async ({ request }) => {
				const body = (await request.json()) as { card: string; rows: string[]; kitsu_id: string };
				backend.linkCalls.push(body);
				calls++;
				if (calls === 1) {
					// The player's: asked first, its read slow.
					await held;
					return HttpResponse.json<LinkOutcome>({
						kitsu_id: body.kitsu_id,
						linked: [],
						overtaken: true
					});
				}
				backend.rows = backend.rows.map((r) =>
					r.id === CARD ? { ...r, kitsu_id: body.kitsu_id, named: true } : r
				);
				return HttpResponse.json<LinkOutcome>({
					kitsu_id: body.kitsu_id,
					linked: [{ row: CARD, previous: null, ep_no: '1', watched_at: null }]
				});
			})
		);
		await openPlayer();
		await openPicker();
		await pickAndLinkHeld(THIRD_TITLE);
		await until(() => calls === 1, "the player's save out");
		// Another surface names the line the OVA, and saves first.
		await appLinkDeps().link(CARD, [CARD], RIGHT);
		release();
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			'the line read again, as the OVA'
		);
		expect(slipText()).not.toContain(guessNote());
	});
});

describe('a player opened again on a line picked for another show', () => {
	// The pick was made with "Keep watching this", and the player was
	// mounted again (the renderer reloaded, or Back to it after a switch):
	// the URL still names the show playing, and the line records the pick.
	it.each([
		['a guessed session', { guess: '1', row: CARD }],
		['a session of the named line', { row: CARD }]
	])('keeps the pick for later episodes and says so (%s)', async (_name, query) => {
		backend.rows = backend.rows.map((r) =>
			r.id === CARD ? { ...r, kitsu_id: RIGHT, named: true } : r
		);
		await openPlayer(query);
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			'the note that the pick is saved'
		);
		expect(button(m.play_link_switch_now(), slip()!)).not.toBeNull();
		const next = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		)!;
		await until(() => !next.disabled, 'the next episode button');
		const before = FakeEventSource.instances.length;
		next.click();
		await until(() => FakeEventSource.instances.length > before, 'the next episode play');
		const asked = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x').searchParams;
		// Named as the pick on the card's row, never as the show playing.
		expect(asked.get('guess_row')).toBe(CARD);
		expect(asked.get('guess_id')).toBe(RIGHT);
		expect(asked.get('kitsu_id')).toBeNull();
	});

	it.each([
		['a guessed session', { guess: '1', row: CARD }],
		['a session of the named line', { row: CARD }]
	])('keeps the ⋯ entry to change the show again (%s)', async (_name, query) => {
		backend.rows = backend.rows.map((r) =>
			r.id === CARD ? { ...r, kitsu_id: RIGHT, named: true } : r
		);
		await openPlayer(query);
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			'the note that the pick is saved'
		);
		await moreMenu();
		await until(() => button(m.play_link_menu_item()) !== null, 'the menu entry');
	});

	it("names the card's row on a session of the named line's plays before the pick is read", async () => {
		// The line's history read is held: the next episode goes out as the
		// page's show, naming the card's row, so the backend keeps the show
		// the user named on the line.
		let release: () => void = () => {};
		const read = new Promise<void>((resolve) => (release = resolve));
		backend.rows = backend.rows.map((r) =>
			r.id === CARD ? { ...r, kitsu_id: RIGHT, named: true } : r
		);
		server.use(
			http.get(`${API_BASE}/api/history`, async () => {
				await read;
				return HttpResponse.json<HistoryEntry[]>(backend.rows);
			})
		);
		try {
			await openPlayer({ row: CARD });
			const next = target.querySelector<HTMLButtonElement>(
				`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
			)!;
			await until(() => !next.disabled, 'the next episode button');
			const before = FakeEventSource.instances.length;
			next.click();
			await until(() => FakeEventSource.instances.length > before, 'the next episode play');
			const asked = new URL(FakeEventSource.instances.at(-1)!.url, 'http://x').searchParams;
			expect(asked.get('kitsu_id')).toBe(GUESS);
			expect(asked.get('card_row')).toBe(CARD);
		} finally {
			release();
			// The released read is answered before the page goes.
			await pageSettled();
		}
	});
});

describe('switching to the pick', () => {
	/** The player's video, at `at` seconds in. */
	function videoAt(at: number) {
		const v = target.querySelector<HTMLVideoElement>('.player-video-slot video')!;
		Object.defineProperty(v, 'currentTime', { configurable: true, get: () => at, set: () => {} });
		v.pause = vi.fn();
		v.play = vi.fn(async () => {});
		return v;
	}

	/** The play the switch asks for: the pick's own. */
	const pickPlay = () =>
		FakeEventSource.instances.find(
			(es) => new URL(es.url, 'http://x').searchParams.get('kitsu_id') === RIGHT
		);

	/** Answer the play the switch asks for, as the backend does. */
	async function answerSwitch() {
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		const play = pickPlay()!;
		const asked = new URL(play.url, 'http://x').searchParams;
		expect(asked.get('episode')).toBe('2');
		// A file the switch opens holds the episode alone: no later place.
		expect(asked.get('place')).toBeNull();
		expect(asked.get('guess_row')).toBeNull();
		expect(asked.get('guess_id')).toBeNull();
		// The band between episodes holds the player meanwhile.
		expect(target.ownerDocument.querySelector('.band')).not.toBeNull();
		// The route mounts a new page for the other show
		// (play/[id]/+layout.svelte, its own test): the page on screen
		// goes before it would see the new URL, which would let it take
		// what the switch left for the next page. The navigation lands
		// there, as SvelteKit's has by the time its goto resolves.
		vi.mocked(goto).mockImplementationOnce(async (href) => {
			if (app) unmount(app);
			app = null;
			openPlayerAt(href);
		});
		play.dispatch(
			'done',
			JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to land');
		return String(vi.mocked(goto).mock.calls.at(-1)?.[0]);
	}

	it('from the picker reloads the player at the same episode and point on the pick', async () => {
		const marks: Record<string, unknown>[] = [];
		server.use(
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				marks.push((await request.json()) as Record<string, unknown>);
				return new HttpResponse(null, { status: 204 });
			})
		);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		const href = await answerSwitch();
		const url = new URL(href, 'http://x');
		expect(url.pathname).toBe(`/play/${RIGHT}`);
		expect(url.searchParams.get('episode')).toBe('2');
		expect(url.searchParams.get('row')).toBe(CARD);
		// The row records the pick now: the session is no guess.
		expect(url.searchParams.get('guess')).toBeNull();
		expect(recoveryResume.consume(RIGHT, 2)).toBe(74);
		expect(toastStore.items).toEqual([]);
		// Landed on the pick's player: its watch is recorded, as the pick.
		await until(() => marks.length > 0, "the pick's watch");
		for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
		expect(marks).toHaveLength(1);
		expect(marks[0].kitsu_id).toBe(RIGHT);
	});

	it("names no source while the switch's play is out", async () => {
		// A debug build's source label (play-source-label.test.ts). The
		// pick plays on a page of its own (play/[id]/+layout.svelte),
		// which reads its session's source afresh as any opened player
		// does; until the switch lands, the page on screen names nothing.
		const sources: Record<string, PlaySource> = {
			'session-1': { origin: { site: 'site-a', server: 'HD-1' }, audio: 'sub' }
		};
		server.use(
			http.get(`${API_BASE}/api/play/source`, ({ request }) => {
				const answer = sources[new URL(request.url).searchParams.get('session') ?? ''];
				return answer
					? HttpResponse.json<PlaySource>(answer)
					: new HttpResponse(null, { status: 404 });
			})
		);
		const label = () =>
			target.querySelector('[data-testid="player-source"]')?.textContent?.trim() ?? null;
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await until(() => label() === 'source: site-a HD-1 · sub', "the session's source");
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		expect(label()).toBeNull();
		await answerSwitch();
	});

	it("asks its own play of the pick, not one some other page warmed for the pick's episode", async () => {
		// A warm of the pick's episode fired without the card, answered: it
		// never asked whether its row keeps the card's line.
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		await getOrFireNow(makeKey(RIGHT, 2, 'sub'), async () => ({
			session_id: 'warmed',
			media_url: '/s/w/file.mp4',
			media_kind: 'mp4',
			cache_hit: false,
			subtitles: []
		}));
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, "the switch's own play of the pick");
		expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('card_row')).toBe(CARD);
	});

	it("asks the pick's steps in the copy the pick's play names", async () => {
		// The pick's own copy is the standard one; the steps the player
		// opening on it reads are asked in that copy, as its play is.
		rememberChoice(RIGHT, 'standard');
		const asked: StepsAsk[] = [];
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				asked.push(...body.asks);
				return HttpResponse.json<{ steps: Steps[] }>({ steps: body.asks.map(fakeStep) });
			})
		);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		await until(() => asked.some((a) => a.kitsu_id === RIGHT), "the pick's steps asked");
		for (const ask of asked.filter((a) => a.kitsu_id === RIGHT)) {
			expect(ask.version).toBe('standard');
		}
	});

	it('does not take a pick the viewer is further along in back to the episode playing', async () => {
		// The viewer watched the pick on its own listing up to episode 6;
		// the card's line, a wrong guess, is at episode 2. "Switch to it
		// now" asks the pick's stream for episode 2, and that play's watch
		// takes the pick's own row back from 6 to 2 (the backend's
		// "last watched"), so Continue Watching offers episode 2 of a show
		// the viewer was at 6 in. Which fix is the maintainer's call; this
		// pins the one recommended, opening the pick where the viewer left
		// it, and is rewritten in its own red if another is chosen.
		backend.rows = [
			...backend.rows,
			{ ep_no: '6', id: PICK_OWN, title: RIGHT_TITLE, kitsu_id: RIGHT }
		];
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		const asked = Number(new URL(pickPlay()!.url, 'http://x').searchParams.get('episode'));
		expect(asked).toBeGreaterThanOrEqual(6);
	});

	it("names no version for the pick's Uncensored, with the video sources switched off", async () => {
		// With the switch off a request naming none plays the uncensored
		// copy; naming it too would cache the same listing under a second
		// key. The choice was kept by a launch with the switch on.
		rememberChoice(RIGHT, 'uncensored');
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(0);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		expect(new URL(pickPlay()!.url, 'http://x').searchParams.has('version')).toBe(false);
	});

	it("carries the copy chosen for the pick when its play was asked into the pick's player", async () => {
		rememberChoice(RIGHT, 'standard');
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(0);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		expect(new URL(pickPlay()?.url ?? '', 'http://x').searchParams.get('version') ?? 'none').toBe(
			'standard'
		);
		const url = new URL(await answerSwitch(), 'http://x');
		expect(url.searchParams.get('chose')).toBe('standard');
	});

	it('starts the pick at 0:00 when the switch was made there, over a point the pick kept', async () => {
		// The pick's episode 2 was left at ten minutes on an earlier visit.
		savePosition(RIGHT, 2, 600, 1420);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(0);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await answerSwitch();
		expect(recoveryResume.consume(RIGHT, 2)).toBe(0);
	});

	it('opens a pick the viewer is further along in where they left it, and says so', async () => {
		// The pick's own row is at episode 6, watched through: Continue
		// goes on to 7.
		backend.rows = [
			...backend.rows,
			{ ep_no: '6', id: PICK_OWN, title: RIGHT_TITLE, kitsu_id: RIGHT }
		];
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the pick among the candidates');
		row()!.click();
		await until(
			() => (dialog()?.textContent ?? '').includes(m.play_link_switch_hint_own({ episode: '7' })),
			'the step saying where the pick picks up'
		);
		button(m.play_link_switch_now(), dialog()!)!.click();
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('episode')).toBe('7');
		// The card's point is not the pick's: none is carried.
		expect(recoveryResume.consume(RIGHT, 7)).toBeNull();
	});

	it('has where the player goes from the episode the pick opens on answered as it opens', async () => {
		// The pick's own row is at episode 10, watched through: the
		// switch opens 11, which no other case here opens, so no answer
		// kept from another case is the one found. The player the switch
		// opens draws its Previous and Next buttons from that answer, so
		// it is in by then, as they always drew at once.
		backend.rows = [
			...backend.rows,
			{ ep_no: '10', id: PICK_OWN, title: RIGHT_TITLE, kitsu_id: RIGHT }
		];
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		await openPicker();
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the pick among the candidates');
		row()!.click();
		await until(
			() => (dialog()?.textContent ?? '').includes(m.play_link_switch_hint_own({ episode: '11' })),
			'the step saying where the pick picks up'
		);
		button(m.play_link_switch_now(), dialog()!)!.click();
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		// `drawAnswered` reads what is kept, asking nothing.
		const answered = () =>
			new StepsBook(askSteps).drawAnswered('player', {
				cap: null,
				extras: [],
				playing: 11,
				kitsu_id: RIGHT,
				mode: 'sub'
			}) !== undefined;
		let answeredAtOpen = false;
		vi.mocked(goto).mockImplementationOnce(async () => {
			answeredAtOpen = answered();
		});
		pickPlay()!.dispatch(
			'done',
			JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to land');
		expect(answeredAtOpen).toBe(true);
	});

	describe('with the video sources on, across a file that holds two episodes', () => {
		// The pick's sources keep its first file as holding episodes 1 and
		// 2, 2 beginning 24 minutes in: the backend names that file for a
		// place in 2.
		const OPENS = { episode: 1, at: 1440 };
		/** What the page asked of the switch-episode route. */
		let asked: SwitchEpisodeRequest[];

		function answerWith(answer: SwitchEpisode) {
			asked = [];
			server.use(
				http.post(`${API_BASE}/api/history/switch-episode`, async ({ request }) => {
					asked.push((await request.json()) as SwitchEpisodeRequest);
					return HttpResponse.json<SwitchEpisode>(answer);
				})
			);
		}

		/** The play the switch asks for, answered; where the player opens.
		 *  The route mounts a new page for the pick, which the navigation
		 *  lands on, as `answerSwitch` has it: a switch whose player
		 *  never opened leaves nothing for a later page. */
		async function land() {
			const play = pickPlay()!;
			vi.mocked(goto).mockImplementationOnce(async (href) => {
				if (app) unmount(app);
				app = null;
				openPlayerAt(href);
			});
			play.dispatch(
				'done',
				JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
			);
			await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to land');
			return new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
		}

		it("opens the pick's own place in that file where the episode begins, as Continue does", async () => {
			// The pick's own row is at 2, left five minutes in; the card plays
			// episode 1.
			backend.rows = [
				...backend.rows,
				{ ep_no: '2', id: PICK_OWN, title: RIGHT_TITLE, kitsu_id: RIGHT }
			];
			savePosition(RIGHT, 2, 300, 1420);
			answerWith({ episode: 2, opens: OPENS, holds_to: 2 });
			await openPlayer({ guess: '1', row: CARD, episode: '1' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the pick among the candidates');
			row()!.click();
			// The step names the video the switch opens, the file of 1 and 2,
			// where the viewer left it.
			await until(
				() =>
					(dialog()?.textContent ?? '').includes(
						m.play_link_switch_hint_own_range({ range: '1–2' })
					),
				'the step saying where the pick picks up'
			);
			button(m.play_link_switch_now(), dialog()!)!.click();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			// Asked in the audio the pick plays in.
			expect(asked.at(-1)).toMatchObject({ pick: RIGHT, episode: 1, mode: 'sub' });
			const params = new URL(pickPlay()!.url, 'http://x').searchParams;
			expect(params.get('episode')).toBe('1');
			expect(params.get('place')).toBe('2');
			const url = await land();
			expect(url.searchParams.get('episode')).toBe('1');
			// The place is kept in the file, as Continue keeps it: five
			// minutes into 2, which begins 24 minutes in.
			expect(readKept(RIGHT, 1)).toEqual({ seconds: 1740, holds: { last: 2, split: 1440 } });
			// The card's point is not the pick's: none is carried.
			expect(recoveryResume.consume(RIGHT, 1)).toBeNull();
		});

		it("opens the pick's own point kept past where the later episode of its file begins, as Continue does", async () => {
			// The pick's own row is at 3, whose file holds 4 too from 1440 s,
			// and its point there was kept 60 s into 4. The backend names 3,
			// in no earlier file; Continue asks 3's play with 4 beside it.
			backend.rows = [
				...backend.rows,
				{ ep_no: '3', id: PICK_OWN, title: RIGHT_TITLE, kitsu_id: RIGHT }
			];
			savePosition(RIGHT, 3, 1500, Number.NaN, undefined, null, { last: 4, split: 1440 });
			answerWith({ episode: 3 });
			await openPlayer({ guess: '1', row: CARD, episode: '1' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			const params = new URL(pickPlay()!.url, 'http://x').searchParams;
			expect(params.get('episode')).toBe('3');
			expect(params.get('place')).toBe('4');
		});

		it("asks from the place the card's own file is at, when that file holds a later episode too", async () => {
			// The card's session plays a file that holds 1 and 2, 2 beginning
			// 1440 s in, and stands 60 s into 2. The pick keeps no such file.
			answerWith({ episode: null });
			await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			// The picker takes where playback stands as it opens.
			videoAt(1500);
			await openPicker();
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the pick among the candidates');
			row()!.click();
			// The step names where the moment is: 2, a minute in.
			await until(
				() =>
					(dialog()?.textContent ?? '').includes(
						m.play_link_switch_hint({ episode: '2', time: formatTime(60) })
					),
				'the step saying where the pick picks up'
			);
			button(m.play_link_switch_now(), dialog()!)!.click();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			// The step's own question and the switch's ask from the same
			// place, so the step says where the switch goes.
			expect(asked.length).toBeGreaterThan(1);
			expect(asked.map((a) => a.episode)).toEqual(asked.map(() => 2));
			expect(asked.at(-1)).toMatchObject({ pick: RIGHT, episode: 2 });
			const params = new URL(pickPlay()!.url, 'http://x').searchParams;
			expect(params.get('episode')).toBe('2');
			expect(params.get('place')).toBeNull();
			await land();
			expect(recoveryResume.consume(RIGHT, 2)).toBe(60);
		});

		it('names the video playing as one in the picker, warning of a pick that lists fewer, and asks from the episode the moment is in', async () => {
			// The card's session plays a file that holds 1 and 2, 2 beginning
			// 1440 s in, and stands 60 s into 2. The pick lists one episode.
			answerWith({ episode: null });
			const oneEpisode = { ...show(RIGHT), episode_count: 1, subtype: 'TV' };
			const candidatesAsked: CandidatesRequest[] = [];
			server.use(
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([show(GUESS), oneEpisode])
				),
				http.get(`${API_BASE}/api/kitsu/anime/${RIGHT}`, () =>
					HttpResponse.json<KitsuAnimeRef>(oneEpisode)
				),
				http.post(`${API_BASE}/api/history/link-candidates`, async ({ request }) => {
					// Noted, then answered by the fake backend's own route.
					candidatesAsked.push((await request.clone().json()) as CandidatesRequest);
					return undefined;
				})
			);
			await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(1500).dispatchEvent(new Event('timeupdate'));
			await openPicker();
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the pick among the candidates');
			// The candidates are measured against the episode the moment is in.
			expect(candidatesAsked.length).toBeGreaterThan(0);
			expect(candidatesAsked.map((a) => a.episode)).toEqual(candidatesAsked.map(() => 2));
			// The video playing is one: the picker names all it holds.
			expect(dialog()!.textContent).toContain(
				m.play_link_dialog_body_range({ range: '1–2', title: TITLE })
			);
			row()!.click();
			await until(
				() =>
					(dialog()?.textContent ?? '').includes(
						m.play_link_warning_episodes({ range: '1–2', count: '1' })
					),
				'the warning naming the video playing'
			);
			// The step's line waits for the backend's answer on the pick; a
			// pick of one episode is picked up at the time alone.
			await until(
				() =>
					(dialog()?.textContent ?? '').includes(
						m.play_link_switch_hint_single({ time: formatTime(60) })
					),
				'the step naming the time in 2'
			);
		});

		it("names the pick's video of several the switch opens, at the time in it", async () => {
			// The card stands 60 s into 2, in its file of 1 and 2. The pick
			// keeps 2 inside its own file of 1 and 2, from 1440 s: the switch
			// opens that file, 25 minutes in.
			answerWith({ episode: null, opens: OPENS, holds_to: 2 });
			await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(1500);
			await openPicker();
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the pick among the candidates');
			row()!.click();
			await until(
				() =>
					(dialog()?.textContent ?? '').includes(
						m.play_link_switch_hint_range({ range: '1–2', time: formatTime(1500) })
					),
				'the step naming the video the switch opens'
			);
			button(m.play_link_switch_now(), dialog()!)!.click();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			// What the step named is what the switch plays: the file of 1 and
			// 2, at 1500 s.
			const params = new URL(pickPlay()!.url, 'http://x').searchParams;
			expect(params.get('episode')).toBe('1');
			expect(params.get('place')).toBe('2');
			await land();
			expect(recoveryResume.consume(RIGHT, 1, { covers: 2, split: 1440 })).toBe(1500);
		});

		it('warns of a pick that lists fewer than the video playing holds, before the later episode too', async () => {
			// The same file, 60 s in: the place is 1, which the pick lists,
			// but the video playing holds 2 as well.
			answerWith({ episode: null });
			const oneEpisode = { ...show(RIGHT), episode_count: 1, subtype: 'TV' };
			server.use(
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([show(GUESS), oneEpisode])
				),
				http.get(`${API_BASE}/api/kitsu/anime/${RIGHT}`, () =>
					HttpResponse.json<KitsuAnimeRef>(oneEpisode)
				)
			);
			await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(60).dispatchEvent(new Event('timeupdate'));
			await openPicker();
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the pick among the candidates');
			row()!.click();
			await until(
				() =>
					(dialog()?.textContent ?? '').includes(
						m.play_link_warning_episodes({ range: '1–2', count: '1' })
					),
				'the warning naming the video playing'
			);
		});

		/** Opens the picker from the ⋯ menu. */
		async function openFromMenu() {
			await until(() => slipText().includes(guessNote()), 'the slip');
			await moreMenu();
			await until(() => button(m.play_link_menu_item()) !== null, 'the menu entry');
			button(m.play_link_menu_item())!.click();
			await until(() => dialog()?.open === true, 'the picker');
		}

		for (const [entry, open] of [
			['the ⋯ menu', openFromMenu],
			['the slip', openPicker]
		] as const) {
			it(`takes the place once as the picker opens from ${entry}, from the video, and keeps it`, async () => {
				// The video stands 60 s into 2 of a file holding 1 and 2, but the
				// player has not heard a time update since it began: the place is
				// read from the video as the picker opens.
				answerWith({ episode: null });
				await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
				await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
				const video = videoAt(1500);
				await open();
				await until(
					() =>
						(dialog()?.textContent ?? '').includes(
							m.play_link_dialog_body_range({ range: '1–2', title: TITLE })
						),
					'the picker naming the video playing as one'
				);
				// A time update while the picker is open, back before 2 begins,
				// moves nothing the picker or its switch says.
				Object.defineProperty(video, 'currentTime', { configurable: true, get: () => 1400 });
				video.dispatchEvent(new Event('timeupdate'));
				const row = () =>
					Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
						(b.textContent ?? '').includes(RIGHT_TITLE)
					);
				await until(() => row() !== undefined, 'the pick among the candidates');
				row()!.click();
				await until(
					() =>
						(dialog()?.textContent ?? '').includes(
							m.play_link_switch_hint({ episode: '2', time: formatTime(60) })
						),
					'the step from the place the picker opened at'
				);
				button(m.play_link_switch_now(), dialog()!)!.click();
				await until(() => pickPlay() !== undefined, 'the play of the pick');
				expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('episode')).toBe('2');
				await land();
				expect(recoveryResume.consume(RIGHT, 2)).toBe(60);
				// The step's preview asked from the place the picker opened at,
				// and nothing asked again from the moment once it closed.
				expect(asked.length).toBeGreaterThan(0);
				expect(asked.map((a) => a.episode)).toEqual(asked.map(() => 2));
			});
		}

		const MOVES = {
			// Auto-play's step, its answer in after the picker opened.
			'a step on to the next file': {
				opens: { episode: '2', time: 60, at: 60 },
				moves: { episode: '3' },
				plays: { episode: '3' }
			},
			// Back under the picker, to a file that holds the episode it opened
			// at too, but stands in its own.
			'a move back to a file that holds the episode it opened at': {
				opens: { episode: '2', time: 60, at: 60 },
				moves: { episode: '1', covers: '2', split: '1440' },
				plays: { range: '1–2' }
			},
			// A play of the same episode again (a Reload, or the player's own
			// recovery) that says, as the one before did not, that its file
			// holds 2 too, from 1440 s. It carries the point it was asked
			// from, as a recovery does, and stands there: in 2.
			'a play of the same episode again that says its file holds the next one too': {
				opens: { episode: '1', time: 1500, at: 1500 },
				moves: { episode: '1', covers: '2', split: '1440' },
				plays: { range: '1–2' },
				carries: 1500
			}
		} as const;
		for (const [move, entry] of Object.entries(MOVES)) {
			const { opens, moves, plays } = entry;
			const carries = 'carries' in entry ? entry.carries : null;
			it(`keeps the place it opened at through ${move} under it, while the player names the file on screen`, async () => {
				answerWith({ episode: null });
				await openPlayer({ guess: '1', row: CARD, episode: opens.episode });
				await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
				videoAt(opens.at).dispatchEvent(new Event('timeupdate'));
				await openPicker();
				const body = m.play_link_dialog_body({ episode: opens.episode, title: TITLE });
				await until(
					() => (dialog()?.textContent ?? '').includes(body),
					`the picker naming ${opens.episode}`
				);
				if (carries !== null) recoveryResume.capture(GUESS, Number(opens.episode), carries);
				setUrl(`/play/${GUESS}`, {
					session: 'session-2',
					kind: 'mp4',
					guess: '1',
					row: CARD,
					...moves
				});
				const bar = () => target.querySelector('.np-ep')?.textContent?.trim();
				// The player names the video on screen, as one where it holds
				// several episodes.
				const playing =
					'range' in plays
						? m.play_now_playing_episodes_label({ range: plays.range })
						: m.play_now_playing_episode_label({ episode: plays.episode });
				await until(() => bar() === playing, `the bar naming ${playing}`);
				expect(dialog()?.open).toBe(true);
				expect(dialog()!.textContent).toContain(body);
				const row = () =>
					Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
						(b.textContent ?? '').includes(RIGHT_TITLE)
					);
				await until(() => row() !== undefined, 'the pick among the candidates');
				row()!.click();
				const hint = m.play_link_switch_hint({
					episode: opens.episode,
					time: formatTime(opens.time)
				});
				await until(
					() => (dialog()?.textContent ?? '').includes(hint),
					'the step from the place the picker opened at'
				);
				// The switch picks up where the step says.
				button(m.play_link_switch_now(), dialog()!)!.click();
				await until(() => pickPlay() !== undefined, 'the play of the pick');
				expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('episode')).toBe(
					opens.episode
				);
				await land();
				expect(recoveryResume.consume(RIGHT, Number(opens.episode))).toBe(opens.time);
				expect(asked.map((a) => a.episode)).toEqual(asked.map(() => Number(opens.episode)));
			});
		}

		for (const [entry, open] of [
			['the ⋯ menu', openFromMenu],
			['the slip', openPicker]
		] as const) {
			it(`opened from ${entry} while the stream is on its way to its resume point, asks from that point`, async () => {
				// Episode 1 was left 60 s into 2, in a file holding 1 and 2.
				// The stream is still on its way there: its resume hold is on,
				// and the video reads zero.
				savePosition(GUESS, 1, 1500, Number.NaN, undefined, null, { last: 2, split: 1440 });
				answerWith({ episode: null });
				await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
				await until(() => target.querySelector('.player-resuming') !== null, 'the resume hold');
				await open();
				await until(
					() =>
						(dialog()?.textContent ?? '').includes(
							m.play_link_dialog_body_range({ range: '1–2', title: TITLE })
						),
					'the picker naming the video playing as one'
				);
				await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
				await until(() => pickPlay() !== undefined, 'the play of the pick');
				expect(asked.map((a) => a.episode)).toEqual(asked.map(() => 2));
				expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('episode')).toBe('2');
				await land();
				expect(recoveryResume.consume(RIGHT, 2)).toBe(60);
			});
		}

		it('switched to from the slip while the stream is on its way to its resume point, picks up at that point', async () => {
			savePosition(GUESS, 1, 1500, Number.NaN, undefined, null, { last: 2, split: 1440 });
			answerWith({ episode: null });
			await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
			await until(() => target.querySelector('.player-resuming') !== null, 'the resume hold');
			await openPicker();
			await pickAndLink(RIGHT_TITLE);
			await until(() => button(m.play_link_switch_now(), slip() ?? target) !== null, 'Switch');
			expect(target.querySelector('.player-resuming')).not.toBeNull();
			button(m.play_link_switch_now(), slip()!)!.click();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('episode')).toBe('2');
			await land();
			expect(recoveryResume.consume(RIGHT, 2)).toBe(60);
		});

		it('holds the episode on screen through the switch while the stream reaches its resume point, and plays it on when the switch fails', async () => {
			savePosition(GUESS, 1, 1500, Number.NaN, undefined, null, { last: 2, split: 1440 });
			answerWith({ episode: null });
			// The stream gets a length here, which asks for its skip times.
			server.use(
				http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
					HttpResponse.json<SkipInterval[]>([])
				)
			);
			await openPlayer({ guess: '1', row: CARD, episode: '1', covers: '2', split: '1440' });
			await until(() => target.querySelector('.player-resuming') !== null, 'the resume hold');
			// The element as a browser plays it: a play is reported, and the
			// seek moves the playhead.
			const v = target.querySelector<HTMLVideoElement>('.player-video-slot video')!;
			let paused = true;
			let at = 0;
			Object.defineProperty(v, 'paused', { configurable: true, get: () => paused });
			Object.defineProperty(v, 'duration', { configurable: true, get: () => 2880 });
			Object.defineProperty(v, 'currentTime', {
				configurable: true,
				get: () => at,
				set: (t: number) => (at = t)
			});
			const pause = vi.fn(() => {
				paused = true;
			});
			const play = vi.fn(async () => {
				paused = false;
				v.dispatchEvent(new Event('play'));
			});
			v.pause = pause;
			v.play = play;
			await openPicker();
			await pickAndLink(RIGHT_TITLE);
			await until(() => button(m.play_link_switch_now(), slip() ?? target) !== null, 'Switch');
			button(m.play_link_switch_now(), slip()!)!.click();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			// While the pick's stream is asked for, the stream on screen
			// reaches its point, and its resume hold starts it there.
			v.dispatchEvent(new Event('loadedmetadata'));
			v.dispatchEvent(new Event('seeked'));
			await until(() => play.mock.calls.length > 0, 'the resume hold starting it');
			expect(paused).toBe(true);
			pickPlay()!.dispatch('error', JSON.stringify({ kind: 'timeout' }));
			await until(
				() => toastWith(m.play_link_switch_failed({ title: RIGHT_TITLE })) !== undefined,
				'the failure'
			);
			// The episode goes on where it was on its way to.
			await until(() => !paused, 'playback again');
			expect(at).toBe(1500);
		});

		/** Switches to the pick across its file of 1 and 2, the play of
		 *  the pick answered and its navigation stubbed by `nav`. The play
		 *  asked, and the watches marked. */
		async function switchIntoTheFile(nav: (href: string) => void | Promise<void>) {
			const marks: string[] = [];
			server.use(
				http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
					marks.push(((await request.json()) as { episode: string }).episode);
					return new HttpResponse(null, { status: 204 });
				})
			);
			answerWith({ episode: null, opens: OPENS, holds_to: 2 });
			await openPlayer();
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			const params = new URL(pickPlay()!.url, 'http://x').searchParams;
			vi.mocked(goto).mockImplementationOnce(async (href) => {
				// The route mounts a new page for the pick.
				if (app) unmount(app);
				app = null;
				await nav(String(href));
			});
			pickPlay()!.dispatch(
				'done',
				JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
			);
			await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
			return { params, marks };
		}
		const quiet = async () => {
			for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
		};

		it("asks the pick's file with the backend writing no history, and records it once the pick's player opened", async () => {
			let land: (() => void) | null = null;
			const { params, marks } = await switchIntoTheFile(
				(href) =>
					new Promise<void>((r) => {
						land = () => {
							openPlayerAt(href);
							r();
						};
					})
			);
			expect(params.get('record_later')).toBe('1');
			expect(params.get('place')).toBe('2');
			await quiet();
			expect(marks).toEqual([]);
			land!();
			await until(() => marks.length > 0, 'the watch recorded');
			await quiet();
			// Once, under the file's episode the play asked for and landed on.
			expect(marks).toEqual(['1']);
		});

		for (const [what, at] of [
			['a later navigation overtook the switch', () => landAt('/elsewhere')],
			['the player route failed and its error page shows', (href: string) => landOnErrorAt(href)],
			["the pick's play page threw as it rendered", (href: string) => landAt(href)]
		] as const) {
			it(`records nothing, and leaves nothing for a later page, when ${what}`, async () => {
				const { marks } = await switchIntoTheFile(at);
				await quiet();
				expect(marks).toEqual([]);
				expect(recoveryResume.consume(RIGHT, 1, { covers: 2, split: 1440 })).toBeNull();
			});
		}

		it("carries the card's point into the pick's file that holds the card's episode", async () => {
			answerWith({ episode: null, opens: OPENS, holds_to: 2 });
			await openPlayer();
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			const params = new URL(pickPlay()!.url, 'http://x').searchParams;
			expect(params.get('episode')).toBe('1');
			expect(params.get('place')).toBe('2');
			const url = await land();
			expect(url.searchParams.get('episode')).toBe('1');
			// 74 s into 2, in the file that holds it from 1440 s.
			expect(recoveryResume.consume(RIGHT, 1, { covers: 2, split: 1440 })).toBe(1514);
		});
	});

	it("keeps the card's episode for a pick the viewer is not further along in", async () => {
		backend.rows = [
			...backend.rows,
			{ ep_no: '1', id: PICK_OWN, title: RIGHT_TITLE, kitsu_id: RIGHT }
		];
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		const href = await answerSwitch();
		expect(new URL(href, 'http://x').searchParams.get('episode')).toBe('2');
		expect(recoveryResume.consume(RIGHT, 2)).toBe(74);
	});

	it('from the slip after keeping watching does the same', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(30);
		await openPicker();
		await pickAndLink(RIGHT_TITLE);
		await until(() => button(m.play_link_switch_now(), slip() ?? target) !== null, 'Switch');
		button(m.play_link_switch_now(), slip()!)!.click();
		const href = await answerSwitch();
		expect(new URL(href, 'http://x').pathname).toBe(`/play/${RIGHT}`);
		expect(recoveryResume.consume(RIGHT, 2)).toBe(30);
	});

	it('from the slip after the episode was handed to another player, picks up where it was let go of', async () => {
		server.use(
			http.post(`${API_BASE}/api/play/external`, () => new HttpResponse(null, { status: 202 }))
		);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		// An mp4 stream 30 s in: handed off, it is let go of, and the
		// element, unloaded, reads zero.
		const v = target.querySelector<HTMLVideoElement>('.player-video-slot video')!;
		let at = 30;
		Object.defineProperty(v, 'currentTime', {
			configurable: true,
			get: () => at,
			set: (t: number) => (at = t)
		});
		v.load = vi.fn(() => {
			at = 0;
		});
		v.pause = vi.fn();
		v.play = vi.fn(async () => {});
		await moreMenu();
		const item = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
				(b.textContent ?? '').includes(externalOpenLabel('mpv'))
			);
		await until(() => item() !== undefined, 'the external player menu item');
		item()!.click();
		await until(() => at === 0, 'the stream let go of');
		await openPicker();
		await pickAndLink(RIGHT_TITLE);
		await until(() => button(m.play_link_switch_now(), slip() ?? target) !== null, 'Switch');
		button(m.play_link_switch_now(), slip()!)!.click();
		await answerSwitch();
		expect(recoveryResume.consume(RIGHT, 2)).toBe(30);
	});

	it('records nothing, and leaves nothing for a later page, when a later navigation overtook the switch', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the page is somewhere else, and the pick's player never
		// opened.
		let marks = 0;
		server.use(
			http.post(`${API_BASE}/api/play/mark-watched`, () => {
				marks += 1;
				return new HttpResponse(null, { status: 204 });
			})
		);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		vi.mocked(goto).mockImplementationOnce(async () => {
			if (app) unmount(app);
			app = null;
			landAt('/elsewhere');
		});
		pickPlay()!.dispatch(
			'done',
			JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
		expect(marks).toBe(0);
		expect(recoveryResume.consume(RIGHT, 2)).toBeNull();
	});

	it("records nothing, and leaves nothing for a later page, when the pick's play page threw as it rendered", async () => {
		// The pick's play page threw as it rendered. SvelteKit (2.59.1)
		// leaves that navigation unsettled; this stub settles it where a
		// router that did would: on its player's URL with no error page,
		// and no player opened.
		let marks = 0;
		server.use(
			http.post(`${API_BASE}/api/play/mark-watched`, () => {
				marks += 1;
				return new HttpResponse(null, { status: 204 });
			})
		);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		vi.mocked(goto).mockImplementationOnce(async (href) => {
			if (app) unmount(app);
			app = null;
			landAt(href);
		});
		pickPlay()!.dispatch(
			'done',
			JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
		expect(marks).toBe(0);
		expect(recoveryResume.consume(RIGHT, 2)).toBeNull();
	});

	it('records nothing, and leaves nothing for a later page, when the player route failed and its error page shows', async () => {
		// SvelteKit renders its error page at the player's URL when the
		// route fails: the navigation lands there, and no player opened.
		let marks = 0;
		server.use(
			http.post(`${API_BASE}/api/play/mark-watched`, () => {
				marks += 1;
				return new HttpResponse(null, { status: 204 });
			})
		);
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		vi.mocked(goto).mockImplementationOnce(async (href) => {
			if (app) unmount(app);
			app = null;
			landOnErrorAt(href);
		});
		pickPlay()!.dispatch(
			'done',
			JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
		expect(marks).toBe(0);
		expect(recoveryResume.consume(RIGHT, 2)).toBeNull();
	});

	it('keeps the audio watched in for the switched session when the choice cannot be kept', async () => {
		rememberAudio(GUESS, 'dub');
		const storage = window.localStorage;
		const write = storage.setItem.bind(storage);
		const setItem = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
			if (key === AUDIO_KEY) throw new Error('quota');
			write(key, value);
		});
		const modes: string[] = [];
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { kitsu_id?: string; mode?: string };
				if (body.kitsu_id === RIGHT) modes.push(String(body.mode));
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 26,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			})
		);
		try {
			setParams({ id: GUESS });
			setUrl(`/play/${GUESS}`, {
				session: 'session-1',
				kind: 'mp4',
				episode: '2',
				guess: '1',
				row: CARD
			});
			app = mount(PlayRoute, { target });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			vi.mocked(goto).mockImplementationOnce(async (href) => {
				const next = new URL(String(href), 'http://127.0.0.1:31337');
				setParams({ id: next.pathname.split('/').at(-1)! });
				setUrl(next.pathname, Object.fromEntries(next.searchParams));
			});
			pickPlay()!.dispatch(
				'done',
				JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
			);
			await until(
				() => (target.querySelector('a.np-link')?.textContent ?? '').includes(RIGHT_TITLE),
				"the pick's player"
			);
			await until(() => modes.length > 0, "the pick's player asking what it can play");
			expect(modes.every((m) => m === 'dub')).toBe(true);
		} finally {
			setItem.mockRestore();
		}
	});

	it('opens a session that says once what plays now, with the ⋯ entry to change it again', async () => {
		// The route as SvelteKit renders it, its layout around the page,
		// and a navigation that moves the route param as SvelteKit's does:
		// the page that switched never sees the other show's URL.
		setParams({ id: GUESS });
		setUrl(`/play/${GUESS}`, {
			session: 'session-1',
			kind: 'mp4',
			episode: '2',
			guess: '1',
			row: CARD
		});
		const consumed = vi.spyOn(recoveryResume, 'consume');
		app = mount(PlayRoute, { target });
		await until(
			() => (target.querySelector('a.np-link')?.textContent ?? '').includes(GUESS_TITLE),
			'the now-playing row'
		);
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		const before = videoAt(74);
		before.playbackRate = 1.5;
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		vi.mocked(goto).mockImplementationOnce(async (href) => {
			const next = new URL(String(href), 'http://127.0.0.1:31337');
			setParams({ id: next.pathname.split('/').at(-1)! });
			setUrl(next.pathname, Object.fromEntries(next.searchParams));
		});
		pickPlay()!.dispatch(
			'done',
			JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
		);
		await until(
			() => (target.querySelector('a.np-link')?.textContent ?? '').includes(RIGHT_TITLE),
			"the pick's player"
		);
		await until(
			() => slipText().includes(m.play_link_switched_note({ title: RIGHT_TITLE })),
			'the switched note'
		);
		expect(slip()!.querySelector('button:not(.hide)')).toBeNull();
		// The pick's player, and it alone, resumes from the point carried.
		const handed = consumed.mock.calls
			.map(([show, episode], i) => [[show, episode], consumed.mock.results[i].value] as const)
			.filter(([, at]) => at !== null);
		expect(handed).toEqual([[[RIGHT, 2], 74]]);
		consumed.mockRestore();
		// The speed goes along once the pick's stream has loaded, as the
		// speed playing, not as a default a later episode would fall
		// back to.
		const after = target.querySelector<HTMLVideoElement>('.player-video-slot video')!;
		after.dispatchEvent(new Event('loadedmetadata'));
		expect(after.playbackRate).toBe(1.5);
		expect(after.defaultPlaybackRate).toBe(1);
		await moreMenu();
		expect(button(m.play_link_menu_item())).not.toBeNull();
	});

	it('plays the pick in its own Sub or Dub, the Settings value only the default', async () => {
		// The picked show was watched dubbed before; Settings say sub.
		rememberAudio(RIGHT, 'dub');
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
	});

	it('carries the audio watched in to a pick with none of its own, and switches in it', async () => {
		// The guessed show was watched dubbed; the pick has no choice.
		rememberAudio(GUESS, 'dub');
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
		expect(storedAudio(RIGHT)).toBe('dub');
	});

	it('carries the audio the session was started in to a pick with none of its own, over the Settings', async () => {
		// The session was started in Dub; the Settings, read here, say Sub.
		await openPlayer({ guess: '1', row: CARD, show_audio: 'dub' });
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
		expect(storedAudio(RIGHT)).toBe('dub');
	});

	it('carries the guessed show’s audio when the pick is saved after the viewer left', async () => {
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
		await openPlayer();
		await openPicker();
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the pick among the candidates');
		row()!.click();
		const keep = () => button(m.play_link_keep_watching(), dialog()!);
		await until(() => keep() !== null && !keep()!.disabled, 'Keep watching this');
		keep()!.click();
		// The viewer leaves for another show's player while the pick is saved.
		unmount(app!);
		app = null;
		setParams({ id: '777' });
		setUrl('/play/777');
		release();
		await until(() => backend.linkCalls.length === 1, 'the link');
		await until(() => storedAudio(RIGHT) !== undefined, 'the audio carried');
		expect(storedAudio(RIGHT)).toBe('dub');
	});

	it('carries the audio the session was started in when the pick is saved after the viewer left', async () => {
		// The session was started in Dub; the Settings, read here, say Sub.
		// The viewer is on a player started in Sub when the pick is saved.
		let release: () => void = () => {};
		const saved = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			http.post(`${API_BASE}/api/history/link`, async () => {
				await saved;
			})
		);
		await openPlayer({ guess: '1', row: CARD, show_audio: 'dub' });
		await openPicker();
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the pick among the candidates');
		row()!.click();
		const keep = () => button(m.play_link_keep_watching(), dialog()!);
		await until(() => keep() !== null && !keep()!.disabled, 'Keep watching this');
		keep()!.click();
		unmount(app!);
		app = null;
		setParams({ id: '777' });
		setUrl('/play/777', { session: 'session-7', kind: 'mp4', episode: '1', show_audio: 'sub' });
		release();
		await until(() => backend.linkCalls.length === 1, 'the link');
		await until(() => storedAudio(RIGHT) !== undefined, 'the audio carried');
		expect(storedAudio(RIGHT)).toBe('dub');
	});

	for (const on of [false, true]) {
		describe(`with the video sources ${on ? 'on' : 'off'}, a video that holds one episode`, () => {
			type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
			let bridge: FlagsBridge['aniGui'] | null = null;
			beforeEach(() => {
				factsSeen(`change-show-plain-${on}-before`);
				factsSeen(`change-show-plain-${on}`);
				if (!on) return;
				const w = window as unknown as FlagsBridge;
				bridge = w.aniGui;
				w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
			});
			afterEach(() => {
				if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
				bridge = null;
			});

			it('switched to from the slip while the stream is on its way to its resume point, picks up at that point', async () => {
				// Episode 2 was left 25 minutes in, in a file of its own; the
				// switch opens the card's episode and point.
				savePosition(GUESS, 2, 1500, Number.NaN);
				const asked: SwitchEpisodeRequest[] = [];
				server.use(
					http.post(`${API_BASE}/api/history/switch-episode`, async ({ request }) => {
						asked.push((await request.json()) as SwitchEpisodeRequest);
						return HttpResponse.json<SwitchEpisode>({ episode: null });
					})
				);
				await openPlayer();
				// The stream is still on its way there: its resume hold is on.
				await until(() => target.querySelector('.player-resuming') !== null, 'the resume hold');
				await openPicker();
				await pickAndLink(RIGHT_TITLE);
				await until(() => button(m.play_link_switch_now(), slip() ?? target) !== null, 'Switch');
				expect(target.querySelector('.player-resuming')).not.toBeNull();
				button(m.play_link_switch_now(), slip()!)!.click();
				await until(() => pickPlay() !== undefined, 'the play of the pick');
				const play = new URL(pickPlay()!.url, 'http://x').searchParams;
				expect(play.get('episode')).toBe('2');
				// A file that holds the episode alone: no later place in it.
				expect(play.get('place')).toBeNull();
				expect(asked.length).toBeGreaterThan(0);
				expect(asked.map((a) => a.episode)).toEqual(asked.map(() => 2));
				vi.mocked(goto).mockImplementationOnce(async (href) => {
					if (app) unmount(app);
					app = null;
					openPlayerAt(href);
				});
				pickPlay()!.dispatch(
					'done',
					JSON.stringify({
						session_id: 'session-9',
						master_url: '/s/u/file.mp4',
						media_kind: 'mp4'
					})
				);
				await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to land');
				const landed = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
				expect(landed.searchParams.get('episode')).toBe('2');
				expect(landed.searchParams.get('covers')).toBeNull();
				// The saved point, not the zero the video read on its way there.
				expect(recoveryResume.consume(RIGHT, 2)).toBe(1500);
			});
		});
	}

	describe('before the settings arrive, the default Dub', () => {
		let answer: () => void;
		beforeEach(() => {
			const opened = new Promise<void>((resolve) => (answer = resolve));
			server.use(
				http.get(`${API_BASE}/api/settings`, async () => {
					await opened;
					return HttpResponse.json<Config>(appConfig('dub'));
				})
			);
		});

		async function switchNow() {
			await openPlayer();
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		}

		it("asks the step's preview in no audio before them, and in Dub once they are in", async () => {
			// The step names the episode "Switch to it now" picks the pick up
			// at, which the backend answers for the audio the pick plays in.
			const previews = () =>
				fetches.sent
					.filter((f) => f.path === '/api/history/switch-episode')
					.map((f) => String(f.body.mode));
			await openPlayer();
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			const row = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
					(b.textContent ?? '').includes(RIGHT_TITLE)
				);
			await until(() => row() !== undefined, 'the pick among the candidates');
			row()!.click();
			await fetches.settled('the step to settle', { except: (f) => f.path === '/api/settings' });
			expect(previews()).toEqual([]);
			answer();
			await until(() => previews().length > 0, "the step's preview");
			expect(previews()).toEqual(['dub']);
		});

		it('waits for them, claiming no audio for the pick, and switches in Dub', async () => {
			await switchNow();
			await until(() => target.ownerDocument.querySelector('.band') !== null, 'the band');
			await fetches.settled('the switch to settle', { except: (f) => f.path === '/api/settings' });
			expect(pickPlay()).toBeUndefined();
			expect(storedAudio(RIGHT)).toBeUndefined();
			answer();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
			expect(storedAudio(RIGHT)).toBeUndefined();
		});

		it('takes a read that failed for Sub this once: neither the pick nor its player keeps it', async () => {
			server.use(
				http.get(`${API_BASE}/api/settings`, () =>
					errorAnswer(500, { kind: 'io', key: 'error.io' })
				)
			);
			await switchNow();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('sub');
			expect(storedAudio(RIGHT)).toBeUndefined();
			// The pick's player reads the settings for itself, and they are
			// readable again: it goes by what they say.
			server.use(
				http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('dub')))
			);
			vi.mocked(goto).mockImplementationOnce(async (href) => {
				if (app) unmount(app);
				openPlayerAt(href);
				app = mount(PlayPage, { target });
			});
			const before = fetches.sent.length;
			pickPlay()!.dispatch(
				'done',
				JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
			);
			const asked = () =>
				fetches.sent
					.slice(before)
					.filter((f) => f.path === '/api/availability')
					.map((f) => f.body.mode);
			await until(() => asked().includes('dub'), 'the Dub listing of the pick');
			await pageSettled();
			expect(storedAudio(RIGHT)).toBeUndefined();
		});

		it('switches in the audio the session was started in when they cannot be read, and the pick keeps it for its session', async () => {
			server.use(
				http.get(`${API_BASE}/api/settings`, () =>
					errorAnswer(500, { kind: 'io', key: 'error.io' })
				)
			);
			await openPlayer({ guess: '1', row: CARD, show_audio: 'dub' });
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
			vi.mocked(goto).mockImplementationOnce(async () => {});
			pickPlay()!.dispatch(
				'done',
				JSON.stringify({ session_id: 'session-9', master_url: '/s/u/file.mp4', media_kind: 'mp4' })
			);
			await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to land');
			const href = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
			expect(href.searchParams.get('show_audio')).toBe('dub');
			// The pick, with no audio of its own, is given the one watched in.
			expect(storedAudio(RIGHT)).toBe('dub');
		});

		it('switches at once in the audio the show watched has of its own, which the pick takes', async () => {
			rememberAudio(GUESS, 'dub');
			await switchNow();
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
			expect(storedAudio(RIGHT)).toBe('dub');
			answer();
			await pageSettled();
		});
	});

	it('switches in the audio watched in when the choice cannot be kept, claiming none', async () => {
		rememberAudio(GUESS, 'dub');
		// The audio choices' storage refuses the write; the rest of the
		// app's storage is left as it is.
		const storage = window.localStorage;
		const write = storage.setItem.bind(storage);
		const setItem = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
			if (key === AUDIO_KEY) throw new Error('quota');
			write(key, value);
		});
		try {
			await openPlayer();
			await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
			videoAt(74);
			await openPicker();
			await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
			await until(() => pickPlay() !== undefined, 'the play of the pick');
			expect(new URL(pickPlay()!.url, 'http://x').searchParams.get('mode')).toBe('dub');
			expect(storedAudio(RIGHT)).toBeUndefined();
		} finally {
			setItem.mockRestore();
		}
	});

	it('never switches to an earlier pick when a later one cannot be saved', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE);
		await until(() => button(m.play_link_switch_now(), slip() ?? target) !== null, 'the note');
		server.use(
			http.post(`${API_BASE}/api/history/link`, () => new HttpResponse(null, { status: 500 }))
		);
		await moreMenu();
		button(m.play_link_menu_item())!.click();
		await until(() => dialog()?.open === true, 'the picker');
		const third = () =>
			Array.from(dialog()!.querySelectorAll<HTMLButtonElement>('li button')).find((b) =>
				(b.textContent ?? '').includes(THIRD_TITLE)
			);
		await until(() => third() !== undefined, 'the third show');
		third()!.click();
		await until(() => !button(m.play_link_switch_now(), dialog()!)?.disabled, 'Switch');
		button(m.play_link_switch_now(), dialog()!)!.click();
		await until(() => dialog()?.querySelector('[role="alert"]') !== null, 'the error');
		await settle();
		expect(pickPlay()).toBeUndefined();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('says a pick saved after the viewer left in a plain notice, with no Undo', async () => {
		let release: () => void = () => {};
		const saved = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			http.post(`${API_BASE}/api/history/link`, async () => {
				await saved;
			})
		);
		await openPlayer();
		await openPicker();
		await pickAndLinkHeld(RIGHT_TITLE);
		unmount(app!);
		app = null;
		release();
		await until(
			() => toastWith(m.detail_link_done_toast({ title: RIGHT_TITLE })) !== undefined,
			'the saved notice'
		);
		const done = toastWith(m.detail_link_done_toast({ title: RIGHT_TITLE }))!;
		expect(done.actionLabel).toBeNull();
		expect(done.onAction).toBeNull();
	});

	it('asks for no stream of the pick when the viewer left the player while it was being saved', async () => {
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
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the pick among the candidates');
		row()!.click();
		await until(() => !button(m.play_link_switch_now(), dialog()!)?.disabled, 'Switch');
		button(m.play_link_switch_now(), dialog()!)!.click();
		// The viewer leaves the player while the pick is being saved.
		unmount(app!);
		app = null;
		release();
		await until(() => backend.linkCalls.length === 1, 'the link');
		// The link's answer has reached the page, and what it set off has
		// run: a switch would have started there.
		await pageSettled();
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(RIGHT);
		expect(pickPlay()).toBeUndefined();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('switches to nothing when the pick is saved after the player moved to a session that keeps a pick of its own', async () => {
		// Another line the user named the pick for: its session keeps that
		// pick, with its own way to switch to it.
		const OTHER = 'listing:steel-ball-run-1';
		backend.rows = [
			...backend.rows,
			{ ep_no: '1', id: OTHER, title: TITLE, kitsu_id: RIGHT, named: true }
		];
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
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		const row = () =>
			Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('li button') ?? []).find((b) =>
				(b.textContent ?? '').includes(RIGHT_TITLE)
			);
		await until(() => row() !== undefined, 'the pick among the candidates');
		row()!.click();
		await until(() => !button(m.play_link_switch_now(), dialog()!)?.disabled, 'Switch');
		button(m.play_link_switch_now(), dialog()!)!.click();
		// The player moves to the other line's session while the pick is
		// being saved.
		setUrl(`/play/${GUESS}`, { session: 'session-2', kind: 'mp4', episode: '1', row: OTHER });
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			"the other session's kept pick"
		);
		release();
		await until(() => backend.linkCalls.length === 1, 'the link');
		await pageSettled();
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(RIGHT);
		expect(pickPlay()).toBeUndefined();
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('names no episode of a single-video work on the player, from its first line', async () => {
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
				HttpResponse.json<KitsuAnimeRef>(
					String(params.id) === GUESS
						? { ...show(GUESS), subtype: 'movie', episode_count: 1 }
						: show(String(params.id))
				)
			)
		);
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
		button(m.play_link_change_button(), slip()!)!.click();
		await until(() => dialog()?.open === true, 'the picker');
		// Before the candidates land, the line already knows the work.
		expect(dialog()!.textContent).toContain(m.play_link_dialog_body_single({ title: TITLE }));
	});

	it('says so and keeps the player as it was when the pick has no stream', async () => {
		await openPlayer();
		await until(() => target.querySelector('.player-video-slot video') !== null, 'the video');
		videoAt(74);
		await openPicker();
		await pickAndLink(RIGHT_TITLE, m.play_link_switch_now());
		await until(() => pickPlay() !== undefined, 'the play of the pick');
		pickPlay()!.dispatch('error', JSON.stringify({ kind: 'timeout' }));
		await until(
			() => toastWith(m.play_link_switch_failed({ title: RIGHT_TITLE })) !== undefined,
			'the failure'
		);
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
		expect(recoveryResume.consume(RIGHT, 2)).toBeNull();
		// Still kept watching here, with the way to switch.
		expect(slipText()).toContain(m.play_link_linked_note({ title: RIGHT_TITLE }));
		expect(button(m.play_link_switch_now(), slip()!)).not.toBeNull();
	});
});

describe('"Yes"', () => {
	it('records the guessed show on the line without a word, and the slip goes', async () => {
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
		button(m.play_link_guess_right(), slip()!)!.click();
		await until(() => backend.linkCalls.length === 1, 'the record');
		expect(backend.linkCalls[0]).toMatchObject({ card: CARD, kitsu_id: GUESS });
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(GUESS);
		await until(() => slip() === null, 'the slip to go');
		expect(toastStore.items).toEqual([]);
	});

	it('is believed where the play landed on another listing, and writes what a pick of the show writes', async () => {
		// The card's line is the 2000 OVA's listing; the play landed on
		// the 2012 listing. The user says the 2012 series is the show
		// meant: the 2000 line records it, and the 2012 listing's own
		// row, that series' history, is left as it was.
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
		button(m.play_link_guess_right(), slip()!)!.click();
		await until(() => backend.linkCalls.length === 1, 'the record');
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(GUESS);
		expect(backend.rows.find((r) => r.id === PLAYED)?.kitsu_id).toBeUndefined();
		const yes = backend.linkCalls[0];

		// The same session, the playing show picked in the picker instead.
		unmount(app!);
		app = null;
		backend.rows = backend.rows.map((r) => (r.id === CARD ? { ...r, kitsu_id: undefined } : r));
		backend.linkCalls.length = 0;
		await openPlayer();
		await openPicker();
		await pickAndLink(GUESS_TITLE, m.detail_link_confirm_button());
		expect(backend.linkCalls).toEqual([yes]);
		expect(backend.rows.find((r) => r.id === CARD)?.kitsu_id).toBe(GUESS);
	});
	it('logs a notice of a failed save that throws once, and the slip stays to ask again', async () => {
		// The player holds no promise of "Yes": before its guard, a notice
		// that threw rejected out of the click.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			server.use(
				http.post(`${API_BASE}/api/history/link`, () => new HttpResponse(null, { status: 500 }))
			);
			await openPlayer();
			await until(() => slipText().includes(guessNote()), 'the slip');
			const thrown = new Error('the notice threw');
			const push = vi.spyOn(toastStore, 'push').mockImplementationOnce(() => {
				throw thrown;
			});
			button(m.play_link_guess_right(), slip()!)!.click();
			await until(() => push.mock.calls.length === 1, 'the notice');
			await settle();
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(escaped).toEqual([]);
			expect(button(m.play_link_guess_right(), slip()!)).not.toBeNull();
		} finally {
			process.off('unhandledRejection', note);
			logged.mockRestore();
		}
	});
});

describe('Hide', () => {
	it('sets the slip aside for the card until the app restarts', async () => {
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip');
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_link_hide_aria()}"]`)!
			.click();
		await until(() => slip() === null, 'the slip to go');
		// The ⋯ entry still reaches the picker while the session is a guess.
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
		await until(() => button(m.play_link_menu_item()) !== null, 'the menu entry');

		// The card played again: still hidden.
		unmount(app!);
		app = null;
		await openPlayer();
		await pageSettled();
		expect(slip()).toBeNull();

		// A restart forgets it.
		unmount(app!);
		app = null;
		__resetHiddenRowsForTests();
		await openPlayer();
		await until(() => slipText().includes(guessNote()), 'the slip after a restart');
	});
});

// A handoff to an external player or Syncplay is a play of the session
// as much as the player's own: the backend notes, beside the row it
// writes on another listing, the card the play came from, so Home's card
// keeps standing for the line the user clicked and a correction from it
// reaches that line. So the handoff names what the session's own plays
// name: the card's row, and its guess — the pick, once one was made
// from the player.
describe('a handoff of a guessed session', () => {
	type Posted = Record<string, unknown>;
	let handed: { external: Posted[]; syncplay: Posted[] };
	beforeEach(() => {
		handed = { external: [], syncplay: [] };
		server.use(
			http.post(`${API_BASE}/api/play/external`, async ({ request }) => {
				handed.external.push((await request.json()) as Posted);
				return new HttpResponse(null, { status: 202 });
			}),
			http.post(`${API_BASE}/api/play/syncplay`, async ({ request }) => {
				handed.syncplay.push((await request.json()) as Posted);
				return new HttpResponse(null, { status: 202 });
			})
		);
	});

	async function handOff(label: string) {
		await moreMenu();
		const item = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
				(b.textContent ?? '').includes(label)
			);
		await until(() => item() !== undefined, `the "${label}" menu item`);
		item()!.click();
	}

	it("names the card's row and its guess to the external player, as the player's plays do", async () => {
		await openPlayer();
		await handOff(externalOpenLabel('mpv'));
		await until(() => handed.external.length === 1, 'the external-player request');
		expect(handed.external[0]).toMatchObject({ guess_row: CARD, guess_id: GUESS });
		expect(handed.external[0].kitsu_id).toBeUndefined();
	});

	it("names the card's row and its guess to Syncplay", async () => {
		await openPlayer();
		await handOff(m.play_hamburger_syncplay_label());
		await until(() => handed.syncplay.length === 1, 'the Syncplay request');
		expect(handed.syncplay[0]).toMatchObject({ guess_row: CARD, guess_id: GUESS });
		expect(handed.syncplay[0].kitsu_id).toBeUndefined();
	});

	it("names the pick on the line's row, not the page's id, for a session no guess opened", async () => {
		// The line records a show the user named; picked again here, the
		// stream on screen is still the page's show, so a handoff of it
		// names the pick apart, as the session's own plays do.
		backend.rows = backend.rows.map((r) =>
			r.id === CARD ? { ...r, kitsu_id: GUESS, named: true } : r
		);
		await openPlayer({ row: CARD });
		await moreMenu();
		await until(() => button(m.play_link_menu_item()) !== null, 'the menu entry');
		button(m.play_link_menu_item())!.click();
		await until(() => dialog()?.open === true, 'the picker');
		await pickAndLink(RIGHT_TITLE);
		// The pick's link has answered: the handoff names it.
		await pageSettled();
		await handOff(externalOpenLabel('mpv'));
		await until(() => handed.external.length === 1, 'the external-player request');
		expect(handed.external[0]).toMatchObject({ guess_row: CARD, guess_id: RIGHT });
		expect(handed.external[0].kitsu_id).toBeUndefined();
	});

	it('names the pick, never the old guess, once one was made from the player', async () => {
		await openPlayer();
		await openPicker();
		await pickAndLink(RIGHT_TITLE);
		await until(
			() => slipText().includes(m.play_link_linked_note({ title: RIGHT_TITLE })),
			'the note'
		);
		await handOff(externalOpenLabel('mpv'));
		await until(() => handed.external.length === 1, 'the external-player request');
		expect(handed.external[0]).toMatchObject({ guess_row: CARD, guess_id: RIGHT });
		expect(handed.external[0].kitsu_id).toBeUndefined();
	});
});
