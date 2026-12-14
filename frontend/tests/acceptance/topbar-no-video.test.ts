// Acceptance: the search box's live results mark a show no source has,
// as the search page does.
//
// With the video sources' switch on, a typed name is a question about
// one show: a result whose show is kept as having no video stays in the
// list, dimmed, its line led by "No video". With the switch off the
// released list leaves it out.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, createRawSnippet } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setUrl } from './page-state.svelte';
import { kitsuRef } from './home-handlers';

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

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => errorAnswer(503)),
		http.post(`${API_BASE}/api/kitsu/search`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([
				{ ...kitsuRef('7', 'Plays', 12), status: 'finished', start_date: '2001-01-01' },
				{ ...kitsuRef('8', 'Gone', 12), status: 'finished', start_date: '1997-01-01' }
			])
		),
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({
				cached: { '7': true, '8': false },
				playable_episode_counts: {}
			})
		)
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
		meta: hit.querySelector('.topbar-hit-meta')?.textContent?.trim(),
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

describe('the search box, a show no source has', () => {
	it('stays in the live results, marked, with the switch on', async () => {
		launchedWith(true);
		open();
		await vi.waitFor(() => expect(hits().map((h) => h.title)).toEqual(['Plays', 'Gone']), {
			timeout: 4000
		});
		const [plays, gone] = hits();
		expect(gone.marked).toBe(true);
		expect(gone.meta?.startsWith(m.search_card_no_video())).toBe(true);
		expect(gone.meta).toContain('1997');
		expect(plays.marked).toBe(false);
		expect(plays.meta).not.toContain(m.search_card_no_video());
	});

	it('is left out with the switch off, as released', async () => {
		launchedWith(false);
		open();
		await vi.waitFor(() => expect(hits().map((h) => h.title)).toEqual(['Plays']), {
			timeout: 4000
		});
		expect(hits()[0].marked).toBe(false);
	});
});
