// Acceptance: a throw inside a launch in another player settles the
// launch.
//
// "Open in …" and Syncplay stop the embedded video and launch the
// episode elsewhere, started without anyone holding the promise. A
// failed launch is worded with the other audio's answer, which waits
// on a cache lookup. That lookup throwing rejected the launch with
// nothing shown: the video stopped, no other player opened, and no
// word of why.
//
// Each case fails the launch with its lookup broken, and asks that the
// launch's own failure shows, the throw is logged once and nothing
// escapes.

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

// The step each case breaks, armed by the case and consumed once.
const broken = vi.hoisted(() => ({ lookup: null as Error | null }));
vi.mock('$lib/play/other-audio', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/other-audio')>();
	return {
		...real,
		otherAudioForFailure: (...args: Parameters<typeof real.otherAudioForFailure>) => {
			const thrown = broken.lookup;
			broken.lookup = null;
			return thrown ? Promise.reject(thrown) : real.otherAudioForFailure(...args);
		}
	};
});

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { externalOpenLabel } from '../../src/lib/play/external-label';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	broken.lookup = null;
	escaped = [];
	process.on('unhandledRejection', note);
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

type Handoff = 'external' | 'syncplay';

function serve() {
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
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		// Both launches resolve the episode first; the source is down.
		...(['external', 'syncplay'] as Handoff[]).map((h) =>
			http.post(`${API_BASE}/api/play/${h}`, () =>
				errorAnswer(503, { kind: 'upstream', status: 503, key: 'error.network.upstream' })
			)
		)
	);
}

const moreButton = () =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`);
const menuItem = (label: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
		(b.textContent ?? '').includes(label)
	);
const failure = () => target.querySelector('[role="alertdialog"]');

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('play — a throw in a launch in another player nobody holds', () => {
	const launches: [Handoff, () => string, () => string][] = [
		[
			'external',
			() => externalOpenLabel('mpv'),
			() => m.play_error_external_headline({ episode: '3' })
		],
		[
			'syncplay',
			() => m.play_hamburger_syncplay_label(),
			() => m.play_error_syncplay_headline({ episode: '3' })
		]
	];
	for (const [handoff, label, headline] of launches) {
		it(`${handoff}: shows the launch's own failure when its lookup throws`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			serve();
			setUrl(`/play/${KITSU_ID}`, { session: 'session-handoff', episode: '3', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => moreButton() !== null, 'the More actions button under the player');
			moreButton()!.click();
			await until(() => menuItem(label()) !== undefined, `the "${label()}" menu item`);

			const thrown = new Error('the other audio cannot be looked up');
			broken.lookup = thrown;
			menuItem(label())!.click();

			await until(() => failure() !== null, 'the launch failure overlay');
			expect(failure()?.textContent).toContain(headline());
			expect(failure()?.textContent).toContain(m.play_play_failure_source_down());
			await new Promise((r) => setTimeout(r, 50));
			expect(escaped).toEqual([]);
			expect(logsOf(logged, thrown)).toHaveLength(1);
		});
	}
});
