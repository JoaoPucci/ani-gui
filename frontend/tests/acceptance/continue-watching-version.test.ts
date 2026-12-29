// Acceptance: a Continue card plays the version remembered for its
// show.
//
// The choice is made on the show's detail page and kept per Kitsu id;
// a card that opens the show's episode from the home page skips that
// page, so it reads the choice itself and names it on the play and on
// the Continue Watching stamp. With nothing remembered it names none,
// which plays the backend's default: with the video sources' switch
// off, the released play's uncensored copy, and with it on, the copy
// the episode's number plays through the sources, the standard one.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { openPlayerAt } from './navigation';
import { homeHandlers, kitsuRef } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string | URL) => openPlayerAt(href)),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import HomePage from '../../src/routes/+page.svelte';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { applyChoice } from '../../src/lib/versions/version-choice';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { rememberCaption } from '../../src/lib/play/caption-choice';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';

import type { CreateSessionResponse, KitsuAnimeRef } from '../../src/lib/api';
import { sessionAnswer, wire } from '../answers';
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

const SHOW = "JoJo's Bizarre Adventure";

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	vi.mocked(goto).mockClear();
	__resetApiBaseForTests(API_BASE);
	server.use(
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
	);
	FakeEventSource.instances.length = 0;
	// A play the case before settled stays in the session cache, and a
	// card asking for the same key would reuse it.
	__resetPlayCacheForTests();
	window.localStorage.clear();
	g.EventSource = FakeEventSource;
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

const resumeButton = () =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ?? null;

function useRecordedShow(watched: Record<string, unknown>[], mode: 'sub' | 'dub' = 'sub') {
	server.use(
		...homeHandlers(
			{ history: [{ ep_no: '3', id: 'listing:jojo-2', title: SHOW, kitsu_id: '2' }], mode },
			[
				http.get(`${API_BASE}/api/kitsu/anime/2`, () =>
					HttpResponse.json<KitsuAnimeRef>(kitsuRef('2', SHOW, 26))
				),
				http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
					watched.push((await request.json()) as Record<string, unknown>);
					return new HttpResponse(null, { status: 204 });
				})
			]
		)
	);
}

/** Click the card, settle its play, and return the play's stream URL. */
async function clickCard(): Promise<URL> {
	await until(() => resumeButton() !== null, 'the resolved Continue card');
	resumeButton()!.click();
	await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
	const stream = FakeEventSource.instances[0];
	stream.dispatch(
		'done',
		wire<CreateSessionResponse>(
			sessionAnswer({
				session_id: 's-1',
				media_url: `${API_BASE}/s/s-1/file.mp4`,
				media_kind: 'mp4'
			})
		)
	);
	await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the play page');
	return new URL(stream.url);
}

describe('a Continue card and the versions of its show', () => {
	it('plays and stamps the version remembered for the show', async () => {
		applyChoice('2', 'standard');
		const watched: Record<string, unknown>[] = [];
		useRecordedShow(watched);
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.get('version')).toBe('standard');
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect(watched[0].version).toBe('standard');
	});

	it('names no version for Uncensored picked in a launch with the video sources switched on', async () => {
		// With the switch off a request naming none plays the uncensored
		// copy; naming it too would cache the same listing under a
		// second key.
		const w = window as unknown as { aniGui?: Record<string, unknown> };
		const bridge = w.aniGui;
		w.aniGui = { ...bridge, flags: { video_sources: true } };
		applyChoice('2', 'uncensored');
		w.aniGui = bridge;
		const watched: Record<string, unknown>[] = [];
		useRecordedShow(watched);
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.has('version')).toBe(false);
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect('version' in watched[0]).toBe(false);
	});

	it('names no version when none is remembered', async () => {
		const watched: Record<string, unknown>[] = [];
		useRecordedShow(watched);
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.has('version')).toBe(false);
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect('version' in watched[0]).toBe(false);
	});
});

