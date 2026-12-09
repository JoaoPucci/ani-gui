// A show's page while it reads whether the show streams: the button
// row holds the buttons it will hold, drawn as placeholders, and the
// list editor beside them stays a live control.
//
// The placeholder sets the buttons' own words so it wraps where they
// will (electron/e2e/placeholders-land-in-place.spec.ts measures that).
// The placeholders are hidden from screen readers, and what a screen
// reader is told instead is that the buttons are still coming: the
// placeholders sit in a group marked busy. The list editor shares the
// row while it waits, as it does after, and is no less usable for it,
// so the busy group holds the placeholders and never the editor. The
// signal is the same signed in or not.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';
import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import type {
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { EntryView } from '../../src/lib/account/types';
import { availabilityAnswer } from '../answers';

const SHOW = '50497';

let target: HTMLElement;
let detail: ReturnType<typeof mount> | null = null;
let release: () => void = () => {};

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setParams({ id: SHOW });
	accountStore.setConnected('anilist', {
		access_token: 'test-bearer',
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'user-1',
		username: 'tester',
		avatar_url: null
	});
	target = document.createElement('div');
	document.body.appendChild(target);
	const held = new Promise<void>((r) => (release = r));
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
			HttpResponse.json<KitsuAnimeRef>(kitsuRef(String(params.id), `Show ${params.id}`, 12))
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async () => {
			await held;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/account/entry/anilist`, () =>
			HttpResponse.json<EntryView | null>({ status: 'watching', progress: 3 })
		)
	);
});

afterEach(() => {
	release();
	if (detail) unmount(detail);
	detail = null;
	target.remove();
	accountStore.setDisconnected('anilist');
});

async function until(predicate: () => boolean, what: string, timeoutMs = 10_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const trigger = () => target.querySelector('.le-trigger') as HTMLElement | null;
const placeholders = () => [...target.querySelectorAll('.actions .action-skel')];

/** The busy group a placeholder sits in, if any. */
const busyAround = (el: Element) => el.closest('[aria-busy="true"]');

/** The row says it is waiting on its buttons: every placeholder is in
 *  one busy group, named so a screen reader has something to say,
 *  which holds nothing but placeholders. */
function expectBusyPlaceholders() {
	const all = placeholders();
	expect(all.length).toBe(2);
	const group = busyAround(all[0]);
	expect(group, 'the placeholders sit in a busy group').not.toBeNull();
	expect(all.every((p) => busyAround(p) === group)).toBe(true);
	expect(group!.getAttribute('role')).toBe('group');
	expect(group!.getAttribute('aria-label')).toBe(m.detail_actions_loading_aria_label());
	expect(group!.closest('.actions'), 'the group is inside the row').not.toBeNull();
	expect([...group!.children].every((c) => c.classList.contains('action-skel'))).toBe(true);
}

/** Landed: nothing in the row is busy. */
function expectNothingBusy() {
	const row = target.querySelector('.actions')!;
	expect(row.closest('[aria-busy="true"]')).toBeNull();
	expect(row.querySelector('[aria-busy="true"]')).toBeNull();
}

describe("a show's buttons, while it reads whether the show streams", () => {
	it('hold their own words, hidden from screen readers, in a busy group that leaves the list editor out', async () => {
		detail = mount(DetailPage, { target });
		await until(() => trigger() !== null && placeholders().length > 0, 'the row while it waits');

		const [play, download] = placeholders();
		expect(play.textContent).toContain(m.detail_play_button_episode_one());
		expect(download.textContent).toContain(m.detail_download_button());
		for (const p of placeholders()) {
			expect(p.getAttribute('aria-hidden')).toBe('true');
			expect(p.querySelector('button, a, [tabindex]')).toBeNull();
		}
		expectBusyPlaceholders();
		expect(trigger()!.closest('[aria-busy="true"]')).toBeNull();

		release();
		await until(() => target.querySelector('.actions button.btn') !== null, 'the buttons');
		expect(placeholders()).toEqual([]);
		expectNothingBusy();
	});

	it('say the same signed out, where the row holds nothing else', async () => {
		accountStore.setDisconnected('anilist');
		detail = mount(DetailPage, { target });
		await until(() => placeholders().length > 0, 'the row while it waits');
		expect(trigger()).toBeNull();
		expectBusyPlaceholders();

		release();
		await until(() => target.querySelector('.actions button.btn') !== null, 'the buttons');
		expect(placeholders()).toEqual([]);
		expectNothingBusy();
	});
});
