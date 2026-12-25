// Acceptance: a source's check in Settings' "Streaming sources" list
// whose answer cannot be taken ends, rather than leaving its button
// busy.
//
// The list starts a row's own "Check" and "Check now" without holding
// their promise. A step that threw as the answer was taken left the
// source marked as being asked: its button stayed busy, and the next
// press asked nothing. The case breaks that step once and asks that the
// button is free again, a second press asks the source, the throw is
// logged once and nothing escapes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig } from './home-handlers';
import { appInfoAnswer } from '../answers';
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
// The step a check's answer is taken through, broken once.
const broken = vi.hoisted(() => ({ thrown: null as Error | null }));
vi.mock('$lib/sources/check-steps', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/sources/check-steps')>();
	return {
		...real,
		afterCheck: (...args: Parameters<typeof real.afterCheck>) => {
			const thrown = broken.thrown;
			broken.thrown = null;
			if (thrown) throw thrown;
			return real.afterCheck(...args);
		}
	};
});

import SettingsPage from '../../src/routes/settings/+page.svelte';
import {
	__resetApiBaseForTests,
	type AppInfo,
	type Config,
	type SourceRow,
	type SourceCheckAnswer,
	type SourcesList
} from '../../src/lib/api';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

function row(id: string, over: Partial<SourceRow> = {}): SourceRow {
	return {
		id,
		name: `Source ${id}`,
		on: true,
		locked: false,
		usable_here: true,
		reachable: true,
		strikes: 0,
		health_stamp: 0,
		sites: [`${id}.invalid`],
		servers_of: [],
		line: { key: 'settings_sources_line_most' },
		still_served_by: [],
		...over
	};
}

const ROWS = [row('first'), row('second', { on: false })];
let checks: unknown[] = [];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.thrown = null;
	checks = [];
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: true } };
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), sources_off: ['second'] })
		),
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.19.0',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: API_BASE,
					removed_legacy_paths: []
				})
			)
		),
		http.get(`${API_BASE}/api/sources`, () => HttpResponse.json<SourcesList>({ sources: ROWS })),
		http.post(`${API_BASE}/api/sources/check`, async ({ request }) => {
			checks.push(await request.json());
			return HttpResponse.json<SourceCheckAnswer>({ sources: ROWS, checked: true });
		})
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	delete (window as unknown as { aniGui?: unknown }).aniGui;
	vi.restoreAllMocks();
});

const section = () => target.querySelector('[data-testid="source-list"]') as HTMLElement | null;
const rowOf = (id: string) =>
	(section()?.querySelector(`[data-source="${id}"]`) ?? null) as HTMLElement | null;
const checkOf = (id: string) =>
	(rowOf(id)?.querySelector('button') ?? null) as HTMLButtonElement | null;
const said = () => section()?.querySelector('[role="status"]')?.textContent ?? '';
const checkOn = () =>
	(section()?.querySelector('[data-testid="sources-check-on"]') ??
		null) as HTMLButtonElement | null;

describe('a source check whose answer cannot be taken', () => {
	for (const [what, press, busy, asked] of [
		["a row's own Check", () => checkOf('second'), () => checkOf('second'), 'Source second'],
		['"Check now"', () => checkOn(), () => checkOn(), 'Source first']
	] as const) {
		it(`frees ${what} again, logged once, nothing escaping`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				app = mount(SettingsPage, { target });
				await vi.waitFor(() => expect(press()).not.toBeNull(), { timeout: 3000 });
				const thrown = new Error('the answer could not be taken');
				broken.thrown = thrown;
				press()!.click();
				await vi.waitFor(() => expect(checks).toHaveLength(1), { timeout: 3000 });
				await vi.waitFor(() => expect(busy()?.getAttribute('aria-busy')).toBe('false'), {
					timeout: 3000
				});
				// The press is answered: the source could not be checked.
				expect(said()).toContain(m.settings_sources_check_said_unchecked({ name: asked }));
				// A second press asks the source again.
				press()!.click();
				await vi.waitFor(() => expect(checks).toHaveLength(2), { timeout: 3000 });
				await new Promise((r) => setTimeout(r, 50));
				expect(escaped).toEqual([]);
				expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			} finally {
				process.off('unhandledRejection', note);
			}
		});
	}
});
