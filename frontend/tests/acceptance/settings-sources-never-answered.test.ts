// Acceptance: Settings' "Streaming sources" list with a request the
// backend took and never answers.
//
// A row's own "Check" and "Check now" stayed busy for good, with no word
// of it. After a switch was saved the rows are read again, and a read
// that never answered held back every switch pressed after it: drawn as
// pressed, or waiting, and never saved. Both waits are bounded now, and
// the request given up is ended, so it holds no connection.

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
vi.mock('$lib/sources/waits', () => ({ SOURCE_CHECK_MS: 500, ROWS_WAIT_MS: 500 }));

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

const ROWS = [row('first'), row('second'), row('third', { on: false })];
/** What the requests held back wait for: the end of the case. */
let over: Promise<void>;
let end: () => void;
let checks = 0;
let lists = 0;
/** The requests held back, as the page has them. */
let heldBack: Request[] = [];
let saved: (readonly string[] | undefined)[] = [];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	checks = 0;
	lists = 0;
	heldBack = [];
	saved = [];
	over = new Promise((resolve) => (end = resolve));
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: true } };
	let config: Config = { ...appConfig(), sources_off: ['third'] };
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(config)),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			config = (await request.json()) as Config;
			saved.push(config.sources_off);
			return new HttpResponse(null, { status: 204 });
		}),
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
		// The first read of the rows answers, and the one after the first
		// switch does not.
		http.get(`${API_BASE}/api/sources`, async ({ request }) => {
			lists += 1;
			if (lists === 2) {
				heldBack.push(request);
				await over;
			}
			return HttpResponse.json<SourcesList>({ sources: ROWS });
		}),
		// The first check never answers.
		http.post(`${API_BASE}/api/sources/check`, async ({ request }) => {
			checks += 1;
			if (checks === 1) {
				heldBack.push(request);
				await over;
			}
			return HttpResponse.json<SourceCheckAnswer>({ sources: ROWS, checked: true });
		})
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	end();
	await new Promise((r) => setTimeout(r, 50));
	if (app) unmount(app);
	app = null;
	target.remove();
	delete (window as unknown as { aniGui?: unknown }).aniGui;
});

const section = () => target.querySelector('[data-testid="source-list"]') as HTMLElement | null;
const rowOf = (id: string) =>
	(section()?.querySelector(`[data-source="${id}"]`) ?? null) as HTMLElement | null;
const checkOf = (id: string) =>
	(rowOf(id)?.querySelector('button') ?? null) as HTMLButtonElement | null;
const said = () => section()?.querySelector('[role="status"]')?.textContent ?? '';
const switchOf = (id: string) =>
	(rowOf(id)?.querySelector('input[type="checkbox"]') ?? null) as HTMLInputElement | null;

async function open() {
	app = mount(SettingsPage, { target });
	await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
}

describe('the streaming sources list, with a request never answered', () => {
	it('frees a check past its bound, says it could not check, and asks again on a press', async () => {
		await open();
		checkOf('third')!.click();
		await vi.waitFor(() => expect(checkOf('third')?.getAttribute('aria-busy')).toBe('true'));
		await vi.waitFor(() => expect(checkOf('third')?.getAttribute('aria-busy')).toBe('false'), {
			timeout: 3000
		});
		expect(said()).toContain(m.settings_sources_check_said_unchecked({ name: 'Source third' }));
		expect(heldBack.map((r) => r.signal.aborted)).toEqual([true]);
		checkOf('third')!.click();
		await vi.waitFor(
			() =>
				expect(said()).toContain(m.settings_sources_check_said_reachable({ name: 'Source third' })),
			{ timeout: 3000 }
		);
	});

	it('saves a switch pressed while the rows are read again after the one before', async () => {
		await open();
		switchOf('first')!.click();
		await vi.waitFor(() => expect(lists).toBe(2), { timeout: 3000 });
		switchOf('third')!.click();
		await vi.waitFor(() => expect(saved).toEqual([['third', 'first'], ['first']]), {
			timeout: 3000
		});
		expect(heldBack.map((r) => r.signal.aborted)).toEqual([true]);
	});
});
