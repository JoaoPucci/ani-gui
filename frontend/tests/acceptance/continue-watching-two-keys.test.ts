// Acceptance: one show in the history under both kinds of key draws
// one Continue card, on the episode after the row watched last.
//
// A released version recorded a play under the provider's show key; a
// play in the video sources records it under the Kitsu entry
// (`kitsu:<id>`, backend/src/history/neutral.rs). A viewer who watched
// with the switch on and then off again, or the other way round, has
// one row of each for the same show. The provider row is matched to
// Kitsu 1 by the stored mapping, the Kitsu row names entry 1 itself, and
// Home settles the two by the later watch ($lib/history/dedupe): one
// card, whichever row is the newer, in either state of the switch.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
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

import type { HistoryEntry, KitsuAnimeRef } from '../../src/lib/api';

const TITLE = 'Cowboy Bebop';
/** The row a released version wrote, under the provider's key. */
const SLUG_ROW: HistoryEntry = { ep_no: '3', id: 'provider-bebop', title: TITLE };
/** The row a play in the video sources wrote, under the Kitsu entry. */
const KITSU_ROW: HistoryEntry = { ep_no: '7', id: 'kitsu:1', title: TITLE, kitsu_id: '1' };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

/** The cards of the Continue row, a placeholder included. */
const cells = () => Array.from(target.querySelectorAll('.resume-cell'));
/** The card's episode line, once it names one. */
const named = (episode: number) =>
	cells().some((c) => (c.textContent ?? '').includes(m.home_resume_episode_label({ episode })));

/** Home over the two rows, `newer` watched last by the stamps, listed
 *  in the order `listed` names: the newer first, or the older. */
function mountHome(newer: HistoryEntry, listed: 'newer first' | 'older first') {
	const older = newer === SLUG_ROW ? KITSU_ROW : SLUG_ROW;
	const mappings: string[] = [];
	server.use(
		...homeHandlers({ history: listed === 'newer first' ? [newer, older] : [older, newer] }, [
			http.get(`${API_BASE}/api/watched-at`, () =>
				HttpResponse.json<Record<string, number>>({
					[newer.id]: 1_700_000_200,
					[older.id]: 1_700_000_100
				})
			),
			// A play stored the provider row's mapping.
			http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId/played`, ({ params }) =>
				HttpResponse.json<string | null>(params.showId === SLUG_ROW.id ? '1' : null)
			),
			http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, ({ params }) => {
				mappings.push(String(params.showId));
				return HttpResponse.json<string | null>(params.showId === SLUG_ROW.id ? '1' : null);
			}),
			http.get(`${API_BASE}/api/kitsu/anime/1`, () =>
				HttpResponse.json<KitsuAnimeRef>(kitsuRef('1', TITLE, 26))
			)
		])
	);
	app = mount(HomePage, { target });
	return { mappings };
}

for (const sourcesOn of [false, true]) {
	describe(`Continue Watching over a provider row and a Kitsu row of one show, with the switch ${sourcesOn ? 'on' : 'off'}`, () => {
		let bridge: FlagsBridge['aniGui'] | null = null;
		beforeEach(() => {
			if (!sourcesOn) return;
			const w = window as unknown as FlagsBridge;
			bridge = w.aniGui;
			w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		});
		afterEach(() => {
			if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
			bridge = null;
		});

		// Listed older first too: the stamps decide, not the order the
		// rows come in.
		for (const [what, newer, next] of [
			['the Kitsu row', KITSU_ROW, 8],
			['the provider row', SLUG_ROW, 4]
		] as const) {
			for (const listed of ['newer first', 'older first'] as const) {
				it(`draws one card, on the episode after ${what}, watched last, listed ${listed}`, async () => {
					const { mappings } = mountHome(newer, listed);
					await until(() => named(next), `the card to name episode ${next}`);
					// The provider row was matched, so both rows are the one show.
					expect(mappings).toContain(SLUG_ROW.id);
					await until(() => cells().length === 1, 'the two rows to draw as one card');
					expect(named(next)).toBe(true);
					const other = next === 8 ? 4 : 8;
					expect(named(other)).toBe(false);
				});
			}
		}
	});
}
