// Acceptance: Sub or Dub is remembered per show.
//
// Picking the audio on a show's page remembers it for that show, in
// local storage like the subtitle language, and writes nothing to the
// settings: the Settings value is only the default for shows never
// chosen on. Every request the show's pages make — availability, plays
// and warms, downloads, the hand-offs — asks for the show's audio, and
// the label says when the show has a choice of its own.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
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
vi.mock('$lib/account/push-watched', () => ({
	syncWatchedToTrackers: vi.fn(async () => {})
}));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { rememberCaption } from '../../src/lib/play/caption-choice';
import { downloadStore } from '../../src/lib/download/store.svelte';

import type {
	AiringStatus,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
const KITSU_ID = '7154';
const TITLE = "JoJo's Bizarre Adventure";
const EPISODES = 26;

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
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
/** The audio each availability question asked about, in order. */
const probedModes: string[] = [];
/** How many times the page wrote the settings. */
let settingsWrites = 0;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	// Each case's download stays open — nothing ends its stream — and
	// holds a slot in the download queue, which outlives the case. Left
	// running, a later case's download would wait as queued behind the
	// earlier cases' instead of opening its stream.
	for (const item of [...downloadStore.items]) downloadStore.cancel(item.id);
	await new Promise((r) => setTimeout(r, 0));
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
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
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

/** Every request either page makes for the show, with `settings` over
 *  the defaults. */
function useShowHandlers(settings: Record<string, unknown> = {}) {
	let probes = 0;
	probedModes.length = 0;
	settingsWrites = 0;
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), ...settings })
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, EPISODES),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: EPISODES,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(EPISODES))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			probes += 1;
			probedModes.push(((await request.json()) as { mode: string }).mode);
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: EPISODES,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.put(`${API_BASE}/api/settings`, () => {
			settingsWrites += 1;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { probes: () => probes };
}

/** The download streams confirming opened — not the page's resolves. */
const downloads = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url))
		.filter((u) => u.pathname === '/api/download/stream');

const dialog = () =>
	document.querySelector(
		'[role="dialog"][aria-labelledby="dl-confirm-title"]'
	) as HTMLElement | null;

/** A button in the confirm dialog, found by what it says. */
const dialogButton = (label: string) =>
	(Array.from(dialog()?.querySelectorAll('button') ?? []).find((b) =>
		(b.textContent ?? '').includes(label)
	) as HTMLButtonElement | undefined) ?? null;

/** Confirm the open dialog and return the download it opened. */
async function confirmDownload() {
	const before = downloads().length;
	await until(() => {
		const confirm = dialogButton(m.download_button_confirm());
		return confirm !== null && !confirm.disabled;
	}, 'the confirm button to enable');
	dialogButton(m.download_button_confirm())!.click();
	await until(() => downloads().length > before, 'the download stream');
	return downloads()[downloads().length - 1];
}

// ---------------------------------------------------------------- detail

const detailDownloadButton = () =>
	(Array.from(target.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').includes(m.detail_download_button())
	) as HTMLButtonElement | undefined) ?? null;

const audioButton = (label: 'SUB' | 'DUB') =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn')).find(
		(b) => b.textContent?.trim() === label
	) ?? null;

const audioLabel = () =>
	target.querySelector(`[aria-label="${m.detail_audio_group_aria_label()}"] .seg-label`)
		?.textContent ?? '';

/** The streams the page's plays opened. */
const plays = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url))
		.filter((u) => u.pathname === '/api/play/stream');

async function mountDetail(settings: Record<string, unknown> = {}, id = KITSU_ID) {
	setParams({ id });
	const h = useShowHandlers(settings);
	app = mount(DetailPage, { target });
	await until(() => h.probes() > 0, 'the page-load availability lookup');
	await until(
		() => audioButton('DUB') !== null && !audioButton('DUB')!.disabled,
		'the audio control'
	);
	return h;
}

