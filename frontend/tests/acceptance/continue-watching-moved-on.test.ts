// Acceptance: a Continue click opens no player once the viewer moved on.
//
// A Continue click awaits its settings, its cap and its session, and
// then opens the player. The viewer can move on meanwhile — press
// Back, follow another link. A click that navigated anyway pulled
// them into the player from wherever they had gone, or over the
// navigation they had just started.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import {
	forgetNavigationListeners,
	landAt,
	landOnErrorAt,
	openPlayerAt,
	startNavigation,
	startQueryNavigation
} from './navigation';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// Every Continue click runs through the controller `makeStartResume`
// builds, and the click's promise settles only once the click has run
// to its end: navigated, shown its failure, or let go of the card.
// Recording each click's promise lets a case wait for the click to be
// over rather than for a fixed time.
const clicks = vi.hoisted(() => [] as Promise<void>[]);
vi.mock('$lib/history/start-resume', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/history/start-resume')>();
	const makeStartResume: typeof real.makeStartResume = (deps) => {
		const start = real.makeStartResume(deps);
		return (...args) => {
			const click = start(...args);
			clicks.push(click);
			return click;
		};
	};
	return { ...real, makeStartResume };
});
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string | URL) => openPlayerAt(href)),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import HomePage from '../../src/routes/+page.svelte';
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { errorAnswer } from '../answers';

import type {
	AniErrorPayload,
	AvailabilityBatchResponse,
	CreateSessionResponse,
	HistoryEntry,
	HistoryNumber,
	KitsuAnimeRef
} from '../../src/lib/api';
import { sessionAnswer, wire } from '../answers';
import { StepsBook } from '../../src/lib/availability/steps-book.svelte';
import { askSteps } from '../../src/lib/availability/steps-ask';

/** Whether the player's first question for `episode` is answered at
 *  once: what its opener asked is kept for the reader the player asks
 *  through. */
function answeredAtOnce(episode: number): boolean {
	// `drawAnswered` reads what is kept, asking nothing.
	return (
		new StepsBook(askSteps).drawAnswered('player', {
			cap: null,
			extras: [],
			playing: episode,
			kitsu_id: '1',
			mode: 'sub'
		}) !== undefined
	);
}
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

const SHOW = 'Cowboy Bebop';

let target: HTMLElement;
let numberHeld: Promise<void> | null = null;
let numberAsked = false;
let batchHeld: Promise<void> | null = null;
let batchAsked = false;
/** The watches recorded: each mark-watched the page sent. */
let marked = 0;
/** The episode each mark-watched named. */
let markedEpisodes: string[] = [];
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	markedEpisodes = [];
	vi.mocked(goto).mockClear();
	clicks.length = 0;
	forgetNavigationListeners();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	numberHeld = null;
	batchHeld = null;
	batchAsked = false;
	marked = 0;
	server.use(
		...homeHandlers({ history: [{ ep_no: '3', id: 'listing:cowboy-bebop-1', title: SHOW }] }, [
			// The cache the failure message is worded from: the other
			// audio's answer for the show.
			http.post(`${API_BASE}/api/availability/batch`, async () => {
				batchAsked = true;
				if (batchHeld) await batchHeld;
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: {},
					playable_episode_counts: {}
				});
			}),
			// A row read again waits while a scenario holds it: the click
			// reads its row before it asks for a session.
			http.get(`${API_BASE}/api/history/:id/number`, async () => {
				if (numberHeld) {
					numberAsked = true;
					await numberHeld;
				}
				return HttpResponse.json<HistoryNumber | null>({ ep_no: '3' });
			}),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
			),
			http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
				marked += 1;
				markedEpisodes.push(((await request.json()) as { episode: string }).episode);
				return new HttpResponse(null, { status: 204 });
			})
		])
	);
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

/** The last Continue click has run to its end, and what it rendered
 *  is flushed. A click that went on to ask for a session it is never
 *  handed does not end, so this times out rather than passing. */
async function clickOver() {
	await until(() => clicks.length > 0, 'a Continue click');
	let over = false;
	void Promise.allSettled([clicks[clicks.length - 1]]).then(() => (over = true));
	await until(() => over, 'the Continue click to run to its end');
	await tick();
}

/** Gives requests the page might still send time to reach the mock
 *  server, so a case that expects none can say so. */
async function settled() {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
}

const resumeButton = () =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ?? null;

/** The blocking overlay the page raises while a click works. */
const overlay = () => target.querySelector('[role="status"].backdrop');

/** Click the card and wait until only its session stands between it
 *  and the player. */
async function clickAndHoldTheSession(): Promise<FakeEventSource> {
	await until(() => resumeButton() !== null, 'the resolved Continue card');
	resumeButton()!.click();
	await until(() => FakeEventSource.instances.length > 0, 'the resume play stream');
	return FakeEventSource.instances[0];
}

const SESSION = wire<CreateSessionResponse>(
	sessionAnswer({
		session_id: 's-1',
		media_url: `${API_BASE}/s/s-1/file.mp4`,
		media_kind: 'mp4'
	})
);