describe('a Continue card and the versions of its show, with the video sources switched on', () => {
	// A card whose show was only guessed and a card that recorded its
	// show both play through the sources, where naming no version plays
	// the copy the episode's number plays. Either names the version
	// chosen for the show, so both play it.
	type Bridge = { aniGui?: Record<string, unknown> };
	let bridge: Record<string, unknown> | undefined;
	beforeEach(() => {
		const w = window as unknown as Bridge;
		bridge = w.aniGui;
		w.aniGui = { ...bridge, flags: { video_sources: true } };
	});
	afterEach(() => {
		(window as unknown as Bridge).aniGui = bridge;
	});

	it('a guessed card plays and stamps the Standard version chosen for the show', async () => {
		applyChoice('2', 'uncensored');
		applyChoice('2', 'standard');
		const watched: Record<string, unknown>[] = [];
		server.use(
			...homeHandlers({ history: [{ ep_no: '3', id: 'listing:jojo-2', title: SHOW }] }, [
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('2', SHOW, 26)])
				),
				http.get(`${API_BASE}/api/kitsu/anime/2`, () =>
					HttpResponse.json<KitsuAnimeRef>(kitsuRef('2', SHOW, 26))
				),
				http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
					watched.push((await request.json()) as Record<string, unknown>);
					return new HttpResponse(null, { status: 204 });
				})
			])
		);
		app = mount(HomePage, { target });

		const asked = await clickCard();
		expect(asked.searchParams.get('guess_row')).toBe('listing:jojo-2');
		expect(asked.searchParams.get('version')).toBe('standard');
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect(watched[0].version).toBe('standard');
	});

	it('a card plays the Uncensored version last picked in a launch with the switch off', async () => {
		const w = window as unknown as Bridge;
		const on = w.aniGui;
		w.aniGui = { ...bridge, flags: {} };
		applyChoice('2', 'standard');
		applyChoice('2', 'uncensored');
		w.aniGui = on;
		const watched: Record<string, unknown>[] = [];
		useRecordedShow(watched);
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.get('version')).toBe('uncensored');
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect(watched[0].version).toBe('uncensored');
	});

	it('a card a switch-off play recorded, with nothing chosen, plays Standard', async () => {
		// Standard is the default with the switch on, for a viewer who
		// never picked a version, though the plays before it, with the
		// switch off, were of the uncensored copy (docs/sources.md,
		// "A play").
		// The card names the show's Kitsu entry and no version, which
		// the sources play as the copy the episode's number plays: the
		// standard one (backend/src/offer/run_copies_test.rs).
		const watched: Record<string, unknown>[] = [];
		useRecordedShow(watched);
		app = mount(HomePage, { target });

		const asked = await clickCard();
		expect(asked.searchParams.get('kitsu_id')).toBe('2');
		expect(asked.searchParams.get('episode')).toBe('4');
		expect(asked.searchParams.has('guess_row')).toBe(false);
		expect(asked.searchParams.has('version')).toBe(false);
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect('version' in watched[0]).toBe(false);
	});

	it('a card that recorded its show plays the Uncensored version chosen for it', async () => {
		applyChoice('2', 'uncensored');
		const watched: Record<string, unknown>[] = [];
		useRecordedShow(watched);
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.get('version')).toBe('uncensored');
		await until(() => watched.length > 0, 'the Continue Watching stamp');
		expect(watched[0].version).toBe('uncensored');
	});
});

// A dub play starts with captions off unless the viewer turned them on
// in a dub play of the show: a card that plays the show in dub names
// that choice, which the backend orders the session's tracks by.
describe('a Continue card and the captions of a dub play', () => {
	it('names Off when nothing was picked in a dub play, whatever the sub plays picked', async () => {
		rememberAudio('2', 'dub');
		rememberCaption('2', 'sub', 'es-419');
		useRecordedShow([]);
		app = mount(HomePage, { target });

		const play = await clickCard();
		expect(play.searchParams.get('mode')).toBe('dub');
		expect(play.searchParams.get('caption')).toBe('off');
	});

	it('names the language turned on in a dub play of the show', async () => {
		rememberAudio('2', 'dub');
		rememberCaption('2', 'dub', 'es-419');
		useRecordedShow([]);
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.get('caption')).toBe('es-419');
	});
});

// The player keeps the show's audio a Continue click played in for the
// session, so a play page whose own read of the Settings fails does not
// fall back to Sub under a dub on screen: the click names it.
describe("a Continue card tells the player the show's audio it played in", () => {
	it('names the Settings default for a show with no audio of its own', async () => {
		useRecordedShow([], 'dub');
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.get('mode')).toBe('dub');
		const href = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
		expect(href.searchParams.get('show_audio')).toBe('dub');
	});

	it('names none when Home could not read the Settings, the show having no audio of its own', async () => {
		useRecordedShow([]);
		server.use(http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 })));
		app = mount(HomePage, { target });

		expect((await clickCard()).searchParams.get('mode')).toBe('sub');
		const href = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
		expect(href.searchParams.get('show_audio')).toBeNull();
	});

	it("names the show's own audio when Home could not read the Settings", async () => {
		rememberAudio('2', 'dub');
		useRecordedShow([]);
		server.use(http.get(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 500 })));
		app = mount(HomePage, { target });

		await clickCard();
		const href = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
		expect(href.searchParams.get('show_audio')).toBe('dub');
	});

	it("names the show's own audio over the Settings default", async () => {
		rememberAudio('2', 'sub');
		useRecordedShow([], 'dub');
		app = mount(HomePage, { target });

		await clickCard();
		const href = new URL(String(vi.mocked(goto).mock.calls.at(-1)?.[0]), 'http://x');
		expect(href.searchParams.get('show_audio')).toBe('sub');
	});
});
