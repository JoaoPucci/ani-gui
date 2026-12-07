// Acceptance: the player starts a master on Auto at its highest level,
// and its menu lets the viewer choose another for the player session.
//
// The policy has its own specs; this drives the page wiring. The
// mocked engine announces a master of three levels the way hls.js
// does once it has parsed one, and the assertions are what the
// viewer gets: the engine set to the highest level before it loads a
// segment, a Quality row in the player's menu naming what plays, the
// levels by height under it, and a choice that reaches the engine at
// once and is what the row names afterwards. A stream of one level
// shows its row too, naming that level, with the level as its one
// entry and no Auto.
//
// With the app's custom controls off, Chromium's native controls have
// no quality menu and the in-player one is gone, so the page's ⋯ menu
// carries the same picker: a Quality row naming what plays, opening
// the same levels, a pick reaching the engine the same way. A stream
// of one level names its level there with nothing to open. With the
// custom controls on, the in-player menu is the one picker and the ⋯
// menu offers none.
//
// The same menu's Speed list names its rates the way the reader's
// language writes a decimal: `0.75×` in English and Latin American
// Spanish, `0,75×` in Portuguese and Russian.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { qualityPin } from '../../src/lib/play/arm-quality';
import { setLocale } from '../../src/lib/paraglide/runtime';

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

// The engine double: the page's hls.js surface, with the level
// setters recorded and an event registry the test emits through. The
// event names are hls.js's own.
vi.mock('hls.js', () => {
	type Handler = (event: string, data: unknown) => void;
	class FakeHls {
		static instances: FakeHls[] = [];
		static Events = {
			ERROR: 'hlsError',
			FRAG_LOADED: 'hlsFragLoaded',
			MANIFEST_PARSED: 'hlsManifestParsed',
			FRAG_BUFFERED: 'hlsFragBuffered',
			FRAG_CHANGED: 'hlsFragChanged',
			FRAG_PARSING_INIT_SEGMENT: 'hlsFragParsingInitSegment'
		};
		static isSupported() {
			return true;
		}
		handlers: Record<string, Handler[]> = {};
		levels: unknown[] = [];
		startLevel = -1;
		manual = -1;
		loads: number[] = [];
		nexts: number[] = [];
		starts = 0;
		constructor(readonly config: Record<string, unknown> = {}) {
			FakeHls.instances.push(this);
		}
		get loadLevel() {
			return this.manual;
		}
		set loadLevel(level: number) {
			this.manual = level;
			this.loads.push(level);
		}
		get nextLevel() {
			return this.manual;
		}
		set nextLevel(level: number) {
			this.manual = level;
			this.nexts.push(level);
		}
		get autoLevelEnabled() {
			return this.manual === -1;
		}
		loadSource() {}
		attachMedia() {}
		on(event: string, handler: Handler) {
			(this.handlers[event] ??= []).push(handler);
		}
		startLoad() {
			this.starts += 1;
		}
		stopLoad() {}
		destroy() {}
		emit(event: string, data: unknown) {
			for (const h of this.handlers[event] ?? []) h(event, data);
		}
	}
	return { default: FakeHls };
});

import Hls from 'hls.js';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { playerVideo, playerVideoInSlot } from './player-video';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
type FakeHlsT = InstanceType<typeof Hls> & {
	config: Record<string, unknown>;
	starts: number;
	loads: number[];
	nexts: number[];
	startLevel: number;
	emit: (event: string, data: unknown) => void;
};
const hlsInstances = () => (Hls as unknown as { instances: FakeHlsT[] }).instances;
const EVENTS = (Hls as unknown as { Events: Record<string, string> }).Events;

const KITSU_ID = '42';
const TITLE = 'Ongoing Show';
const MASTER = [
	{ height: 360, width: 640, bitrate: 800_000 },
	{ height: 720, width: 1280, bitrate: 2_500_000 },
	{ height: 1080, width: 1920, bitrate: 5_000_000 }
];

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	hlsInstances().length = 0;
	qualityPin.clear();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	qualityPin.clear();
	setLocale('en', { reload: false });
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