describe('a Continue click whose session lands after the viewer moved on', () => {
	it('opens no player once the viewer has left home', async () => {
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		unmount(app);
		app = null;
		stream.dispatch('done', SESSION);
		await clickOver();

		expect(goto).not.toHaveBeenCalled();
		// Only a play whose player opened is recorded: the history stays
		// as it was.
		await settled();
		expect(marked).toBe(0);
	});

	it('opens no player over a navigation the viewer started meanwhile', async () => {
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		startNavigation();
		stream.dispatch('done', SESSION);
		await clickOver();

		expect(goto).not.toHaveBeenCalled();
		// Home is still on screen until that navigation lands; the card
		// it let go of takes a click again.
		expect(overlay()).toBeNull();
		await settled();
		expect(marked).toBe(0);
	});

	it('opens the player through a navigation that stays on home', async () => {
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		startQueryNavigation();
		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
	});

	it('opens the player while the viewer stays', async () => {
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
	});

	it('has where the player goes from the episode it opens on answered as it opens', async () => {
		// The player draws its Previous and Next buttons from that answer:
		// a player asking its first question then is answered at once, as
		// it always drew them at once. History at 21: Continue plays 22,
		// which no other case here plays, so no answer kept from another
		// case is the one found.
		server.use(
			http.get(`${API_BASE}/api/history`, () =>
				HttpResponse.json<HistoryEntry[]>([
					{ ep_no: '21', id: 'listing:cowboy-bebop-1', title: SHOW }
				])
			),
			http.get(`${API_BASE}/api/history/:id/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '21' })
			)
		);
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();
		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		const url = new URL(String(vi.mocked(goto).mock.calls[0][0]), 'http://app');
		const episode = Number(url.searchParams.get('episode'));
		expect(episode).toBe(22);
		await until(() => answeredAtOnce(episode), 'the answer for the player to be in');
	});
});

// A play is recorded only once its player opened: the resolve writes no
// history (`record_later`), and the page records the watch once the
// navigation to the player landed.
describe('a Continue click records its watch once the player opened', () => {
	it('asks the backend to write no history as the session resolves', async () => {
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();
		expect(new URL(stream.url, API_BASE).searchParams.get('record_later')).toBe('1');
	});

	it('records the watch once the navigation to the player landed', async () => {
		let land!: () => void;
		vi.mocked(goto).mockImplementationOnce(
			(href) =>
				new Promise<void>((r) => {
					land = () => {
						openPlayerAt(href);
						r();
					};
				})
		);
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
		land();
		await until(() => marked === 1, 'the watch recorded');
	});

	it('records nothing when a later navigation overtook the one to the player', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the page is somewhere else, and the player never opened.
		vi.mocked(goto).mockImplementationOnce(async () => landAt('/elsewhere'));
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
	});

	it('records nothing when the play page threw as it rendered', async () => {
		// The play page threw as it rendered. SvelteKit (2.59.1) leaves
		// that navigation unsettled; this stub settles it where a router
		// that did would: on the player's URL with no error page, and no
		// player opened.
		vi.mocked(goto).mockImplementationOnce(async (href) => landAt(href));
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
	});

	it('records nothing when the player route failed and its error page shows', async () => {
		// SvelteKit renders its error page at the player's URL when the
		// route fails: the navigation lands there, and no player opened.
		vi.mocked(goto).mockImplementationOnce(async (href) => landOnErrorAt(href));
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();

		stream.dispatch('done', SESSION);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
	});

	it('marks the watch under the tag a renumbered play landed on, as the session wrote it', async () => {
		// The backend keeps a play that landed on another tag under that
		// tag, written as the session names it; the mark reads the watch
		// back by it. Read back as a number ("9.5"), it would find no row.
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-1',
					media_url: `${API_BASE}/s/s-1/file.mp4`,
					media_kind: 'mp4',
					episode: '9.50'
				})
			)
		);
		await until(() => marked === 1, 'the watch recorded');
		expect(markedEpisodes).toEqual(['9.50']);
	});
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

// A navigation to the player that fails leaves nothing behind: no watch
// recorded, and Home drawn again shows the card as it was before the
// click, in either state of the video sources' switch.
for (const on of [false, true]) {
	describe(`a Continue click whose navigation to the player fails, with the switch ${on ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'];
		beforeEach(() => {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: on } };
		});
		afterEach(() => {
			(window as unknown as FlagsBridge).aniGui = bridge;
		});

		/** The Continue card once it has settled on what it shows. */
		const drawnCard = () => {
			const card = resumeButton();
			return card && card.getAttribute('aria-busy') !== 'true' ? card : null;
		};

		it('records nothing, lets the card go, and Home drawn again shows the card as before', async () => {
			vi.mocked(goto).mockRejectedValueOnce(new Error('navigation failed'));
			app = mount(HomePage, { target });
			await until(
				() => drawnCard()?.textContent?.includes('Episode 4') === true,
				'the card on its episode'
			);
			const before = drawnCard()!.textContent;
			const stream = await clickAndHoldTheSession();

			stream.dispatch('done', SESSION);
			await clickOver();

			expect(goto).toHaveBeenCalled();
			await settled();
			expect(marked).toBe(0);
			expect(overlay()).toBeNull();

			// Home drawn again from the same history.
			unmount(app);
			app = null;
			target.replaceChildren();
			app = mount(HomePage, { target });
			await until(() => drawnCard() !== null, 'the card drawn again');
			// The click marked the episode it plays (4) started before the
			// resolve, as every click does ($lib/history/start-resume). The
			// card's question reads the place of the episode last watched (3),
			// so it names 4 as before.
			expect(drawnCard()!.textContent).toBe(before);
			expect(marked).toBe(0);
		});
	});
}

// The click reads its row again before it asks for a session. A viewer
// who moved on during that read has abandoned the click before any
// play began: none is resolved, no watch is recorded or mirrored to
// their trackers, and no episode is marked started.
describe('a Continue click the viewer moved on from before its session was asked for', () => {
	async function clickAndHoldTheRow(): Promise<() => void> {
		let release!: () => void;
		numberHeld = new Promise<void>((r) => (release = r));
		numberAsked = false;
		await until(() => resumeButton() !== null, 'the resolved Continue card');
		resumeButton()!.click();
		await until(() => numberAsked, 'the click to read its row again');
		return release;
	}

	it('asks for no session once the viewer has left home', async () => {
		app = mount(HomePage, { target });
		const release = await clickAndHoldTheRow();

		unmount(app);
		app = null;
		release();
		await clickOver();

		expect(FakeEventSource.instances).toEqual([]);
		expect(window.localStorage.getItem('ani-gui.watch-positions')).toBeNull();
		expect(goto).not.toHaveBeenCalled();
	});

	it('asks for no session once a navigation started, and lets the card go', async () => {
		app = mount(HomePage, { target });
		const release = await clickAndHoldTheRow();

		startNavigation();
		release();
		await clickOver();

		expect(FakeEventSource.instances).toEqual([]);
		expect(goto).not.toHaveBeenCalled();
		expect(overlay()).toBeNull();
	});
});

// A failed resume is worded after a cache lookup, and the viewer can
// move on while it is out. The message is about a click they left
// behind, and showing it would cover the page they are going to.
describe('a Continue click that fails while the viewer moves on', () => {
	it('shows no failure once a navigation started while it was worded', async () => {
		let release!: () => void;
		batchHeld = new Promise<void>((r) => (release = r));
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await until(() => batchAsked, 'the failure to be worded from the cache');

		startNavigation();
		release();
		await clickOver();

		expect(target.textContent).not.toContain(m.play_play_failure_episode_unavailable());
		expect(overlay()).toBeNull();
	});

	it('shows the failure while the viewer stays', async () => {
		app = mount(HomePage, { target });
		const stream = await clickAndHoldTheSession();
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_episode_unavailable()),
			'the failure message'
		);
	});
});

