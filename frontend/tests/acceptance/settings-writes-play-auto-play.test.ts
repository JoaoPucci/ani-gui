// Acceptance: the play page's auto-play switch, pressed while a
// Settings write is still out, saves after that write and keeps what
// it saved.
//
// Every settings write sends the whole settings file. The play page
// read its settings when it opened, so a switch pressed while the
// Settings page's last write was still out sent the value that write
// was replacing, and put it back. The switch's write now goes in turn
// with every Settings write, and reads the settings at its turn.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { availabilityAnswer, appInfoAnswer } from '../answers';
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

import SettingsPage from '../../src/routes/settings/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import type {
	AiringStatus,
	AppInfo,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';

const KITSU_ID = '42';
const TITLE = 'The Long Road Home';

class SilentEventSource {
	url: string;
	constructor(url: string) {
		this.url = url;
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof SilentEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	g.EventSource = SilentEventSource;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
});

/** A backend whose settings writes are held until released, and whose
 *  reads answer what the last write to land saved. */
function heldSettings(start: Config) {
	let stored = start;
	let reads = 0;
	const writes: { body: Config; release: () => void }[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => {
			reads += 1;
			return HttpResponse.json<Config>(stored);
		}),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			const body = (await request.json()) as Config;
			await new Promise<void>((resolve) => writes.push({ body, release: resolve }));
			stored = body;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.19.0',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: API_BASE,
					removed_legacy_paths: []
				})
			)
		)
	);
	return { writes, stored: () => stored, reads: () => reads };
}

function playHandlers() {
	server.use(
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
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(
				Array.from({ length: 12 }, (_, i) => ({
					id: `ep-${i + 1}`,
					number: i + 1,
					relative_number: i + 1,
					canonical_title: `Episode ${i + 1}`,
					synopsis: null,
					thumbnail: null,
					length: 24,
					airdate: '2019-01-01',
					season_number: null
				}))
			)
		),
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
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

const cacheCap = () =>
	target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.settings_image_cache_cap_aria_label()}"]`
	);
const autoPlay = () =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_auto_play_aria_label()}"]`);

describe('the auto-play switch, pressed while a Settings write is out', () => {
	it('saves after that write, with what it saved', async () => {
		playHandlers();
		const backend = heldSettings({
			...appConfig(),
			image_cache_cap_mb: 100,
			auto_play_next: false
		});
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(cacheCap()).not.toBeNull(), { timeout: 3000 });
		const cap = cacheCap()!;
		cap.value = '750';
		cap.dispatchEvent(new Event('input', { bubbles: true }));
		// Leaving the page sends the typed value, which the backend holds.
		unmount(app);
		app = null;
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 1000 });

		setUrl(`/play/${KITSU_ID}`, { session: 'session-turn', episode: '6', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 8000 });
		// The page has read its settings, before the held write landed.
		await vi.waitFor(() => expect(backend.reads()).toBe(2), { timeout: 3000 });
		// A press before the page holds its settings does nothing, so
		// press until one takes.
		await vi.waitFor(
			() => {
				if (autoPlay()!.getAttribute('aria-pressed') !== 'true') autoPlay()!.click();
				expect(autoPlay()!.getAttribute('aria-pressed')).toBe('true');
			},
			{ timeout: 3000 }
		);

		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release();
		await vi.waitFor(() => expect(backend.stored().auto_play_next).toBe(true), { timeout: 3000 });
		expect(backend.stored().image_cache_cap_mb).toBe(750);
	});
});

/** Settings whose writes are each held until released, landing or
 *  refused, and a player type change whose answer is held too. */
function heldWritesAndKind(start: Config, unreadable: number[] = []) {
	let stored = start;
	let reads = 0;
	const writes: { body: Config; release: (ok: boolean) => void }[] = [];
	const kind: { answer: () => void }[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => {
			reads += 1;
			if (unreadable.includes(reads)) return new HttpResponse('unreadable', { status: 500 });
			return HttpResponse.json<Config>(stored);
		}),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			const body = (await request.json()) as Config;
			const ok = await new Promise<boolean>((resolve) => writes.push({ body, release: resolve }));
			if (!ok) return new HttpResponse('refused', { status: 500 });
			stored = body;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/external-player/after-kind-change`, async () => {
			await new Promise<void>((resolve) => kind.push({ answer: resolve }));
			return HttpResponse.json<string>('vlc');
		}),
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.19.0',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: API_BASE,
					removed_legacy_paths: []
				})
			)
		)
	);
	return {
		writes,
		kind,
		stored: () => stored,
		/** Another write saves `over` meanwhile. */
		elsewhere: (over: Partial<Config>) => (stored = { ...stored, ...over })
	};
}

const settingsAutoPlay = () =>
	target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.settings_auto_play_next_aria_label()}"]`
	);