function useShowHandlers(customControls = true) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), use_custom_player_controls: customControls })
		),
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
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		// The backend answers with a list, empty when aniskip has none.
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
}

async function mountHls(customControls = true): Promise<FakeHlsT> {
	useShowHandlers(customControls);
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'hls' });
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	await until(() => hlsInstances().length > 0, 'the hls engine to attach');
	// The stream's first frame plays: the player's controls wait for it.
	playerVideo().dispatchEvent(new Event('playing'));
	return hlsInstances()[hlsInstances().length - 1];
}

const label = (height: number) => m.play_quality_height({ height: String(height) });

const tick = () => new Promise((r) => setTimeout(r, 0));

// A key press starts at the element with focus and bubbles from there.
const press = (key: string) =>
	(document.activeElement ?? document.body).dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true })
	);

/** Presses `key` with modifiers where focus is; true when something
 *  took it (prevented its default). */
const pressWith = (key: string, mods: KeyboardEventInit) =>
	!(document.activeElement ?? document.body).dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
	);

/** Gives the video a duration, at 100 s, and proves the player's seek
 *  key moves it here: the page seeks only once it knows the duration,
 *  so without this a press that reached the player could not show. */
async function seekable(video: HTMLVideoElement) {
	Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
	video.dispatchEvent(new Event('durationchange'));
	await tick();
	video.currentTime = 100;
	document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	await until(() => video.currentTime !== 100, 'the seek key to move the video');
	video.currentTime = 100;
}

const menuButtonShown = () =>
	target.querySelector(`button[aria-label="${m.play_controls_menu_aria_label()}"]`) !== null;

function menuButton(): HTMLButtonElement {
	const button = target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_controls_menu_aria_label()}"]`
	);
	if (!button) throw new Error('no player menu button');
	return button;
}

function menuItems(): HTMLElement[] {
	return [...target.querySelectorAll<HTMLElement>('#pc-overflow-menu [role^="menuitem"]')];
}

function qualityRow(): HTMLElement | undefined {
	return menuItems().find((el) => el.textContent?.includes(m.play_controls_menu_quality_label()));
}

/** Pick `height` from the player's Quality menu. */
async function pick(height: number) {
	menuButton().click();
	await until(() => qualityRow() !== undefined, 'the quality row');
	qualityRow()?.click();
	await until(
		() => menuItems().some((el) => el.textContent?.includes(label(height))),
		'the levels'
	);
	menuItems()
		.find(
			(el) => el.getAttribute('role') === 'menuitemradio' && el.textContent?.includes(label(height))
		)
		?.click();
	await until(() => target.querySelector('#pc-overflow-menu') === null, 'the menu to close');
}

