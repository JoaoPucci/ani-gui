// Acceptance: Home's rows keep a show any audio has, whatever the
// Settings audio.
//
// A viewer whose default is Dub used to lose, from every row, each
// finished show the source has with subtitles and no dub. Now a row
// leaves out only a finished show known to be missing in both audios,
// in either state of the video sources' switch; and it hands the warm
// each show with no verdict in the audio asked next: the subtitles, or
// the dub of a show whose subtitles are known to be missing.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';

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
import type { AvailabilityArgs, AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';

const finished = (id: string, title: string) => kitsuRef(id, title, 12);

/** The Top rated row, its ids under `p`: the renderer hands a show to
 *  the warm once a session, so each scenario's shows are its own. */
const topRated = (p: string): KitsuAnimeRef[] => [
	finished(`${p}1`, 'Subtitled Classic'),
	finished(`${p}2`, 'Dubbed Classic'),
	finished(`${p}3`, 'Gone Classic'),
	{ ...finished(`${p}4`, 'Airing Classic'), status: 'current' },
	finished(`${p}5`, 'Unknown Classic'),
	finished(`${p}6`, 'Subless Classic'),
	{ ...finished(`${p}7`, 'Subless Airing'), status: 'current' }
];

/** What is kept of each audio, under `p`. Show 5 has nothing kept;
 *  shows 6 and 7 only that their subtitles are missing. */
const kept = (p: string): Record<string, Record<string, boolean>> => ({
	sub: {
		[`${p}1`]: true,
		[`${p}2`]: false,
		[`${p}3`]: false,
		[`${p}4`]: false,
		[`${p}6`]: false,
		[`${p}7`]: false
	},
	dub: { [`${p}1`]: false, [`${p}2`]: true, [`${p}3`]: false, [`${p}4`]: false }
});

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	localStorage.clear();
});

function launchedWith(on: boolean) {
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: on } };
	onTestFinished(() => {
		(window as unknown as { aniGui?: unknown }).aniGui = undefined;
	});
}

/** Home's backend with a Dub default, recording what is handed to the
 *  warm, as `<show> <audio>`. */
function backend(p: string) {
	const warmed: string[] = [];
	const KEPT = kept(p);
	server.use(
		...homeHandlers({ mode: 'dub' }, [
			http.get(`${API_BASE}/api/kitsu/top-rated`, () =>
				HttpResponse.json<KitsuAnimeRef[]>(topRated(p))
			),
			http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
				const { kitsu_ids, mode } = (await request.json()) as {
					kitsu_ids: string[];
					mode: string;
				};
				return HttpResponse.json<AvailabilityBatchResponse>({
					cached: Object.fromEntries(
						kitsu_ids.filter((id) => id in KEPT[mode]).map((id) => [id, KEPT[mode][id]])
					),
					playable_episode_counts: {}
				});
			}),
			http.post(`${API_BASE}/api/availability/warm`, async ({ request }) => {
				const { items } = (await request.json()) as { items: AvailabilityArgs[] };
				for (const item of items) warmed.push(`${item.kitsu_id} ${item.mode}`);
				return new HttpResponse(null, { status: 202 });
			})
		])
	);
	return { warmed };
}

const screen = () => target.textContent ?? '';

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

for (const on of [true, false]) {
	describe(`Home with the Settings audio dub, switch ${on ? 'on' : 'off'}`, () => {
		it('keeps a show either audio has, leaving out only a finished one neither has', async () => {
			launchedWith(on);
			const p = on ? 'on-' : 'off-';
			const { warmed } = backend(p);
			app = mount(HomePage, { target });
			await until(() => screen().includes('Subtitled Classic'), 'Top rated');
			await until(() => warmed.length > 0, 'the warm');
			expect(screen()).toContain('Dubbed Classic');
			expect(screen()).toContain('Airing Classic');
			expect(screen()).toContain('Unknown Classic');
			expect(screen()).toContain('Subless Classic');
			expect(screen()).toContain('Subless Airing');
			expect(screen()).not.toContain('Gone Classic');
			// The subtitles of a show nothing is known of; the dub of a
			// finished one whose subtitles are known to be missing; nothing
			// of a show with a verdict, nor the dub of one on air, which
			// stays whatever its dub answers.
			expect(warmed.sort()).toEqual([`${p}5 sub`, `${p}6 dub`]);
		});
	});
}
