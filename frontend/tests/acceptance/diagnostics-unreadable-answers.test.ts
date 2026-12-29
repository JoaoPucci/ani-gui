// Acceptance: the Debug page shows each of its panels as it shows a
// failed read when the backend answers with something it never sends,
// and throws nothing.
//
// The e2e suite's catch-all stub answers every route it does not name
// with a body of null. The page kept that as the tips list, the flag
// overrides and the hero walk, and read their fields out of it: the
// errors went uncaught. A half-formed answer (a list with a hole in
// it, a walk without its steps, a history row without its id) is no
// more readable, and neither is a tip, flag or step without the key
// its list is keyed by: Svelte throws on a repeated key.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { afterRead, watchPageFetches } from './page-fetches';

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

import DiagnosticsPage from '../../src/routes/diagnostics/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { __resetOnboardingForTests } from '../../src/lib/onboarding/tips.svelte';
import type { AppInfo, HistoryEntry } from '../../src/lib/api';
import { appInfoAnswer, malformedAnswer } from '../answers';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	fetches = watchPageFetches();
	__resetOnboardingForTests();
	server.use(
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.18.1',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: API_BASE,
					removed_legacy_paths: []
				})
			)
		),
		http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([]))
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 3000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}

const text = () => target.textContent ?? '';
/** How many times the page read the overrides: no panel shows while
 *  the read is out as well, so absence counts only once it has landed. */
let flagReads = 0;
/** How many times the page read app info and the history list. */
let refreshReads = 0;
const flagSection = () => target.querySelector('[data-testid="flag-overrides"]');

/** Mount the page with each panel's route answering `bodies`' body,
 *  check `shown` once it has settled, leave it, and answer what went
 *  uncaught on the way. */
async function visit(
	bodies: { tips: unknown; flags: unknown; walk: unknown; info?: unknown; history?: unknown },
	shown: () => void = () => {}
): Promise<string[]> {
	if ('info' in bodies || 'history' in bodies) {
		server.use(
			http.get(`${API_BASE}/api/app-info`, () => {
				refreshReads += 1;
				return malformedAnswer(bodies.info);
			}),
			http.get(`${API_BASE}/api/history`, () => {
				refreshReads += 1;
				return malformedAnswer(bodies.history);
			})
		);
	}
	refreshReads = 0;
	server.use(
		http.get(`${API_BASE}/api/onboarding/debug`, () => malformedAnswer(bodies.tips)),
		http.get(`${API_BASE}/api/flags/overrides`, () => {
			flagReads += 1;
			return malformedAnswer(bodies.flags);
		}),
		http.get(`${API_BASE}/api/home/hero/walk`, () => malformedAnswer(bodies.walk))
	);
	flagReads = 0;
	const uncaught: string[] = [];
	const onError = (e: unknown) => uncaught.push(String(e));
	process.on('unhandledRejection', onError);
	process.on('uncaughtException', onError);
	// A case may visit more than once: this visit's reads are the ones
	// sent from here on.
	const sentBefore = fetches.sent.length;
	try {
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(
			() => {
				expect(text()).toContain(m.diagnostics_tips_failed());
				expect(text()).toContain(m.diagnostics_hero_walk_failed());
				expect(flagReads).toBe(1);
			},
			{ timeout: 3000 }
		);
		// The page has taken every answer, the overrides' among them (read
		// where it reads the body, page-fetches.ts), and drawn what each
		// set off: a panel absent now is one it chose not to draw.
		const overrides = fetches.sent.slice(sentBefore).find((f) => f.path === '/api/flags/overrides');
		expect(overrides).toBeDefined();
		await until(
			() => fetches.read.includes(overrides!) || fetches.failed.includes(overrides!),
			'the overrides answer to be read'
		);
		await fetches.settled('the page to take every answer');
		await afterRead();
		shown();
		unmount(app);
		app = null;
		// Nothing was left out to answer the page that was left.
		await fetches.settled('nothing left out after the page was left');
		await afterRead();
	} finally {
		process.off('unhandledRejection', onError);
		process.off('uncaughtException', onError);
	}
	return uncaught;
}

describe('the Debug page — answers the backend never sends', () => {
	it('shows a body of null as each panel shows a failed read', async () => {
		const uncaught = await visit({ tips: null, flags: null, walk: null });
		expect(uncaught).toEqual([]);
	});

	it('shows a half-formed answer as a failed read too', async () => {
		const flag = { name: 'hero_airing_first', on: false, origin: 'defaults' };
		const uncaught = await visit({
			tips: { version: '0.19.0', installed_in: null, tips: [null] },
			flags: { flags: [null] },
			walk: { flag, walk: { airing_first: false, count: 1, entries: 1, steps: [{ rank: 1 }] } }
		});
		expect(uncaught).toEqual([]);
	});

	it('shows app info and a history it cannot read as failed reads', async () => {
		const info = appInfoAnswer({ version: '0.18.1' });
		for (const [badInfo, badHistory] of [
			[null, null],
			[{ ...info, removed_legacy_paths: [null, null] }, [{}, {}]],
			[{ ...info, removed_legacy_paths: '/home/u/.cache/ani-gui/ani-cli' }, [null]]
		]) {
			const label = JSON.stringify([badInfo, badHistory]);
			const uncaught = await visit(
				{ tips: null, flags: null, walk: null, info: badInfo, history: badHistory },
				() => {
					expect(refreshReads, label).toBe(2);
					expect(text(), label).toContain(m.diagnostics_app_info_error());
					expect(text(), label).toContain(m.diagnostics_history_error());
				}
			);
			expect(uncaught, label).toEqual([]);
		}
	});

	it('shows no overrides panel for either', async () => {
		for (const flags of [null, { flags: 'none' }, { flags: [null] }]) {
			const uncaught = await visit({ tips: null, flags, walk: null }, () => {
				expect(flagSection(), JSON.stringify(flags)).toBeNull();
				expect(text()).not.toContain(m.diagnostics_section_flag_overrides());
			});
			expect(uncaught).toEqual([]);
		}
	});
});