describe('play route — the player starts on Auto, and its menu picks a level for the session', () => {
	it('starts a master at its highest level and lets the viewer pin another', async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		// The start level is chosen once the settings have answered.
		await until(() => hls.starts === 1, 'the engine to start');
		expect(hls.startLevel).toBe(2);
		expect(hls.loads).toEqual([2]);
		hls.emit(EVENTS.FRAG_CHANGED, { frag: { type: 'main', level: 2 } });
		await tick();

		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		expect(qualityRow()?.textContent).toContain(
			m.play_quality_auto_playing({ quality: label(1080) })
		);

		qualityRow()?.click();
		await until(() => menuItems().some((el) => el.textContent?.includes(label(720))), 'the levels');
		const radios = menuItems().filter((el) => el.getAttribute('role') === 'menuitemradio');
		// Names only: the checked row's mark is decoration, and which row
		// is checked is asserted through aria-checked below.
		expect(radios.map((el) => el.textContent?.replace('✓', '').trim())).toEqual([
			m.play_quality_auto(),
			label(1080),
			label(720),
			label(360)
		]);
		expect(radios.map((el) => el.getAttribute('aria-checked'))).toEqual([
			'true',
			'false',
			'false',
			'false'
		]);

		radios[2].click();
		expect(hls.nexts).toEqual([1]);
		await until(() => target.querySelector('#pc-overflow-menu') === null, 'the menu to close');

		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row again');
		expect(qualityRow()?.textContent).toContain(label(720));
		expect(qualityRow()?.textContent).not.toContain(m.play_quality_auto());
	});

	it("moves through the player's menu with the arrow keys, which leave the player alone", async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		const video = playerVideo();
		video.volume = 0.5;
		await seekable(video);
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		// Focus goes into the menu as it opens.
		await until(() => document.activeElement === menuItems()[0], 'focus on the first item');
		press('ArrowDown');
		expect(document.activeElement).toBe(menuItems()[1]);
		press('ArrowUp');
		expect(document.activeElement).toBe(menuItems()[0]);
		press('End');
		expect(document.activeElement).toBe(menuItems()[menuItems().length - 1]);
		// Each checked on its own: a Left and a Right that both seek
		// would cancel out.
		press('ArrowLeft');
		expect(video.currentTime).toBe(100);
		press('ArrowRight');
		expect(video.currentTime).toBe(100);

		// Right on a row that opens a list opens it, onto its back row;
		// Left goes back onto the row. Quality, then Speed.
		for (const name of [m.play_controls_menu_quality_label(), m.play_controls_menu_speed_label()]) {
			const opener = () =>
				menuItems().find(
					(el) => el.getAttribute('aria-haspopup') === 'menu' && el.textContent?.includes(name)
				);
			opener()?.focus();
			press('ArrowRight');
			await until(
				() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
				`the ${name} list`
			);
			await until(() => document.activeElement === menuItems()[0], `focus on the ${name} back row`);
			press('ArrowRight');
			expect(document.activeElement).toBe(menuItems()[0]);
			expect(video.currentTime).toBe(100);
			press('ArrowLeft');
			await until(() => document.activeElement === opener(), `focus back on the ${name} row`);
		}

		// By the pointer as well: the row opens onto the back row, and the
		// back row returns to the row.
		qualityRow()?.click();
		await until(
			() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the levels'
		);
		await until(() => document.activeElement === menuItems()[0], 'focus on the back row');
		menuItems()[0].click();
		await until(
			() => document.activeElement?.getAttribute('aria-haspopup') === 'menu',
			'focus back on the quality row'
		);
		expect(document.activeElement?.textContent).toContain(m.play_controls_menu_quality_label());

		expect(video.volume).toBe(0.5);
		expect(video.currentTime).toBe(100);
	});

	it("keeps focus in the player's menu when the stream retires under its levels", async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		qualityRow()?.click();
		await until(
			() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the levels'
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '1', kind: 'hls' });
		await until(() => hlsInstances().length > 1, 'the next engine');
		await until(
			() => !menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the main list'
		);
		await until(() => {
			const el = document.activeElement;
			return el instanceof HTMLButtonElement && menuItems().includes(el) && !el.disabled;
		}, 'focus on an enabled item of the menu');
	});

	it("leaves the player's Quality list when its menu has nothing left to show, the stream still attached", async () => {
		// A lone level nothing names has no menu (`qualityMenu` is null)
		// while the stream's view is still there: the list closes, and
		// the menu is as if it had never been opened — focus in it, and
		// Right on Speed opens Speed.
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		qualityRow()?.click();
		await until(
			() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the levels'
		);
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: [{ height: 0, width: 0, bitrate: 0 }] });
		await until(
			() => !menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the main list'
		);
		await until(() => {
			const el = document.activeElement;
			return el instanceof HTMLButtonElement && menuItems().includes(el) && !el.disabled;
		}, 'focus on an enabled item of the menu');
		const speed = () =>
			menuItems().find(
				(el) =>
					el.getAttribute('aria-haspopup') === 'menu' &&
					el.textContent?.includes(m.play_controls_menu_speed_label())
			);
		speed()?.focus();
		press('ArrowRight');
		await until(
			() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the speeds'
		);
	});

	it("leaves modified arrows to the browser in the player's menu", async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		menuButton().click();
		await until(() => document.activeElement === menuItems()[0], 'focus on the first item');
		const first = document.activeElement;
		expect(pressWith('ArrowDown', { altKey: true })).toBe(false);
		expect(document.activeElement).toBe(first);
		const opener = menuItems().find(
			(el) =>
				el.getAttribute('aria-haspopup') === 'menu' &&
				el.textContent?.includes(m.play_controls_menu_quality_label())
		);
		opener?.focus();
		for (const mod of ['altKey', 'ctrlKey', 'metaKey'] as const) {
			expect(pressWith('ArrowRight', { [mod]: true })).toBe(false);
		}
		await tick();
		expect(menuItems().some((el) => el.getAttribute('role') === 'menuitemradio')).toBe(false);
		expect(document.activeElement).toBe(opener);
	});

	it('starts on Auto at the highest level as the levels arrive, whatever the settings hold, before they answer', async () => {
		// The player always starts on Auto with the whole master. Nothing
		// in the settings caps it — not the download quality — and the
		// engine does not wait for them. (The quality an older version
		// wrote never reaches the renderer: the backend does not read it.)
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => (release = r));
		let answered = false;
		useShowHandlers();
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await gate;
				answered = true;
				return HttpResponse.json<Config>({
					...appConfig(),
					download_quality: '480'
				});
			})
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'hls' });
		app = mount(PlayPage, { target });
		await until(() => hlsInstances().length > 0, 'the hls engine to attach');
		const hls = hlsInstances()[hlsInstances().length - 1];
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start without the settings', 1000);
		expect(hls.loads).toEqual([2]);
		expect(menuButtonShown()).toBe(false);
		release();
		await until(() => answered, 'the held settings to be answered');
		// The settings have reached the page: the player's own controls,
		// which they turn on, are up.
		await until(() => menuButtonShown(), 'the settings applied');
		expect(hls.loads).toEqual([2]);
	});

	it('a level picked in the player carries to the next episode', async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		await pick(720);
		expect(hls.nexts).toEqual([1]);

		const engines = hlsInstances().length;
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '2', kind: 'hls' });
		await until(() => hlsInstances().length > engines, "the next episode's engine");
		const next = hlsInstances()[hlsInstances().length - 1];
		next.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => next.starts === 1, "the next episode's engine to start");
		expect(next.startLevel).toBe(1);
	});

	it('leaving the player lets a picked level go: the next visit starts on Auto', async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		await pick(720);
		if (app) unmount(app);
		app = null;

		const again = await mountHls();
		again.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => again.starts === 1, 'the engine to start again');
		expect(again.startLevel).toBe(2);
		expect(again.loads).toEqual([2]);
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		qualityRow()?.click();
		await until(
			() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the levels'
		);
		const auto = menuItems().find((el) => el.textContent?.includes(m.play_quality_auto()));
		expect(auto?.getAttribute('aria-checked')).toBe('true');
	});

	it('another show in the player starts on Auto, whatever was picked on the last', async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		await pick(720);

		const OTHER = '43';
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${OTHER}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(OTHER, 'Other Show', 12),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/airing/${OTHER}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: 12,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			)
		);
		const engines = hlsInstances().length;
		setParams({ id: OTHER });
		setUrl(`/play/${OTHER}`, { session: 'session-3', episode: '1', kind: 'hls' });
		await until(() => hlsInstances().length > engines, "the other show's engine");
		const other = hlsInstances()[hlsInstances().length - 1];
		other.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => other.starts === 1, "the other show's engine to start");
		expect(other.startLevel).toBe(2);
	});

	it('shows the one level of a single-level stream, checked, with no Auto', async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: [MASTER[2]] });
		await until(() => hls.starts === 1, 'the engine to start');
		// One level: the engine is left alone.
		expect(hls.loads).toEqual([]);
		await tick();

		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		expect(qualityRow()?.textContent).toContain(label(1080));
		expect(qualityRow()?.textContent).not.toContain(m.play_quality_auto());

		qualityRow()?.click();
		await until(
			() => menuItems().some((el) => el.getAttribute('role') === 'menuitemradio'),
			'the one level'
		);
		const radios = menuItems().filter((el) => el.getAttribute('role') === 'menuitemradio');
		expect(radios.map((el) => el.textContent?.replace('✓', '').trim())).toEqual([label(1080)]);
		expect(radios.map((el) => el.getAttribute('aria-checked'))).toEqual(['true']);

		radios[0].click();
		await until(() => target.querySelector('#pc-overflow-menu') === null, 'the menu to close');
		expect(hls.nexts).toEqual([]);
		expect(hls.loads).toEqual([]);
	});

	it('names a lone level its playlist lists no height for once a segment of it is parsed', async () => {
		// A height setting is served as one media playlist, which names
		// neither a height nor a bandwidth: the row waits for the height
		// the first parsed segment is encoded at.
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: [{ height: 0, width: 0, bitrate: 0 }] });
		await until(() => hls.starts === 1, 'the engine to start');
		await tick();
		menuButton().click();
		await until(() => menuItems().length > 0, 'the menu');
		expect(qualityRow()).toBeUndefined();
		menuButton().click();

		hls.emit(EVENTS.FRAG_PARSING_INIT_SEGMENT, {
			frag: { type: 'main', level: 0 },
			tracks: { video: { metadata: { width: 1920, height: 1080 } } }
		});
		await tick();
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		expect(qualityRow()?.textContent).toContain(label(1080));
	});

	it("names a lone fMP4 level from the picture's height, which its segments do not carry", async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: [{ height: 0, width: 0, bitrate: 0 }] });
		await until(() => hls.starts === 1, 'the engine to start');
		// hls.js reports an fMP4 init segment with no picture size.
		hls.emit(EVENTS.FRAG_PARSING_INIT_SEGMENT, {
			frag: { type: 'main', level: 0 },
			tracks: { video: { container: 'video/mp4' } }
		});
		const video = playerVideo();
		Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
		video.dispatchEvent(new Event('loadedmetadata'));
		await tick();
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the quality row');
		expect(qualityRow()?.textContent).toContain(label(1080));
	});

	it("closes the player's menu on Tab and Shift+Tab, and keeps typed keys from the player", async () => {
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		const video = playerVideo();
		video.muted = false;
		menuButton().click();
		await until(() => document.activeElement === menuItems()[0], 'focus on the first item');
		// m is the player's mute key.
		expect(pressWith('m', {})).toBe(true);
		expect(video.muted).toBe(false);
		expect(document.activeElement).toBe(menuItems()[0]);
		// The menu is named as its button is.
		expect(target.querySelector('#pc-overflow-menu')?.getAttribute('aria-label')).toBe(
			m.play_controls_menu_aria_label()
		);

		// Shift+Tab heads back to the button, and the menu closes.
		expect(pressWith('Tab', { shiftKey: true })).toBe(true);
		await until(() => menuItems().length === 0, 'the menu to close');
		expect(document.activeElement).toBe(menuButton());

		// Tab closes it too, and is left to the browser to move on from
		// the button.
		menuButton().click();
		await until(() => document.activeElement === menuItems()[0], 'focus on the first item');
		expect(pressWith('Tab', {})).toBe(false);
		await until(() => menuItems().length === 0, 'the menu to close');
		expect(document.activeElement).toBe(menuButton());
	});
});

