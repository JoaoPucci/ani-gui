// Acceptance: the search box's live results keep a show any audio has,
// whatever the Settings audio.
//
// A viewer whose default is Dub used to lose every finished show kept
// with subtitles and no dub: dimmed "No video" with the video sources'
// switch on, left out with it off. Now a result is marked, or left out,
// only when what is kept says neither audio has it; and a show on air
// is never marked, as Home's rows never leave it out.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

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

import type { AvailabilityBatchResponse, Config, KitsuAnimeRef } from '../../src/lib/api';
import { errorAnswer } from '../answers';

let target: HTMLElement;
let layout: ReturnType<typeof mount> | null = null;

function launchedWith(on: boolean) {
	(window as unknown as { aniGui: unknown }).aniGui = {
		apiBase: API_BASE,
		account: { getToken: async () => ({ ok: false, kind: 'not_found' }) },
		flags: { video_sources: on }
	};
}

/** What is kept of each audio: subtitles for 7, a dub for 10, neither
 *  for 8 nor for 9, which is on air. */
const KEPT: Record<string, Record<string, boolean>> = {
	sub: { '7': true, '8': false, '9': false, '10': false },
	dub: { '7': false, '8': false, '9': false, '10': true }
};

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig('dub'))),
		http.post(`${API_BASE}/api/kitsu/search`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([
				{ ...kitsuRef('7', 'Subbed', 12), status: 'finished', start_date: '2001-01-01' },
				{ ...kitsuRef('8', 'Gone', 12), status: 'finished', start_date: '1997-01-01' },
				{ ...kitsuRef('9', 'Airing', 12), status: 'current', start_date: '2026-10-01' },
				{ ...kitsuRef('10', 'Dubbed', 12), status: 'finished', start_date: '2003-01-01' }
			])
		),
		http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
			const { kitsu_ids, mode } = (await request.json()) as { kitsu_ids: string[]; mode: string };
			return HttpResponse.json<AvailabilityBatchResponse>({
				cached: Object.fromEntries(
					kitsu_ids.filter((id) => id in KEPT[mode]).map((id) => [id, KEPT[mode][id]])
				),
				playable_episode_counts: {}
			});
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

const input = () =>
	target.querySelector(`input[aria-label="${m.app_search_aria_label()}"]`) as HTMLInputElement;
const hits = () =>
	Array.from(target.querySelectorAll<HTMLElement>('.topbar-hit')).map((hit) => ({
		title: hit.querySelector('.topbar-hit-title')?.textContent?.trim(),
		marked: hit.classList.contains('topbar-hit-no-video')
	}));

function open() {
	const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
	layout = mount(Layout, { target, props: { children } });
	input().focus();
	input().dispatchEvent(new FocusEvent('focus'));
	input().value = 'show';
	input().dispatchEvent(new Event('input', { bubbles: true }));
}

describe('the search box with the Settings audio dub', () => {
	it('marks only a finished show neither audio has, with the switch on', async () => {
		launchedWith(true);
		open();
		await vi.waitFor(
			() =>
				expect(hits()).toEqual([
					{ title: 'Subbed', marked: false },
					{ title: 'Gone', marked: true },
					{ title: 'Airing', marked: false },
					{ title: 'Dubbed', marked: false }
				]),
			{ timeout: 4000 }
		);
	});

	it('leaves out only a finished show neither audio has, with the switch off', async () => {
		launchedWith(false);
		open();
		await vi.waitFor(
			() => expect(hits().map((h) => h.title)).toEqual(['Subbed', 'Airing', 'Dubbed']),
			{ timeout: 4000 }
		);
		expect(hits().some((h) => h.marked)).toBe(false);
	});
});