describe('detail route — Sub or Dub per show', () => {
	it('a show never chosen on follows the Settings default, and says nothing of its own', async () => {
		await mountDetail({ mode: 'dub' });
		expect(audioButton('DUB')?.getAttribute('aria-pressed')).toBe('true');
		expect(audioLabel()).not.toContain(m.detail_audio_note_show());
		expect(probedModes.every((mode) => mode === 'dub')).toBe(true);
	});

	it('picking Dub remembers it for the show, writes no setting, and marks the label', async () => {
		await mountDetail({ mode: 'sub' });
		audioButton('DUB')!.click();
		flushSync();
		await until(() => probedModes.includes('dub'), 'the dub question');
		expect(audioButton('DUB')?.getAttribute('aria-pressed')).toBe('true');
		expect(audioLabel()).toContain(m.detail_audio_note_show());
		expect(settingsWrites).toBe(0);

		// The show keeps it on the next visit.
		unmount(app!);
		app = null;
		await mountDetail({ mode: 'sub' });
		expect(audioButton('DUB')?.getAttribute('aria-pressed')).toBe('true');
		expect(audioLabel()).toContain(m.detail_audio_note_show());
	});

	it('another show is not touched by the choice', async () => {
		rememberAudio(KITSU_ID, 'dub');
		const OTHER = '9999';
		setParams({ id: OTHER });
		const h = useShowHandlers({ mode: 'sub' });
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER, 'Other Show', EPISODES),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: EPISODES,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${OTHER}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>(null)
			)
		);
		app = mount(DetailPage, { target });
		await until(() => h.probes() > 0, 'the page-load availability lookup');
		await until(() => audioButton('SUB') !== null, 'the audio control');
		expect(audioButton('SUB')?.getAttribute('aria-pressed')).toBe('true');
		expect(audioLabel()).not.toContain(m.detail_audio_note_show());
		expect(probedModes.every((mode) => mode === 'sub')).toBe(true);
	});

	it("the show's audio reaches its warms and its downloads", async () => {
		rememberAudio(KITSU_ID, 'dub');
		await mountDetail({ mode: 'sub' });
		await until(() => plays().length > 0, "the page's warm");
		for (const play of plays()) expect(play.searchParams.get('mode')).toBe('dub');
		await until(() => {
			const b = detailDownloadButton();
			return b !== null && !b.disabled;
		}, 'the Download action to enable');
		detailDownloadButton()!.click();
		await until(() => dialog() !== null, 'the download dialog');
		dialogButton(m.download_mode_all())!.click();
		flushSync();
		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('dub');
	});
});

// A dub play starts with captions off unless the viewer turned them on
// in a dub play of the show: the show page's warms of a dub show name
// that choice, as its plays do.
describe('detail route — the captions of a dub show', () => {
	it('its warms name Off when nothing was picked in a dub play', async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'sub', 'es-419');
		await mountDetail({ mode: 'sub' });
		await until(() => plays().length > 0, "the page's warm");
		for (const play of plays()) expect(play.searchParams.get('caption')).toBe('off');
	});

	it('a sub show keeps the choice its own plays picked', async () => {
		rememberAudio(KITSU_ID, 'sub');
		rememberCaption(KITSU_ID, 'sub', 'es-419');
		rememberCaption(KITSU_ID, 'dub', 'fr');
		await mountDetail({ mode: 'dub' });
		await until(() => plays().length > 0, "the page's warm");
		for (const play of plays()) expect(play.searchParams.get('caption')).toBe('es-419');
	});
});

describe('detail route — lists of other shows keep a show any audio has', () => {
	it("the similar titles are filtered by neither the Settings default nor this show's audio", async () => {
		// Default dub, the show sub: the similar titles read the
		// subtitles first, then the dub of a show they do not show.
		rememberAudio(KITSU_ID, 'sub');
		const batchModes: string[] = [];
		setParams({ id: KITSU_ID });
		const h = useShowHandlers({ mode: 'dub' });
		server.use(
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('777', 'Similar Show', 12)])
			),
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				batchModes.push(((await request.json()) as { mode: string }).mode);
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: {},
					playable_episode_counts: {}
				});
			}),
			http.post(`${API_BASE}/api/availability/warm`, () => new HttpResponse(null, { status: 202 }))
		);
		app = mount(DetailPage, { target });
		await until(() => h.probes() > 0, 'the page-load availability lookup');
		await until(() => batchModes.length > 0, 'the similar titles filter');
		await until(() => batchModes.length > 1, 'the dub read of a show the subtitles do not show');
		expect(batchModes).toEqual(['sub', 'dub']);
	});
});