function moreButton(): HTMLButtonElement {
	const button = target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_more_aria_label()}"]`
	);
	if (!button) throw new Error('no more button');
	return button;
}

function moreItems(): HTMLElement[] {
	return [...target.querySelectorAll<HTMLElement>('#np-more-menu [role^="menuitem"]')];
}

function moreQualityRow(): HTMLElement | undefined {
	return moreItems().find(
		(el) =>
			el.getAttribute('role') === 'menuitem' &&
			el.textContent?.includes(m.play_controls_menu_quality_label())
	);
}

function moreRadios(): HTMLElement[] {
	return moreItems().filter((el) => el.getAttribute('role') === 'menuitemradio');
}

const names = (els: HTMLElement[]) => els.map((el) => el.textContent?.replace('✓', '').trim());

// A key press starts at the element with focus and bubbles from there.
const escape = () =>
	(document.activeElement ?? document.body).dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
	);

/** Native controls, a master of three levels playing its highest. */
async function nativeMaster(): Promise<FakeHlsT> {
	const hls = await mountHls(false);
	hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
	await until(() => hls.starts === 1, 'the engine to start');
	hls.emit(EVENTS.FRAG_CHANGED, { frag: { type: 'main', level: 2 } });
	await tick();
	return hls;
}

describe("play route — the ⋯ menu's quality picker, with the custom controls off", () => {
	it('lists the levels, applies a pick, and names it afterwards', async () => {
		const hls = await nativeMaster();
		// The in-player menu goes with the custom controls.
		expect(target.querySelector(`button[aria-label="${m.play_controls_menu_aria_label()}"]`)).toBe(
			null
		);

		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		const row = moreQualityRow();
		expect(row?.textContent).toContain(m.play_quality_auto_playing({ quality: label(1080) }));
		expect(row?.getAttribute('aria-haspopup')).toBe('menu');

		row?.click();
		await until(() => moreRadios().length > 0, 'the levels');
		expect(names(moreRadios())).toEqual([
			m.play_quality_auto(),
			label(1080),
			label(720),
			label(360)
		]);
		expect(moreRadios().map((el) => el.getAttribute('aria-checked'))).toEqual([
			'true',
			'false',
			'false',
			'false'
		]);
		// The list's actions are gone, and focus is on the list's first
		// row, which names it, rather than lost with the row clicked.
		expect(
			moreItems().some((el) => el.textContent?.includes(m.play_controls_menu_download()))
		).toBe(false);
		await until(
			() => moreItems()[0] !== undefined && document.activeElement === moreItems()[0],
			'focus on the list'
		);
		expect(moreItems()[0].textContent).toContain(m.play_controls_menu_quality_label());

		moreRadios()[2].click();
		expect(hls.nexts).toEqual([1]);
		await until(() => target.querySelector('#np-more-menu') === null, 'the menu to close');
		expect(document.activeElement).toBe(moreButton());

		// It reopens on its main list, the row naming the pin.
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row again');
		expect(moreRadios()).toEqual([]);
		expect(moreQualityRow()?.textContent).toContain(label(720));
		expect(moreQualityRow()?.textContent).not.toContain(m.play_quality_auto());
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels again');
		expect(moreRadios().map((el) => el.getAttribute('aria-checked'))).toEqual([
			'false',
			'false',
			'true',
			'false'
		]);
	});

	it('goes back to the main list from the levels, by the back row and by Escape', async () => {
		await nativeMaster();
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels');

		// The back row: the main list, focus on the row that opened it.
		moreItems()[0].click();
		await until(() => moreRadios().length === 0, 'the main list');
		await until(() => document.activeElement === moreQualityRow(), 'focus on the quality row');

		// Escape in the levels goes back one step; on the main list it
		// closes the menu and hands focus to its button.
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels again');
		escape();
		await until(() => moreRadios().length === 0, 'the main list after Escape');
		expect(target.querySelector('#np-more-menu')).not.toBe(null);
		await until(
			() => document.activeElement === moreQualityRow(),
			'focus on the quality row after Escape'
		);
		escape();
		await until(() => target.querySelector('#np-more-menu') === null, 'the menu to close');
		expect(document.activeElement).toBe(moreButton());
	});

	it('moves through the menu with the arrow keys, which leave the player alone', async () => {
		await nativeMaster();
		const video = playerVideo();
		video.volume = 0.5;
		await seekable(video);
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels');
		await until(() => document.activeElement === moreItems()[0], 'focus on the list');

		const focused = () => document.activeElement?.textContent?.replace('✓', '').trim();
		// Back row, Auto, then the levels, wrapping at the ends.
		press('ArrowDown');
		expect(focused()).toBe(m.play_quality_auto());
		press('ArrowDown');
		expect(focused()).toBe(label(1080));
		press('End');
		expect(focused()).toBe(label(360));
		press('ArrowDown');
		expect(focused()).toBe(m.play_controls_menu_quality_label());
		press('ArrowUp');
		expect(focused()).toBe(label(360));
		press('Home');
		expect(focused()).toBe(m.play_controls_menu_quality_label());

		// Left goes back to the main list, onto the Quality row; Right
		// there opens the levels again; anywhere else the horizontal
		// arrows stay in the menu rather than seek.
		press('ArrowLeft');
		await until(() => moreRadios().length === 0, 'the main list');
		await until(() => document.activeElement === moreQualityRow(), 'focus on the quality row');
		press('ArrowRight');
		await until(() => moreRadios().length > 0, 'the levels again');
		await until(() => document.activeElement === moreItems()[0], 'focus on the back row');
		press('ArrowDown');
		press('ArrowRight');
		expect(focused()).toBe(m.play_quality_auto());
		expect(video.currentTime).toBe(100);
		expect(moreRadios().length).toBeGreaterThan(0);
		expect(video.volume).toBe(0.5);
		expect(video.currentTime).toBe(100);
	});

	it('moves focus into the menu as it opens', async () => {
		await nativeMaster();
		moreButton().click();
		await until(() => moreItems().length > 0, 'the more menu');
		const first = moreItems().find((el) => !(el as HTMLButtonElement).disabled);
		await until(() => document.activeElement === first, 'focus on the first enabled item');
	});

	it('drops back to the main list when a mid-drill update leaves one level', async () => {
		const hls = await nativeMaster();
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels');
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: [MASTER[2]] });
		await until(() => moreRadios().length === 0, 'the main list');
		await until(
			() => moreQualityRow()?.getAttribute('aria-disabled') === 'true',
			'the row with nothing to open'
		);
		await until(
			() =>
				document.activeElement instanceof HTMLElement &&
				moreItems().includes(document.activeElement),
			'focus in the main list'
		);
	});

	it('drops back to the main list when the stream retires under the open levels', async () => {
		await nativeMaster();
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels');

		// Another session attaches: the levels retire with the old one.
		// Focus goes to the main list's first item a switch has not
		// disabled, staying in the menu, where the arrows move it.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '1', kind: 'hls' });
		await until(() => hlsInstances().length > 1, 'the next engine');
		await until(() => moreRadios().length === 0, 'the main list');
		expect(target.querySelector('#np-more-menu')).not.toBe(null);
		await until(() => {
			const el = document.activeElement;
			return (
				el instanceof HTMLButtonElement &&
				moreItems().includes(el) &&
				!el.disabled &&
				el.getAttribute('role') === 'menuitem'
			);
		}, 'focus on an enabled item of the main list');
	});

	it('leaves modified arrows to the browser: Alt+ArrowLeft in the levels does not go back', async () => {
		await nativeMaster();
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels');
		await until(() => document.activeElement === moreItems()[0], 'focus on the back row');
		const back = document.activeElement;
		for (const mod of ['altKey', 'ctrlKey', 'metaKey'] as const) {
			expect(pressWith('ArrowLeft', { [mod]: true })).toBe(false);
			expect(pressWith('ArrowDown', { [mod]: true })).toBe(false);
		}
		await tick();
		expect(moreRadios().length).toBeGreaterThan(0);
		expect(document.activeElement).toBe(back);
	});

	it('names the one level of a single-level stream, with nothing to open', async () => {
		const hls = await mountHls(false);
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: [MASTER[2]] });
		await until(() => hls.starts === 1, 'the engine to start');
		await tick();

		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		const row = moreQualityRow();
		expect(row?.textContent).toContain(label(1080));
		expect(row?.textContent).not.toContain(m.play_quality_auto());
		expect(row?.getAttribute('aria-disabled')).toBe('true');
		expect(row?.hasAttribute('aria-haspopup')).toBe(false);

		row?.click();
		await tick();
		expect(moreRadios()).toEqual([]);
		expect(target.querySelector('#np-more-menu')).not.toBe(null);
		expect(hls.nexts).toEqual([]);
		expect(hls.loads).toEqual([]);
	});

	it('a level picked here lasts the player session: the next episode starts at it', async () => {
		// The ⋯ menu's pick takes the in-player menu's path, so it is
		// the same session pin: kept by the next episode.
		const hls = await nativeMaster();
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, 'the quality row');
		moreQualityRow()?.click();
		await until(() => moreRadios().length > 0, 'the levels');
		moreRadios()[2].click();
		expect(hls.nexts).toEqual([1]);

		const engines = hlsInstances().length;
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '2', kind: 'hls' });
		await until(() => hlsInstances().length > engines, "the next episode's engine");
		const next = hlsInstances()[hlsInstances().length - 1];
		next.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => next.starts === 1, "the next episode's engine to start");
		expect(next.startLevel).toBe(1);
		await tick();
		moreButton().click();
		await until(() => moreQualityRow() !== undefined, "the next episode's quality row");
		expect(moreQualityRow()?.textContent).toContain(label(720));
		expect(moreQualityRow()?.textContent).not.toContain(m.play_quality_auto());
	});

	it('offers no quality row while the custom controls carry the picker', async () => {
		const hls = await mountHls(true);
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');
		await tick();
		menuButton().click();
		await until(() => qualityRow() !== undefined, 'the in-player quality row');
		menuButton().click();

		moreButton().click();
		await until(() => moreItems().length > 0, 'the more menu');
		expect(moreQualityRow()).toBeUndefined();
	});

	it('closes on Tab and Shift+Tab, and keeps typed keys from the player', async () => {
		await nativeMaster();
		const video = playerVideo();
		video.muted = false;
		moreButton().click();
		await until(() => moreItems().length > 0, 'the more menu');
		const first = moreItems().find((el) => !(el as HTMLButtonElement).disabled);
		await until(() => document.activeElement === first, 'focus on the first enabled item');
		expect(pressWith('m', {})).toBe(true);
		expect(video.muted).toBe(false);

		expect(pressWith('Tab', { shiftKey: true })).toBe(true);
		await until(() => target.querySelector('#np-more-menu') === null, 'the menu to close');
		expect(document.activeElement).toBe(moreButton());

		moreButton().click();
		await until(() => document.activeElement === first || moreItems().length > 0, 'the menu');
		await until(
			() => moreItems().includes(document.activeElement as HTMLElement),
			'focus in the menu'
		);
		expect(pressWith('Tab', {})).toBe(false);
		await until(() => target.querySelector('#np-more-menu') === null, 'the menu to close');
		expect(document.activeElement).toBe(moreButton());
	});
});

