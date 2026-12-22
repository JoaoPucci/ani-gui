// Acceptance: a watch history that cannot be read, with the video
// sources on.
//
// Home shows the note with a Try again where Continue watching would
// be (home-history-unreadable). With the sources on, a card can be held
// ("Can't be played right now") and checks its show again on a click,
// busy meanwhile. A history that could not be read leaves nothing of
// that busy: no card is drawn while the note shows, and once a Try
// again brings the row, its held card takes a click as on any visit.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import { errorAnswer } from '../answers';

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
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type { AvailabilityBatchResponse, HistoryEntry, KitsuAnimeRef } from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';

const SHOW = 'Cowboy Bebop';
const ROW = { ep_no: '4', id: 'row-1', title: SHOW } as HistoryEntry;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	(window as unknown as FlagsBridge).aniGui = { flags: { video_sources: true } };
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	window.localStorage.clear();
	(window as unknown as FlagsBridge).aniGui = undefined;
});

/** The sources' offer: 1–4 play, 5 held back, 6–10 play past it. */
const HELD: ShowOffer = {
	available: true,
	episode_count: 4,
	extra_episodes: [],
	known_upto: 10,
	also_playable: [{ from: 6, to: 10 }],
	withheld: [{ from: 5, to: 5, reason: 'not_hosted_yet' }],
	joined: [],
	pending: false,
	revision: 'r4'
};

const card = () => target.querySelector<HTMLButtonElement>('button.resume-card');
const text = () => card()?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const held = () =>
	card()?.classList.contains('resume-card-held') === true && text().includes(m.home_card_held());
const checking = () => text().includes(m.home_card_held_checking());
/** Anything in Continue watching that reads as busy. */
const busyInRow = () =>
	Array.from(target.querySelectorAll('#continue-watching-row [aria-busy="true"]'));
const buttonNamed = (name: string) =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(name));

describe('a watch history that cannot be read, with the video sources on', () => {
	it('draws no card while the note shows, and the held card a Try again brings takes a click', async () => {
		let readable = false;
		let checkedAgain = 0;
		server.use(
			...homeHandlers({ history: [ROW], mode: 'sub' }, [
				http.get(`${API_BASE}/api/history`, () =>
					readable
						? HttpResponse.json<HistoryEntry[]>([ROW])
						: errorAnswer(500, { key: 'error.io.generic', kind: 'io' })
				),
				http.post(`${API_BASE}/api/availability/batch`, () =>
					HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
				),
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 10)])
				),
				http.post(`${API_BASE}/api/availability`, async ({ request }) => {
					const body = (await request.json()) as { bypass_cache?: boolean };
					if (body.bypass_cache === true) checkedAgain += 1;
					return HttpResponse.json<ShowOffer>(HELD);
				})
			])
		);
		app = mount(HomePage, { target });

		await vi.waitFor(() => expect(target.textContent).toContain(m.home_strip_continue_failed()), {
			timeout: 8000
		});
		expect(card()).toBeNull();
		expect(busyInRow()).toEqual([]);

		readable = true;
		buttonNamed(m.home_strip_continue_retry())!.click();
		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		expect(target.textContent).not.toContain(m.home_strip_continue_failed());
		expect(checking()).toBe(false);
		expect(busyInRow()).toEqual([]);
		// What the Try again came to is said from a status line of its
		// own: the watch-later list's stays the only one of its kind,
		// beside the held card's.
		expect(target.querySelectorAll('.wl-announce')).toHaveLength(1);
		expect(
			Array.from(target.querySelectorAll('[role="status"]')).filter(
				(n) => n.textContent === m.home_strip_continue_loaded()
			)
		).toHaveLength(1);

		// The held card is no busier than on any visit: a click checks
		// its show again, and the check's answer lets it go.
		card()!.click();
		await vi.waitFor(() => expect(checkedAgain).toBe(1), { timeout: 5000 });
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.home_card_held_still({ title: SHOW })
				),
			{ timeout: 5000 }
		);
		expect(checking()).toBe(false);
		expect(busyInRow()).toEqual([]);
	});
});
