// Acceptance: the search box's live results in each state of the
// rollout switch. With it on, a finished show kept as not carried
// stays among the hits, carrying its verdict for the box to draw;
// with it off it is left out, as the released box leaves it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setUrl } from './page-state.svelte';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn(),
	replaceState: vi.fn()
}));

import Layout from '../../src/routes/+layout.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';
import { errorAnswer, kitsuRefAnswer } from '../answers';

let target: HTMLElement;
let layout: ReturnType<typeof mount> | null = null;
let checks = 0;

function launchedWith(on: boolean) {
	(window as unknown as { aniGui: unknown }).aniGui = {
		apiBase: API_BASE,
		flags: { video_sources: on },
		account: { getToken: async () => ({ ok: false, kind: 'not_found' }) }
	};
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	checks = 0;
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => errorAnswer(503)),
		http.post(`${API_BASE}/api/kitsu/search`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([
				kitsuRefAnswer({ id: '7', canonical_title: 'Gone Show', status: 'finished' }),
				kitsuRefAnswer({ id: '8', canonical_title: 'Kept Show', status: 'finished' })
			])
		),
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({
				cached: { '7': false },
				playable_episode_counts: {}
			})
		),
		http.post(`${API_BASE}/api/availability`, () => {
			checks += 1;
			return errorAnswer(503);
		})
	);
	setUrl('/');
	localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (layout) unmount(layout);
	layout = null;
	target.remove();
	localStorage.clear();
	(window as unknown as { aniGui?: unknown }).aniGui = undefined;
});

async function until(predicate: () => boolean, what: string, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const input = () =>
	target.querySelector(`input[aria-label="${m.app_search_aria_label()}"]`) as HTMLInputElement;

const hits = () =>
	Array.from(target.querySelectorAll<HTMLElement>('.topbar-hit')).map((hit) => ({
		title: hit.textContent?.includes('Gone Show') ? 'Gone Show' : 'Kept Show',
		verdict: hit.dataset.verdict
	}));

function search(q: string) {
	const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
	layout = mount(Layout, { target, props: { children } });
	input().focus();
	input().dispatchEvent(new FocusEvent('focus'));
	input().value = q;
	input().dispatchEvent(new Event('input', { bubbles: true }));
}

describe('topbar live results, a show kept as not carried', () => {
	it('stays among the hits, marked, in the video sources mode', async () => {
		launchedWith(true);
		search('show');
		await until(() => hits().length === 2, 'both hits');
		expect(hits()).toEqual([
			{ title: 'Gone Show', verdict: 'no' },
			{ title: 'Kept Show', verdict: undefined }
		]);
		// What is kept marks them; nothing is checked.
		expect(checks).toBe(0);
	});

	it('is left out with the switch off, as the released box leaves it', async () => {
		launchedWith(false);
		search('show');
		await until(() => hits().length > 0, 'the hits');
		expect(hits()).toEqual([{ title: 'Kept Show', verdict: undefined }]);
		expect(checks).toBe(0);
	});
});
