// Acceptance: a throw inside a Continue click on Home settles the
// click.
//
// The card's click starts the resume without holding its promise. The
// click raises the loading overlay and disables every other card
// first, then waits on the settings, the cap, the row and the airing
// before its play's own try begins. A step there that threw left the
// overlay up and every card disabled for good. A failure whose wording
// threw (it waits on a cache lookup) rejected with nothing shown.
//
// Each case breaks one step and asks that the overlay goes, the resume
// failure shows, the throw is logged once and nothing escapes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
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

// The step each case breaks, armed by the case and consumed once.
const broken = vi.hoisted(() => ({
	settings: null as Error | null,
	wording: null as Error | null
}));
vi.mock('$lib/history/resume-settings', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/history/resume-settings')>();
	return {
		...real,
		resolveResumeSettings: (...args: Parameters<typeof real.resolveResumeSettings>) => {
			const thrown = broken.settings;
			broken.settings = null;
			return thrown ? Promise.reject(thrown) : real.resolveResumeSettings(...args);
		}
	};
});
vi.mock('$lib/play/other-audio', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/other-audio')>();
	return {
		...real,
		describePlayFailureFromCache: (
			...args: Parameters<typeof real.describePlayFailureFromCache>
		) =>
			broken.wording ? Promise.reject(broken.wording) : real.describePlayFailureFromCache(...args)
	};
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AniErrorPayload,
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryNumber,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, wire } from '../answers';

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

const TITLE = 'Cowboy Bebop';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	broken.settings = null;
	broken.wording = null;
	escaped = [];
	process.on('unhandledRejection', note);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	process.off('unhandledRejection', note);
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const UPSTREAM_503 = wire<AniErrorPayload>({
	kind: 'upstream',
	status: 503,
	key: 'error.network.upstream'
});

function serve() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/history`, () =>
			HttpResponse.json<HistoryEntry[]>([{ ep_no: '3', id: 'provider-1', title: TITLE }])
		),
		http.get(`${API_BASE}/api/history/provider-1/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: '3' })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([{ ...kitsuRef('1', TITLE, 26), status: 'finished' }])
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
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({})),
		http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, () =>
			HttpResponse.json<string | null>(null)
		),
		http.get(`${API_BASE}/api/title-match`, () => HttpResponse.json<string | null>(null)),
		http.put(`${API_BASE}/api/title-match`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([]))
	);
}

const resumeButton = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
		b.textContent?.includes(TITLE)
	) ?? null;
/** The click's loading overlay. */
const busy = () => target.querySelector('[role="status"].backdrop') !== null;
/** The resume failure overlay. */
const failure = () => target.querySelector('[role="alertdialog"]');

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('home — a throw in a Continue click nobody holds', () => {
	it('lets the overlay go and says the resume failed when the settings cannot be read', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the resolved Continue card');

		const thrown = new Error('the settings cannot be read');
		broken.settings = thrown;
		resumeButton()!.click();

		await until(() => failure() !== null, 'the resume failure overlay');
		expect(failure()?.textContent).toContain(m.home_error_resume_headline({ title: TITLE }));
		await until(() => !busy(), 'the click let go');
		await new Promise((r) => setTimeout(r, 50));
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it("shows the play's own failure when wording it with the other audio throws", async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the resolved Continue card');

		const thrown = new Error('the wording cannot be looked up');
		broken.wording = thrown;
		const streamsBefore = FakeEventSource.instances.length;
		resumeButton()!.click();
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the resume resolve stream'
		);
		FakeEventSource.instances[FakeEventSource.instances.length - 1].dispatch('error', UPSTREAM_503);

		await until(() => failure() !== null, 'the resume failure overlay');
		// The play's own error, worded without the other audio's answer:
		// the source is down.
		expect(failure()?.textContent).toContain(m.play_play_failure_source_down());
		await until(() => !busy(), 'the click let go');
		await new Promise((r) => setTimeout(r, 50));
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});