const playerType = (label: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(
		(b) => (b.textContent ?? '').trim() === label
	);

describe('a Settings change whose save failed, once the page is left', () => {
	it('is not sent over the auto-play switch the play page saved since', async () => {
		playHandlers();
		const backend = heldWritesAndKind({
			...appConfig(),
			auto_play_next: false,
			external_player: 'mpv',
			external_player_kind: 'mpv'
		});
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(settingsAutoPlay()).not.toBeNull(), { timeout: 3000 });
		// Auto-play on, from Settings: its save is out.
		settingsAutoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// The player type changed: the backend is asked about its command.
		playerType(m.settings_external_player_kind_vlc())!.click();
		await vi.waitFor(() => expect(backend.kind).toHaveLength(1), { timeout: 3000 });
		unmount(app);
		app = null;
		// Settings' auto-play save fails, with the page gone.
		backend.writes[0].release(false);

		setUrl(`/play/${KITSU_ID}`, { session: 'session-turn', episode: '6', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 8000 });
		// On, then off, from the player: each saved in turn.
		await vi.waitFor(
			() => {
				if (autoPlay()!.getAttribute('aria-pressed') !== 'true') autoPlay()!.click();
				expect(autoPlay()!.getAttribute('aria-pressed')).toBe('true');
			},
			{ timeout: 3000 }
		);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.stored().auto_play_next).toBe(true), { timeout: 3000 });
		autoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		backend.writes[2].release(true);
		await vi.waitFor(() => expect(backend.stored().auto_play_next).toBe(false), {
			timeout: 3000
		});

		// The type change Settings left behind is answered, and saves.
		backend.kind[0].answer();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(4), { timeout: 3000 });
		backend.writes[3].release(true);
		await vi.waitFor(() => expect(backend.stored().external_player_kind).toBe('vlc'), {
			timeout: 3000
		});
		expect(backend.stored().auto_play_next).toBe(false);
	});

	it('is not sent over it either when its write failed reading the settings', async () => {
		playHandlers();
		const backend = heldWritesAndKind(
			{
				...appConfig(),
				auto_play_next: false,
				external_player: 'mpv',
				external_player_kind: 'mpv'
			},
			[2]
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(settingsAutoPlay()).not.toBeNull(), { timeout: 3000 });
		// Auto-play on, from Settings: its write cannot read the settings
		// at its turn, and puts nothing.
		settingsAutoPlay()!.click();
		await vi.waitFor(() => expect(target.textContent).toContain(m.settings_error_save_headline()), {
			timeout: 3000
		});
		// The player type changed: the backend is asked about its command.
		playerType(m.settings_external_player_kind_vlc())!.click();
		await vi.waitFor(() => expect(backend.kind).toHaveLength(1), { timeout: 3000 });
		unmount(app);
		app = null;

		setUrl(`/play/${KITSU_ID}`, { session: 'session-turn', episode: '6', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 8000 });
		// On, then off, from the player: each saved in turn.
		await vi.waitFor(
			() => {
				if (autoPlay()!.getAttribute('aria-pressed') !== 'true') autoPlay()!.click();
				expect(autoPlay()!.getAttribute('aria-pressed')).toBe('true');
			},
			{ timeout: 3000 }
		);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release(true);
		await vi.waitFor(() => expect(backend.stored().auto_play_next).toBe(true), { timeout: 3000 });
		autoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.stored().auto_play_next).toBe(false), {
			timeout: 3000
		});

		// The type change Settings left behind is answered, and saves.
		backend.kind[0].answer();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		backend.writes[2].release(true);
		await vi.waitFor(() => expect(backend.stored().external_player_kind).toBe('vlc'), {
			timeout: 3000
		});
		expect(backend.stored().auto_play_next).toBe(false);
	});
});

describe('the auto-play switch, whose save fails', () => {
	it('goes back to the value stored, and says the save failed', async () => {
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
		playHandlers();
		const backend = heldWritesAndKind({ ...appConfig(), auto_play_next: false });
		setUrl(`/play/${KITSU_ID}`, { session: 'session-turn', episode: '6', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 8000 });
		// A press before the page holds its settings does nothing, so
		// press until one takes.
		await vi.waitFor(
			() => {
				if (autoPlay()!.getAttribute('aria-pressed') !== 'true') autoPlay()!.click();
				expect(autoPlay()!.getAttribute('aria-pressed')).toBe('true');
			},
			{ timeout: 3000 }
		);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release(false);
		await vi.waitFor(
			() => expect(toastStore.items.map((t) => t.message)).toContain(m.play_auto_play_save_error()),
			{ timeout: 3000 }
		);
		expect(autoPlay()!.getAttribute('aria-pressed')).toBe('false');
		expect(backend.stored().auto_play_next).toBe(false);
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	});

	it('goes back to what the settings hold, when they changed since the page read them', async () => {
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
		playHandlers();
		const backend = heldWritesAndKind({ ...appConfig(), auto_play_next: false });
		setUrl(`/play/${KITSU_ID}`, { session: 'session-turn', episode: '6', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(
			() => {
				if (autoPlay()!.getAttribute('aria-pressed') !== 'true') autoPlay()!.click();
				expect(autoPlay()!.getAttribute('aria-pressed')).toBe('true');
			},
			{ timeout: 3000 }
		);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// A Settings write, out as the player opened, landed auto-play on
		// after the page read it off.
		backend.elsewhere({ auto_play_next: true });
		backend.writes[0].release(false);
		await vi.waitFor(
			() => expect(toastStore.items.map((t) => t.message)).toContain(m.play_auto_play_save_error()),
			{ timeout: 3000 }
		);
		expect(autoPlay()!.getAttribute('aria-pressed')).toBe('true');
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	});
});
