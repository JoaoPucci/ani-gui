// Acceptance: a failed search whose wording throws still shows its
// failure state.
//
// The search runner hands a failed search to the page, which words it
// there. A throw while wording left the page without its failure state,
// and rejected out of a search nobody holds the promise of. The case
// breaks the wording once and asks that the failure state shows, in
// plain words, the throw is logged once, and nothing escapes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { navigating, page, setQuery } from './page-state.svelte';
import { appConfig } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	},
	get navigating() {
		return navigating;
	}
}));
const broken = vi.hoisted(() => ({ wording: null as Error | null }));
vi.mock('$lib/play/error-copy', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/error-copy')>();
	return {
		...real,
		describeError: (...a: Parameters<typeof real.describeError>) => {
			const thrown = broken.wording;
			broken.wording = null;
			if (thrown) throw thrown;
			return real.describeError(...a);
		}
	};
});

import SearchPage from '../../src/routes/search/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { Config, KitsuAnimeRef } from '../../src/lib/api';
import { errorAnswer } from '../answers';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.wording = null;
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/kitsu/search/page`, () =>
			errorAnswer(502, { kind: 'parse_failed', key: 'error.scraper.parse_failed' })
		)
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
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

describe('/search — a failed search whose wording throws', () => {
	it('shows the failure state in plain words, logged once, escaping nowhere', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			const thrown = new Error('the wording threw');
			broken.wording = thrown;
			setQuery('cowboy');
			app = mount(SearchPage, { target });
			await until(() => target.querySelector('[role="alert"]') !== null, 'the failure state');
			const alert = target.querySelector('[role="alert"]')!;
			expect(alert.querySelector('.state-headline')?.textContent?.trim()).toBe(
				m.search_error_headline()
			);
			expect(alert.querySelector('.state-detail')?.textContent?.trim()).toBe(
				m.errors_reason_generic()
			);
			await new Promise((r) => setTimeout(r, 50));
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', note);
		}
	});
});
