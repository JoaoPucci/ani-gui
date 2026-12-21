// Acceptance: a Continue click on Home whose settings read never
// answers lets the viewer go on.
//
// The click raises the loading overlay and disables every other card,
// then waits for the settings, which say the audio to play in. Nothing
// limited the wait: a read that never answered left the overlay up, and
// Home out of reach, for good.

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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryNumber,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

/** How long a click waits for its settings. */
const WAIT_MS = 5000;

class FakeEventSource {
	static urls: string[] = [];
	constructor(url: string) {
		FakeEventSource.urls.push(url);
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

const TITLE = 'Cowboy Bebop';
const OTHER = 'Trigun';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
/** What the page asked for, as `METHOD /path`. */
let asked: string[];
const noteAsk = ({ request }: { request: Request }) =>
	asked.push(`${request.method} ${new URL(request.url).pathname}`);

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	FakeEventSource.urls.length = 0;
	g.EventSource = FakeEventSource;
	asked = [];
	server.events.on('request:start', noteAsk);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	vi.useRealTimers();
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	server.events.removeListener('request:start', noteAsk);
	target.remove();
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

/** A read that answers once `open` is called. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => (open = resolve));
	return { open, opened };
}

function serve(settings: Promise<void>) {
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await settings;
			return HttpResponse.json<Config>(appConfig('dub'));
		}),
		http.get(`${API_BASE}/api/history`, () =>
			HttpResponse.json<HistoryEntry[]>([
				{ ep_no: '3', id: 'provider-1', title: TITLE },
				{ ep_no: '7', id: 'provider-2', title: OTHER }
			])
		),
		http.get(`${API_BASE}/api/history/:id/number`, ({ params }) =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: params.id === 'provider-1' ? '3' : '7' })
		),
		http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
			const { query } = (await request.json()) as { query: string };
			const ref = query.includes(OTHER) ? kitsuRef('2', OTHER, 26) : kitsuRef('1', TITLE, 26);
			return HttpResponse.json<KitsuAnimeRef[]>([{ ...ref, status: 'finished' }]);
		}),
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

const resumeButton = (title: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
		b.textContent?.includes(title)
	) ?? null;
/** The click's loading overlay. */
const busy = () => target.querySelector('[role="status"].backdrop') !== null;
/** The resume failure overlay. */
const failure = () => target.querySelector('[role="alertdialog"]');
const button = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
/** The plays asked for that are not a warm. */
const plays = () => FakeEventSource.urls.filter((u) => !u.includes('prefetch=1'));

/** From here, only {@link pass} and real time move the page's timers. */
const holdTimers = () =>
	vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });

describe('home — a Continue click whose settings never answer', () => {
	it('gives up after five seconds, says so, and a later click plays once they have', async () => {
		const settings = gate();
		serve(settings.opened);
		app = mount(HomePage, { target });
		await until(() => resumeButton(TITLE) !== null, 'the Continue card');
		await until(() => resumeButton(OTHER) !== null, 'the other Continue card');

		holdTimers();
		asked.length = 0;
		resumeButton(TITLE)!.click();
		await until(busy, 'the loading overlay');
		expect(resumeButton(OTHER)!.disabled).toBe(true);

		await vi.advanceTimersByTimeAsync(WAIT_MS);
		await until(() => !busy(), 'the loading overlay to close');
		expect(failure()?.textContent).toContain(m.home_error_resume_headline({ title: TITLE }));
		expect(failure()?.textContent).toContain(m.detail_ep_recheck_failed());
		expect(resumeButton(OTHER)!.disabled).toBe(false);
		// Nothing asked for, warmed or played on the way.
		expect(asked).toEqual([]);
		expect(FakeEventSource.urls).toEqual([]);

		// The settings answer late: the click that gave up stays so.
		settings.open();
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		expect(busy()).toBe(false);
		expect(plays()).toEqual([]);

		button(m.errors_dismiss_default_label())!.click();
		await until(() => failure() === null, 'the message dismissed');
		resumeButton(TITLE)!.click();
		await until(() => plays().length > 0, 'the play');
		expect(plays()[0]).toContain('mode=dub');
	});
});
