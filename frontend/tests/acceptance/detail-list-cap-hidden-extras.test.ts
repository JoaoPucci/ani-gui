// Acceptance: the list editor's episode cap while extras cannot play.
//
// Episodes the provider lists past the route's count hide from the
// grid while hianime is down; they are still episodes the user may have
// watched and the tracker counts. The editor's stepper keeps the
// provider's count as its cap, so a tracker at 13 of a show Kitsu
// counts 12 and hianime lists 14 can still step to 14.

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
import { readExtrasReach } from '../../src/lib/availability/extras-reach.svelte';

import type {
	AvailabilityResponse,
	Config,
	ExtrasView,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { EntryView } from '../../src/lib/account/types';
import { availabilityAnswer } from '../answers';

const SHOW = '50497';

let target: HTMLElement;
let detail: ReturnType<typeof mount> | null = null;
let extrasAsked = 0;
let availabilityAnswered = 0;

beforeEach(async () => {
	__resetApiBaseForTests(API_BASE);
	await readExtrasReach(async () => ({ unreachable: false }));
	setParams({ id: SHOW });
	accountStore.setConnected('anilist', {
		access_token: 'test-bearer',
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'user-1',
		username: 'tester',
		avatar_url: null
	});
	extrasAsked = 0;
	availabilityAnswered = 0;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	if (detail) unmount(detail);
	detail = null;
	target.remove();
	accountStore.setDisconnected('anilist');
	await readExtrasReach(async () => ({ unreachable: false }));
});

async function until(predicate: () => boolean, what: string, timeoutMs = 10_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const trigger = () => target.querySelector('.le-trigger') as HTMLButtonElement | null;
const increment = () =>
	target.querySelector(
		`button[aria-label="${m.detail_list_episode_increment()}"]`
	) as HTMLButtonElement | null;

function useShow() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(SHOW, 'The Show', 12),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () => {
			availabilityAnswered += 1;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 14,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.get(`${API_BASE}/api/extras`, () => {
			extrasAsked += 1;
			return HttpResponse.json<ExtrasView>({ unreachable: true });
		}),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.get(`${API_BASE}/api/account/entry/anilist`, () =>
			HttpResponse.json<EntryView | null>({ status: 'watching', progress: 13 })
		)
	);
}

describe('the list editor while extras cannot play', () => {
	it("keeps the provider's count as the stepper's cap", async () => {
		useShow();
		detail = mount(DetailPage, { target });
		await until(() => extrasAsked > 0 && availabilityAnswered > 0, 'the answers');
		await until(() => trigger() !== null && !trigger()!.disabled, 'the list control');
		await new Promise((r) => setTimeout(r, 100));
		trigger()!.click();
		await until(() => increment() !== null, 'the stepper');
		expect(increment()!.disabled).toBe(false);
	});
});