describe('home — the questions about where its Continue cards go', () => {
	it('are asked no more once the page went', async () => {
		// Episode 17, which no other case here stands at: answers are
		// kept for the session, and a kept one is not asked again.
		let asked = 0;
		let firstAt: number | undefined;
		server.use(
			http.get(`${API_BASE}/api/history`, () =>
				HttpResponse.json<HistoryEntry[]>([
					{ ep_no: '17', id: 'listing:cowboy-bebop-1', title: SHOW }
				])
			),
			http.get(`${API_BASE}/api/history/:id/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '17' })
			),
			http.post(`${API_BASE}/api/availability/steps`, () => {
				asked += 1;
				firstAt ??= Date.now();
				return new HttpResponse(null, { status: 503 });
			})
		);
		app = mount(HomePage, { target });
		await until(() => asked > 0, 'the first question');
		unmount(app);
		app = null;
		const atLeave = asked;
		// Left while the second wait (1.25 s after the first failure) is
		// still running, so a question asked after it would be seen.
		expect(Date.now() - firstAt!).toBeLessThan(1250);
		// Past the first two waits before a question is asked again.
		await new Promise((r) => setTimeout(r, 1400));
		expect(asked).toBe(atLeave);
	});
});

for (const on of [false, true]) {
	describe(`a Continue click whose watch the history does not take, with the switch ${on ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'];
		beforeEach(() => {
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: on } };
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
		});
		afterEach(() => {
			(window as unknown as FlagsBridge).aniGui = bridge;
			for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
			vi.restoreAllMocks();
		});

		it('names the show and the episode it played in the notice', async () => {
			server.use(
				http.post(`${API_BASE}/api/play/mark-watched`, () =>
					errorAnswer(404, { kind: 'play_not_on_record', key: 'error.play.not_on_record' })
				)
			);
			app = mount(HomePage, { target });
			const stream = await clickAndHoldTheSession();
			stream.dispatch('done', SESSION);
			await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
			await until(
				() =>
					toastStore.items.some(
						(t) => t.message === m.play_watch_failed({ episode: 4, title: SHOW })
					),
				'the not-saved notice'
			);
		});
	});
}