describe('detail route — the audio control without the settings', () => {
	it('picks and remembers the audio even when the settings cannot be read', async () => {
		setParams({ id: KITSU_ID });
		const h = useShowHandlers({ mode: 'sub' });
		server.use(http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 })));
		app = mount(DetailPage, { target });
		await until(() => h.probes() > 0, 'the page-load availability lookup');
		await until(() => audioButton('DUB') !== null, 'the audio control');
		// With neither a default nor a choice, neither audio reads as picked.
		expect(audioButton('SUB')?.getAttribute('aria-pressed')).toBe('false');
		expect(audioButton('DUB')?.disabled).toBe(false);
		audioButton('DUB')!.click();
		flushSync();
		expect(audioButton('DUB')?.getAttribute('aria-pressed')).toBe('true');
		expect(audioLabel()).toContain(m.detail_audio_note_show());
	});
});

// ------------------------------------------------------------------ play

const moreButton = () =>
	target.querySelector(
		`button[aria-label="${m.play_more_aria_label()}"]`
	) as HTMLButtonElement | null;

const menuItem = (label: string) =>
	Array.from(target.querySelectorAll('button[role="menuitem"]')).find((b) =>
		(b.textContent ?? '').includes(label)
	) as HTMLButtonElement | undefined;

describe("play route — the show's own audio", () => {
	it('its warms, its availability and its downloads ask for it', async () => {
		rememberAudio(KITSU_ID, 'dub');
		setParams({ id: KITSU_ID });
		useShowHandlers({ mode: 'sub' });
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(() => probedModes.length > 0, 'the availability question');
		expect(probedModes.every((mode) => mode === 'dub')).toBe(true);
		await until(() => plays().length > 0, 'the next episode warm');
		for (const play of plays()) expect(play.searchParams.get('mode')).toBe('dub');
		await until(() => moreButton() !== null, 'the More actions button under the player');
		await until(() => {
			if (dialog() !== null) return true;
			moreButton()!.click();
			flushSync();
			const item = menuItem(m.play_controls_menu_download());
			if (item && !item.disabled) {
				item.click();
				flushSync();
			}
			return dialog() !== null;
		}, 'the download dialog');
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();
		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('dub');
	});
});

// What started the session knew the show's audio and played in it
// (`show_audio=` in the player's address). The player keeps it for the
// session when its own read of the Settings fails, rather than fall
// back to Sub under a dub on screen.
describe('play route — the audio the session was started in, when the settings cannot be read', () => {
	it("its availability and its download ask for it, the download naming the dub plays' captions", async () => {
		setParams({ id: KITSU_ID });
		useShowHandlers({ mode: 'dub' });
		server.use(http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 })));
		setUrl(`/play/${KITSU_ID}`, {
			session: 'session-1',
			episode: '3',
			kind: 'mp4',
			show_audio: 'dub'
		});
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(() => probedModes.length > 0, 'the availability question');
		expect(probedModes.every((mode) => mode === 'dub')).toBe(true);
		// The page warms no episode without its Settings, which say how far
		// it may: its download asks instead.
		await until(() => moreButton() !== null, 'the More actions button under the player');
		await until(() => {
			if (dialog() !== null) return true;
			moreButton()!.click();
			flushSync();
			const item = menuItem(m.play_controls_menu_download());
			if (item && !item.disabled) {
				item.click();
				flushSync();
			}
			return dialog() !== null;
		}, 'the download dialog');
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();
		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('dub');
		expect(dl.searchParams.get('caption')).toBe('off');
	});
});