describe('play route — the player’s Speed list is written in the reader’s language', () => {
	const speedRow = () =>
		menuItems().find(
			(el) =>
				el.getAttribute('aria-haspopup') === 'menu' &&
				el.textContent?.includes(m.play_controls_menu_speed_label())
		);
	const rates = () =>
		menuItems()
			.filter((el) => el.getAttribute('role') === 'menuitemradio')
			// Its name, beside the tick that marks the one playing.
			.map((el) => el.querySelector('span:not(.pc-menu-check)')?.textContent?.trim());

	it.each([
		['en', '.'],
		['es-419', '.'],
		['pt-BR', ','],
		['ru', ',']
	] as const)('in %s a rate’s decimal mark is "%s"', async (locale, mark) => {
		setLocale(locale, { reload: false });
		const hls = await mountHls();
		hls.emit(EVENTS.MANIFEST_PARSED, { levels: MASTER });
		await until(() => hls.starts === 1, 'the engine to start');

		menuButton().click();
		await until(() => speedRow() !== undefined, 'the speed row');
		speedRow()?.click();
		await until(() => rates().length > 0, 'the speeds');
		const written = (rate: string) => `${rate.replace('.', mark)}×`;
		expect(rates()).toEqual([
			written('0.5'),
			written('0.75'),
			m.play_controls_speed_normal(),
			written('1.25'),
			written('1.5'),
			written('1.75'),
			written('2')
		]);

		// Picked, it is what the Speed row names.
		menuItems()
			.find((el) => el.textContent?.includes(written('1.25')))
			?.click();
		await until(() => target.querySelector('#pc-overflow-menu') === null, 'the menu to close');
		expect(playerVideo().playbackRate).toBe(1.25);
		menuButton().click();
		await until(() => speedRow() !== undefined, 'the speed row');
		expect(speedRow()?.querySelector('.pc-menu-current')?.textContent?.trim()).toBe(
			written('1.25')
		);
	});
});
