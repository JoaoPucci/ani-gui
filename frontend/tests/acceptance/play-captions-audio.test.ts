// Acceptance: a play in dub starts with captions off, unless the viewer
// turned them on in a dub play of the show; a play in sub starts as it
// always has — the language last picked in the show's sub plays, else
// the UI locale's, else the provider's default. A choice remembered
// before plays recorded their audio goes on applying to sub plays and
// never turns captions on over a dub.
//
// The audio is the show's own when one was chosen, else the Settings
// default, which can come after the session's tracks: the start waits
// for it rather than read a Settings value not yet in.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { tick } from 'svelte';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';
import { server, API_BASE } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { kitsuRef, appConfig } from './home-handlers';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { setLocale } from '../../src/lib/paraglide/runtime';
import { m } from '../../src/lib/paraglide/messages';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { playerVideo, playerVideoInSlot } from './player-video';
import { installStableTracks } from './stable-tracks';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SessionSubtitle,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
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

const KITSU_ID = '42';

function kitsuEpisodes(count: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		thumbnail: null,
		synopsis: null,
		season_number: null,
		relative_number: i + 1,
		length: null,
		airdate: null
	}));
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	setLocale('en', { reload: false });
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 10));
	}
}

/** Every session lists English (the provider's default) and Español. */
const LISTING = (session: string) => [
	{ lang: 'en', label: 'English', default: true, url: `${API_BASE}/s/${session}/sub/0.vtt` },
	{ lang: 'es-419', label: 'Español', default: false, url: `${API_BASE}/s/${session}/sub/1.vtt` }
];

/** The page's handlers. `settings`: the Settings answer, held until the
 *  promise it returns settles. `listed` is called as each session's
 *  tracks are answered. */
function handlers(
	opts: { settings?: () => Promise<Config>; listed?: (session: string) => void } = {}
) {
	server.use(
		http.get(`${API_BASE}/api/settings`, async () =>
			HttpResponse.json<Config>(opts.settings ? await opts.settings() : appConfig())
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, 'The Show', 12))
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>(null)
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: true, episode_count: 12, extra_episodes: [] })
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/s/:session/subtitles`, ({ params }) => {
			const session = String(params.session);
			opts.listed?.(session);
			return HttpResponse.json<SessionSubtitle[]>(LISTING(session));
		})
	);
}

function ccButton(): HTMLButtonElement | null {
	return document.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_controls_cc_aria_label()}"]`
	);
}

/** Open the captions menu and pick the item named `name`. */
async function pick(name: string) {
	if (!document.querySelector('#pc-cc-menu')) {
		ccButton()?.click();
		await until(() => document.querySelector('#pc-cc-menu') !== null, 'the captions menu');
	}
	const item = Array.from(
		document.querySelectorAll<HTMLButtonElement>('#pc-cc-menu [role="menuitemradio"]')
	).find((b) => b.textContent?.trim().endsWith(name));
	if (!item) throw new Error(`no captions item named ${name}`);
	item.click();
	await tick();
}

/** Whether the session's tracks have joined the video with their start:
 *  both tracks there, and each in the mode it starts in — the start
 *  showing, every other one disabled, or all disabled for none. */
function started(video: HTMLVideoElement, session: string): boolean {
	const els = Array.from(video.querySelectorAll('track'));
	return (
		els.length === 2 &&
		els.every((el) => el.getAttribute('src')?.includes(`/s/${session}/`)) &&
		els.filter((el) => el.track.mode === 'showing').length <= 1 &&
		els.every((el) => el.track.mode === 'showing' || el.track.mode === 'disabled')
	);
}

/** Mount the page on `session`. `subbed`: the address says the video
 *  plays in the subtitles, as a play of an episode with no dub falls
 *  back to (`audio=sub`). */
async function mountAt(session: string, episode: string, subbed = false) {
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { session, episode, kind: 'mp4', ...(subbed && { audio: 'sub' }) });
	app = mount(PlayPage, { target });
	await until(() => playerVideoInSlot(), 'the video in its slot');
	const video = playerVideo();
	await until(() => started(video, session), `${session}'s tracks attached`);
	await until(() => ccButton() !== null, 'the captions button');
	return video;
}

async function reload(session: string, episode: string, subbed = false) {
	if (app) unmount(app);
	app = null;
	return mountAt(session, episode, subbed);
}

/** Move the mounted page on to another session of the show. */
async function nextEpisode(video: HTMLVideoElement, session: string, episode: string) {
	setUrl(`/play/${KITSU_ID}`, { session, episode, kind: 'mp4' });
	await until(() => video.src.includes(session), `${session} attached`);
	await until(() => started(video, session), `${session}'s tracks attached`);
}

/** The label of the one track showing, or null when none is. */
function showing(video: HTMLVideoElement): string | null {
	const on = Array.from(video.textTracks).filter((t) => t.mode === 'showing');
	return on.length === 1 ? on[0].label : on.length === 0 ? null : `${on.length} tracks`;
}

