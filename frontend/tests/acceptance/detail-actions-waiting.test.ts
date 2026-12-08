// A show's page while it reads whether the show streams: the button
// row holds the buttons it will hold, drawn as placeholders, and the
// list editor beside them stays a live control.
//
// The placeholder sets the buttons' own words so it wraps where they
// will (electron/e2e/placeholders-land-in-place.spec.ts measures that).
// The list editor shares the row while it waits, as it does after, and
// is no less usable for it, so a screen reader must not be told to hold
// the row's contents back: with the editor there, nothing in the row is
// marked busy (the placeholders are hidden from screen readers).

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

describe("a show's buttons, while it reads whether the show streams", () => {
	it('hold their own words, hidden from screen readers, beside a list editor nothing marks busy', async () => {
		detail = mount(DetailPage, { target });
		await until(() => trigger() !== null && placeholders().length > 0, 'the row while it waits');

		const [play, download] = placeholders();
		expect(play.textContent).toContain(m.detail_play_button_episode_one());
		expect(download.textContent).toContain(m.detail_download_button());
		for (const p of placeholders()) {
			expect(p.getAttribute('aria-hidden')).toBe('true');
			expect(p.querySelector('button, a, [tabindex]')).toBeNull();
		}
		expect(trigger()!.closest('[aria-busy="true"]')).toBeNull();

		release();
		await until(() => target.querySelector('.actions button.btn') !== null, 'the buttons');
		expect(placeholders()).toEqual([]);
		expect(trigger()!.closest('[aria-busy="true"]')).toBeNull();
	});
});
