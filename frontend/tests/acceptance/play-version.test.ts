// Acceptance: the play page names the version remembered for the
// show on every request it makes for the show — the warms, the
// Continue Watching stamp and both hand-offs — and names
// none when nothing is remembered.
//
// The choice is made on the detail page and kept in local storage per
// Kitsu id; the play page reads it from there. The backend keys its
// resolution cache by the version, so a stamp naming another version
// than its play would miss the play's row. Harness as in the hand-off
// spec: an mp4 session, the "More actions" menu under the player.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { externalOpenLabel } from '../../src/lib/play/external-label';
import { applyChoice } from '../../src/lib/versions/version-choice';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { rememberCaption } from '../../src/lib/play/caption-choice';
import { factsSeen } from '../../src/lib/availability/steps-facts';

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
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { episode: '3' });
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

type Posted = Record<string, unknown>;

/** Stubs every request the page makes on mount, and records the body
 *  of each handoff. */
function useHandlers(posted: { external: Posted[]; syncplay: Posted[]; watched: Posted[] }) {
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
		http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
			posted.watched.push((await request.json()) as Posted);
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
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

/** Mount the page and settle it on an mp4 session for episode 3. */
async function mountPlaying() {
	app = mount(PlayPage, { target });
	await until(() => FakeEventSource.instances.length > 0, 'the initial play stream');
	FakeEventSource.instances[0].dispatch(
		'done',
		wire<CreateSessionResponse>(
			sessionAnswer({
				session_id: 'session-1',
				media_url: `${API_BASE}/s/session-1/file.mp4`,
				media_kind: 'mp4'
			})
		)
	);
	// The page carries the session in the URL and gets there by
	// `goto`, which this tier stubs out — so the stub is moved by
	// hand to where the real navigation would have landed.
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4' });
	await until(() => moreButton() !== null, 'the More actions button under the player');
}

const moreButton = () =>
	target.querySelector(
		`button[aria-label="${m.play_more_aria_label()}"]`
	) as HTMLButtonElement | null;

const menuItem = (label: string) =>
	Array.from(target.querySelectorAll('button[role="menuitem"]')).find((b) =>
		(b.textContent ?? '').includes(label)
	) as HTMLButtonElement | undefined;

async function clickMenuItem(label: string) {
	moreButton()!.click();
	await until(() => menuItem(label) !== undefined, `the "${label}" menu item`);
	menuItem(label)!.click();
}

const versionOf = (url: string) => new URL(url).searchParams.get('version');

const fresh = () => ({
	external: [] as Posted[],
	syncplay: [] as Posted[],
	watched: [] as Posted[]
});

describe('play route — the version remembered for the show', () => {
	it('names it on the warms and both hand-offs', async () => {
		applyChoice(KITSU_ID, 'standard');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();

		expect(versionOf(FakeEventSource.instances[0].url)).toBe('standard');
		for (const es of FakeEventSource.instances) expect(versionOf(es.url)).toBe('standard');

		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect(posted.external[0].version).toBe('standard');

		await clickMenuItem(m.play_hamburger_syncplay_label());
		await until(() => posted.syncplay.length === 1, 'the Syncplay request');
		expect(posted.syncplay[0].version).toBe('standard');
	});

	it('names it on the Continue Watching stamp of an episode switch', async () => {
		applyChoice(KITSU_ID, 'standard');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();
		const next = () =>
			target.querySelector(
				`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
			) as HTMLButtonElement | null;
		await until(() => next() !== null && !next()!.disabled, 'the next-episode button');
		// The next episode was warmed on mount, and the warm resolved:
		// the switch plays its session and stamps the watch.
		next()!.click();
		await until(() => posted.watched.some((w) => w.episode === '4'), 'the switch watch');
		expect(posted.watched.find((w) => w.episode === '4')!.version).toBe('standard');
	});

	it('names none when nothing is remembered', async () => {
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();

		for (const es of FakeEventSource.instances) {
			expect(new URL(es.url).searchParams.has('version')).toBe(false);
		}
		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect('version' in posted.external[0]).toBe(false);
	});
});

describe("play route — the show's remembered captions choice", () => {
	// An external player starts on the track the built-in one would:
	// the backend orders the tracks it hands off by the choice, and
	// starts the player with its subtitles off when the choice is Off.
	it('names it on both hand-offs', async () => {
		rememberCaption(KITSU_ID, 'sub', 'es-419');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();

		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect(posted.external[0].caption).toBe('es-419');

		await clickMenuItem(m.play_hamburger_syncplay_label());
		await until(() => posted.syncplay.length === 1, 'the Syncplay request');
		expect(posted.syncplay[0].caption).toBe('es-419');
	});

	// The backend keeps the tracks a long listing has room for by the
	// choice, and the play cache does not key on it: a switch plays the
	// session its warm resolved, so a warm that named no choice would
	// hand the switch a session cut without the viewer's language.
	it('names it on the warms, and a switch plays the session warmed with it', async () => {
		rememberCaption(KITSU_ID, 'sub', 'es-419');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();

		const episodeOf = (es: FakeEventSource) => new URL(es.url).searchParams.get('episode');
		const captionOf = (es: FakeEventSource) => new URL(es.url).searchParams.get('caption');
		await until(
			() => FakeEventSource.instances.some((es) => episodeOf(es) === '4'),
			'the warm of the next episode'
		);
		for (const es of FakeEventSource.instances) expect(captionOf(es)).toBe('es-419');

		// That warm is the only stream the page opened, and
		// `mountPlaying` has already answered it.
		const opened = FakeEventSource.instances.length;
		const next = () =>
			target.querySelector(
				`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
			) as HTMLButtonElement | null;
		await until(() => next() !== null && !next()!.disabled, 'the next-episode button');
		next()!.click();
		await until(() => posted.watched.some((w) => w.episode === '4'), 'the switch watch');
		// The switch asked for nothing new: it played the warm's session.
		expect(FakeEventSource.instances.length).toBe(opened);
	});

	it('names none when nothing is remembered', async () => {
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();
		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect('caption' in posted.external[0]).toBe(false);
		for (const es of FakeEventSource.instances) {
			expect(new URL(es.url).searchParams.has('caption')).toBe(false);
		}
	});
});

// A dub play starts with captions off unless the viewer turned them on
// in a dub play of the show, and the external player starts as the
// built-in one would: the backend starts it with its subtitles off for
// Off. The warms name the same choice, since a switch plays the session
// its warm resolved.
describe('play route — the captions choice of a dub play', () => {
	const captionOf = (es: FakeEventSource) => new URL(es.url).searchParams.get('caption');
	const episodeOf = (es: FakeEventSource) => new URL(es.url).searchParams.get('episode');
	/** The play's stream and the next episode's warm, once both are out. */
	const warmed = () =>
		until(
			() => FakeEventSource.instances.some((es) => episodeOf(es) === '4'),
			'the warm of the next episode'
		);

	it('names Off on the warms and both hand-offs, whatever the sub plays picked', async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'sub', 'es-419');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();
		await warmed();

		for (const es of FakeEventSource.instances) expect(captionOf(es)).toBe('off');
		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect(posted.external[0].caption).toBe('off');

		await clickMenuItem(m.play_hamburger_syncplay_label());
		await until(() => posted.syncplay.length === 1, 'the Syncplay request');
		expect(posted.syncplay[0].caption).toBe('off');
	});

	it('names the language turned on in a dub play of the show', async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'dub', 'es-419');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();
		await warmed();

		for (const es of FakeEventSource.instances) expect(captionOf(es)).toBe('es-419');
		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect(posted.external[0].caption).toBe('es-419');

		await clickMenuItem(m.play_hamburger_syncplay_label());
		await until(() => posted.syncplay.length === 1, 'the Syncplay request');
		expect(posted.syncplay[0].caption).toBe('es-419');
	});

	it('leaves a sub play on the choice its own plays picked', async () => {
		rememberAudio(KITSU_ID, 'sub');
		rememberCaption(KITSU_ID, 'dub', 'es-419');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();
		await warmed();

		for (const es of FakeEventSource.instances) expect(captionOf(es)).toBeNull();
		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect('caption' in posted.external[0]).toBe(false);
	});
});