let stableTracks: ReturnType<typeof installStableTracks> | undefined;
beforeAll(() => {
	stableTracks = installStableTracks();
});
afterAll(() => {
	stableTracks?.uninstall();
});

describe('a play in dub', () => {
	it('starts with captions off', async () => {
		rememberAudio(KITSU_ID, 'dub');
		handlers();
		const video = await mountAt('session-1', '1');
		expect(showing(video)).toBeNull();
	});

	it('starts off on a show with no audio of its own when the Settings default is Dub and comes after the tracks', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		handlers({
			settings: async () => {
				await held;
				return appConfig('dub');
			},
			// The Settings answer once the tracks have been answered.
			listed: () => setTimeout(release, 50)
		});
		const video = await mountAt('session-1', '1');
		expect(showing(video)).toBeNull();
	});

	it('starts on the language the viewer turned on in a dub play of the show', async () => {
		rememberAudio(KITSU_ID, 'dub');
		handlers();
		const video = await mountAt('session-1', '1');
		await pick('Spanish (Latin America)');
		await nextEpisode(video, 'session-2', '2');
		expect(showing(video)).toBe('Español');
		const reloaded = await reload('session-3', '3');
		expect(showing(reloaded)).toBe('Español');
	});

	it('starts off whatever was picked in a sub play of the show', async () => {
		rememberAudio(KITSU_ID, 'sub');
		handlers();
		await mountAt('session-1', '1');
		await pick('Spanish (Latin America)');
		rememberAudio(KITSU_ID, 'dub');
		const reloaded = await reload('session-2', '2');
		expect(showing(reloaded)).toBeNull();
	});

	it('starts off when what started it played the dub and the Settings cannot be read', async () => {
		handlers();
		server.use(http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 })));
		setParams({ id: KITSU_ID });
		setUrl(`/play/${KITSU_ID}`, {
			session: 'session-1',
			episode: '1',
			kind: 'mp4',
			show_audio: 'dub'
		});
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		const video = playerVideo();
		await until(() => started(video, 'session-1'), "session-1's tracks attached");
		expect(showing(video)).toBeNull();
	});

	it('starts off over a choice remembered before plays recorded their audio', async () => {
		localStorage.setItem('ani-gui.caption-choices', JSON.stringify([[KITSU_ID, 'es-419']]));
		rememberAudio(KITSU_ID, 'dub');
		handlers();
		const video = await mountAt('session-1', '1');
		expect(showing(video)).toBeNull();
	});
});

describe('a play in sub', () => {
	it("starts on the track in the viewer's language", async () => {
		rememberAudio(KITSU_ID, 'sub');
		handlers();
		const video = await mountAt('session-1', '1');
		expect(showing(video)).toBe('English');
	});

	it('starts on the choice remembered before plays recorded their audio', async () => {
		localStorage.setItem('ani-gui.caption-choices', JSON.stringify([[KITSU_ID, 'es-419']]));
		rememberAudio(KITSU_ID, 'sub');
		handlers();
		const video = await mountAt('session-1', '1');
		expect(showing(video)).toBe('Español');
	});

	it('keeps its own choice when the viewer turned captions on in a dub play', async () => {
		rememberAudio(KITSU_ID, 'sub');
		handlers();
		await mountAt('session-1', '1');
		await pick(m.play_controls_cc_off());
		rememberAudio(KITSU_ID, 'dub');
		await reload('session-2', '2');
		await pick('Spanish (Latin America)');
		rememberAudio(KITSU_ID, 'sub');
		const reloaded = await reload('session-3', '3');
		expect(showing(reloaded)).toBeNull();
	});
});

// An episode of a dub show that has no dub plays in the subtitles, and
// its address says so (`audio=sub`). That play is a sub play: it starts
// on the sub plays' choice, and a pick in it is theirs.
describe('a play subtitled for want of a dub', () => {
	it('starts on the language last picked in a sub play of the show', async () => {
		rememberAudio(KITSU_ID, 'dub');
		localStorage.setItem('ani-gui.caption-choices', JSON.stringify([[KITSU_ID, 'es-419']]));
		handlers();
		const video = await mountAt('session-1', '1', true);
		expect(showing(video)).toBe('Español');
	});

	it("starts on the viewer's language when nothing was picked in a sub play", async () => {
		rememberAudio(KITSU_ID, 'dub');
		handlers();
		const video = await mountAt('session-1', '1', true);
		expect(showing(video)).toBe('English');
	});

	it('keeps a pick for the sub plays, and leaves the dub plays off', async () => {
		rememberAudio(KITSU_ID, 'dub');
		handlers();
		await mountAt('session-1', '1', true);
		await pick('Spanish (Latin America)');
		const dub = await reload('session-2', '2');
		expect(showing(dub)).toBeNull();
		const subbed = await reload('session-3', '3', true);
		expect(showing(subbed)).toBe('Español');
	});
});
