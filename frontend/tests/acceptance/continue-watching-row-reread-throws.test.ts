// Acceptance: a Continue row read again after its match is known, whose
// read throws, is logged once and escapes nowhere.
//
// Home reads a row again once its match is known, and again once the
// probe paid for its listing, and holds no promise of either read. A
// step of the read that throws was a rejection nobody handled; the card
// keeps what it has.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
// The read breaks once, at its first step.
const broken = vi.hoisted(() => ({ thrown: null as Error | null, reads: 0 }));
vi.mock('$lib/history/row-number', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/history/row-number')>();
	const refreshedRows: typeof real.refreshedRows = (...args) => {
		broken.reads += 1;
		const thrown = broken.thrown;
		broken.thrown = null;
		return thrown ? Promise.reject(thrown) : real.refreshedRows(...args);
	};
	return { ...real, refreshedRows };
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type { KitsuAnimeRef } from '../../src/lib/api';
const ROW = {
	ep_no: '1',
	id: 'listing:seitokai-10497',
	title: 'Seitokai ni mo Ana wa Aru!',
	kitsu_id: '49877'
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.thrown = null;
	broken.reads = 0;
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

describe('a Continue row whose read again throws', () => {
	it('is logged once, escapes nowhere, and the card stays', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			const thrown = new Error('the read threw');
			broken.thrown = thrown;
			server.use(
				...homeHandlers({ history: [ROW] }, [
					http.get(`${API_BASE}/api/kitsu/anime/49877`, () =>
						HttpResponse.json<KitsuAnimeRef>(kitsuRef('49877', 'Seitokai ni mo Ana wa Aru!', 12))
					)
				])
			);
			app = mount(HomePage, { target });

			await until(() => broken.reads > 0, 'the row read again');
			await until(
				() =>
					Array.from(target.querySelectorAll('button')).some((b) =>
						b.textContent?.includes('Seitokai ni mo Ana wa Aru!')
					),
				'the card'
			);
			await new Promise((r) => setTimeout(r, 50));
			expect(escaped).toEqual([]);
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		} finally {
			process.off('unhandledRejection', note);
		}
	});
});
