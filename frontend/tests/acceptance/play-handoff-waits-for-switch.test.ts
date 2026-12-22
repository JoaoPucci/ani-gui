// Acceptance: an entry that hands the episode on screen elsewhere
// waits for an episode switch to land.
//
// The external player, Watch together (Syncplay) and Download all take
// the episode on screen as they are pressed. A switch to another
// episode replaces that episode only once its navigation lands, so a
// press while it is on its way handed over the episode the viewer was
// leaving, while the one they picked loaded behind it. The external
// player's item in the ⋯ menu was already held for the switch; Watch
// together, in the ⋯ menu and in the player's own menu, and the
// player menu's Download were not. Every such entry is now held, and
// its handler refuses, from the moment a switch starts until the new
// episode is on screen, when a press hands that episode.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { externalOpenLabel } from '../../src/lib/play/external-label';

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

import { goto } from '$app/navigation';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { playerVideoInSlot } from './player-video';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Ongoing Show';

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
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

type Posted = { episode: string };
let posted: { external: Posted[]; syncplay: Posted[] };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	posted = { external: [], syncplay: [] };
	// A switch's navigation lands where it points, as SvelteKit's does.
	vi.mocked(goto).mockReset();
	vi.mocked(goto).mockImplementation(async (href) => {
		const url = new URL(String(href), 'http://127.0.0.1:31337');
		setUrl(url.pathname, Object.fromEntries(url.searchParams));
	});
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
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

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}
const settle = () => new Promise((r) => setTimeout(r, 30));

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