describe("play route — the show's own audio", () => {
	it('is asked for by the warms and both hand-offs, whatever the Settings default', async () => {
		rememberAudio(KITSU_ID, 'dub');
		const posted = fresh();
		useHandlers(posted);
		await mountPlaying();

		for (const es of FakeEventSource.instances) {
			expect(new URL(es.url).searchParams.get('mode')).toBe('dub');
		}
		await clickMenuItem(externalOpenLabel('mpv'));
		await until(() => posted.external.length === 1, 'the external-player request');
		expect(posted.external[0].mode).toBe('dub');

		await clickMenuItem(m.play_hamburger_syncplay_label());
		await until(() => posted.syncplay.length === 1, 'the Syncplay request');
		expect(posted.syncplay[0].mode).toBe('dub');
	});
});

// An episode of a dub show that has no dub plays in the subtitles, and
// its address says so (`audio=sub`). Handed to another player, it is
// the same play: the sub, in the copy remembered for the show, with the
// captions the sub plays picked.
for (const on of [false, true]) {
	describe(`play route — a play subtitled for want of a dub, handed off, with the switch ${on ? 'on' : 'off'}`, () => {
		type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
		let bridge: FlagsBridge['aniGui'] | null = null;
		beforeEach(() => {
			factsSeen(`subbed-handoff-${on}-before`);
			factsSeen(`subbed-handoff-${on}`);
			if (!on) return;
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		});
		afterEach(() => {
			if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
			bridge = null;
		});

		it('asks both players for the sub, the same copy, and the sub plays’ captions', async () => {
			rememberAudio(KITSU_ID, 'dub');
			applyChoice(KITSU_ID, 'standard');
			rememberCaption(KITSU_ID, 'sub', 'es-419');
			const posted = fresh();
			useHandlers(posted);
			setUrl(`/play/${KITSU_ID}`, {
				session: 'session-1',
				episode: '3',
				kind: 'mp4',
				audio: 'sub'
			});
			app = mount(PlayPage, { target });
			await until(() => moreButton() !== null, 'the More actions button under the player');

			await clickMenuItem(externalOpenLabel('mpv'));
			await until(() => posted.external.length === 1, 'the external-player request');
			await clickMenuItem(m.play_hamburger_syncplay_label());
			await until(() => posted.syncplay.length === 1, 'the Syncplay request');
			for (const sent of [posted.external[0], posted.syncplay[0]]) {
				expect(sent.mode).toBe('sub');
				expect(sent.episode).toBe('3');
				expect(sent.version).toBe('standard');
				expect(sent.caption).toBe('es-419');
			}
		});
	});
}