function useShowHandlers() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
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
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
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
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/external`, async ({ request }) => {
			posted.external.push((await request.json()) as Posted);
			return new HttpResponse(null, { status: 202 });
		}),
		http.post(`${API_BASE}/api/play/syncplay`, async ({ request }) => {
			posted.syncplay.push((await request.json()) as Posted);
			return new HttpResponse(null, { status: 202 });
		})
	);
}

const session = (id: string) =>
	wire<CreateSessionResponse>(
		sessionAnswer({ session_id: id, media_url: `${API_BASE}/s/${id}/file.mp4`, media_kind: 'mp4' })
	);
const switching = () => target.querySelector('section.player-frame.player-busy') !== null;
const tile = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);

/** Episode 1 on screen, with the player's own controls in. */
async function mountPlaying() {
	useShowHandlers();
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	await until(
		() =>
			target.querySelector(`button[aria-label="${m.play_controls_menu_aria_label()}"]`) !== null,
		'the settings in'
	);
	await until(() => tile(3)?.disabled === false, 'the episode strip');
}

/** A switch to episode 3 starts; its stream has not answered. */
async function startSwitch() {
	tile(3)!.click();
	await until(switching, 'the switch on its way');
	await until(
		() => FakeEventSource.instances.some((i) => i.url.includes('episode=3')),
		"the switch's stream"
	);
}

/** The switch's stream answers, and its navigation lands. */
async function landSwitch() {
	FakeEventSource.instances
		.filter((i) => i.url.includes('episode=3'))
		.at(-1)!
		.dispatch('done', session('session-3'));
	await until(() => !switching(), 'the switch to land');
	expect(page.url.searchParams.get('episode')).toBe('3');
}

type Menu = 'more' | 'player';
const MENU_ID: Record<Menu, string> = { more: 'np-more-menu', player: 'pc-overflow-menu' };

/** Opens `menu` if it is closed, and returns its item that says `label`. */
async function menuItem(menu: Menu, label: string): Promise<HTMLButtonElement> {
	const find = () =>
		Array.from(
			document.getElementById(MENU_ID[menu])?.querySelectorAll('button[role="menuitem"]') ?? []
		).find((b) => (b.textContent ?? '').includes(label)) as HTMLButtonElement | undefined;
	if (find() === undefined) {
		const opener = menu === 'more' ? m.play_more_aria_label() : m.play_controls_menu_aria_label();
		target.querySelector<HTMLButtonElement>(`button[aria-label="${opener}"]`)!.click();
	}
	await until(() => find() !== undefined, `the ${label} item in the ${menu} menu`);
	return find()!;
}

const downloadDialog = () =>
	document.querySelector('[role="dialog"][aria-labelledby="dl-confirm-title"]');

interface Entry {
	what: string;
	menu: Menu;
	label: () => string;
	/** What the entry handed over, by episode, in order. */
	handed: () => string[];
}
const ENTRIES: Entry[] = [
	{
		what: 'Watch together in the ⋯ menu',
		menu: 'more',
		label: () => m.play_hamburger_syncplay_label(),
		handed: () => posted.syncplay.map((p) => p.episode)
	},
	{
		what: "Watch together in the player's menu",
		menu: 'player',
		label: () => m.play_hamburger_syncplay_label(),
		handed: () => posted.syncplay.map((p) => p.episode)
	},
	{
		what: 'the external player in the ⋯ menu',
		menu: 'more',
		label: () => externalOpenLabel('mpv'),
		handed: () => posted.external.map((p) => p.episode)
	},
	{
		what: 'Download in the ⋯ menu',
		menu: 'more',
		label: () => m.play_controls_menu_download(),
		handed: () => {
			const eyebrow = downloadDialog()?.querySelector('.dl-eyebrow-value')?.textContent ?? null;
			return eyebrow === null ? [] : [eyebrow.trim()];
		}
	},
	{
		what: "Download in the player's menu",
		menu: 'player',
		label: () => m.play_controls_menu_download(),
		handed: () => {
			const eyebrow = downloadDialog()?.querySelector('.dl-eyebrow-value')?.textContent ?? null;
			return eyebrow === null ? [] : [eyebrow.trim()];
		}
	}
];

/** What an entry hands for episode `n`: the episode for a handoff, the
 *  dialog's "this episode" line for a download. */
const handedAs = (entry: Entry, n: number) =>
	entry.label() === m.play_controls_menu_download()
		? m.download_eyebrow_value_this({ episode: String(n) })
		: String(n);

describe('play route — a handoff waits for an episode switch to land', () => {
	// A menu open when a switch starts (auto-play at the end of the
	// episode, a key) keeps the keyboard: focus on an item the switch
	// holds moves to the item now at its place, or to the menu's button
	// when none is left, rather than staying on a disabled item or
	// falling out of the menu.
	it("focus on the player menu's Download moves to the item now at its place when a switch holds it", async () => {
		await mountPlaying();
		const download = await menuItem('player', m.play_controls_menu_download());
		download.focus();
		await startSwitch();
		// Download was the first item: Speed is first now.
		const speed = await menuItem('player', m.play_controls_menu_speed_label());
		expect(document.activeElement).toBe(speed);
	});

	it("focus on the player menu's Watch together, its last item, moves to the item before it when a switch holds it", async () => {
		await mountPlaying();
		const together = await menuItem('player', m.play_hamburger_syncplay_label());
		together.focus();
		await startSwitch();
		const pip = await menuItem('player', m.play_controls_menu_pip());
		expect(document.activeElement).toBe(pip);
	});

	it('focus on an item of the ⋯ menu goes to its button when a switch holds every item', async () => {
		await mountPlaying();
		const external = await menuItem('more', externalOpenLabel('mpv'));
		external.focus();
		await startSwitch();
		expect(document.activeElement?.getAttribute('aria-label')).toBe(m.play_more_aria_label());
	});

	for (const entry of ENTRIES) {
		it(`${entry.what} is held while a switch is on its way, and takes a press again once the new episode is on screen`, async () => {
			await mountPlaying();
			expect((await menuItem(entry.menu, entry.label())).disabled, 'open before').toBe(false);

			await startSwitch();
			expect((await menuItem(entry.menu, entry.label())).disabled, 'held').toBe(true);

			await landSwitch();
			const item = await menuItem(entry.menu, entry.label());
			await until(() => !item.disabled, `${entry.what} open again`);
		});

		// A disabled button takes no click from the viewer. The handler
		// checks the same rule as well, so no path around a disabled
		// item hands anything: none goes around one, and the check
		// keeps it so for any added later. To reach the handler,
		// a plain `click` Event is dispatched at the item: the DOM
		// stops only a MouseEvent at a disabled button, and Svelte
		// hands an event to the handler of the element it was
		// dispatched at.
		it(`${entry.what}, reached while a switch is on its way, hands nothing; pressed once it lands, it hands the new episode`, async () => {
			await mountPlaying();
			await startSwitch();
			(await menuItem(entry.menu, entry.label())).dispatchEvent(
				new Event('click', { bubbles: true, cancelable: true })
			);
			await settle();
			expect(entry.handed(), 'nothing handed during the switch').toEqual([]);

			await landSwitch();
			(await menuItem(entry.menu, entry.label())).click();
			await until(() => entry.handed().length > 0, `${entry.what} to hand the episode`);
			expect(entry.handed()).toEqual([handedAs(entry, 3)]);
		});
	}
});

// An entry's handler hands nothing until what it hands is known: the
// show's title and the settings for the external player and Watch
// together, and for a download also what has aired, which caps the
// episodes the dialog offers. The item says so, rather than taking a
// press that does nothing.
describe('play route — a handoff entry is held until what it hands is known', () => {
	/** A response that waits until the returned release is called. */
	function held(): { wait: Promise<void>; release: () => void } {
		let release: () => void = () => {};
		const wait = new Promise<void>((r) => {
			release = r;
		});
		onTestFinished(() => release());
		return { wait, release };
	}

	it('Download, in both menus, is held while what has aired is read', async () => {
		const aired = held();
		useShowHandlers();
		server.use(
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, async () => {
				await aired.wait;
				return HttpResponse.json<AiringStatus>({
					aired: 12,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				});
			})
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(
			() =>
				target.querySelector(`button[aria-label="${m.play_controls_menu_aria_label()}"]`) !== null,
			'the settings in'
		);
		const more = await menuItem('more', m.play_controls_menu_download());
		const player = await menuItem('player', m.play_controls_menu_download());
		expect(more.disabled, 'the ⋯ menu').toBe(true);
		expect(player.disabled, "the player's menu").toBe(true);

		aired.release();
		await until(() => !more.disabled && !player.disabled, 'Download open once it is read');
	});

	it('the external player and Watch together are offered before the settings are in', async () => {
		// A press waits for the settings (play-before-settings): the items
		// are not held for them.
		const settings = held();
		useShowHandlers();
		server.use(
			http.get(`${API_BASE}/api/settings`, async () => {
				await settings.wait;
				return HttpResponse.json<Config>(appConfig());
			})
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		// With no settings the item names no player kind yet.
		const external = await menuItem('more', externalOpenLabel('custom'));
		const together = await menuItem('more', m.play_hamburger_syncplay_label());
		await until(() => !external.disabled && !together.disabled, 'both offered');

		settings.release();
		await until(
			() => (external.textContent ?? '').includes(externalOpenLabel('mpv')),
			'the settings in'
		);
		expect(external.disabled || together.disabled).toBe(false);
	});
});
