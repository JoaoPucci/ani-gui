// Acceptance: a Settings page opened while the last one's write is
// still out reads the settings once that write has landed, so it
// draws, and later saves, what that write saved.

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

import SettingsPage from '../../src/routes/settings/+page.svelte';
import { __resetApiBaseForTests, type AppInfo, type Config } from '../../src/lib/api';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

const cacheCap = () =>
	target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.settings_image_cache_cap_aria_label()}"]`
	);

/** A backend whose settings writes are held until released, and whose
 *  reads answer what the last write to land saved. */
function heldBackend(start: Config) {
	let stored = start;
	let reads = 0;
	const writes: { body: Config; release: () => void }[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => {
			reads += 1;
			return HttpResponse.json<Config>(stored);
		}),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			const body = (await request.json()) as Config;
			await new Promise<void>((resolve) => writes.push({ body, release: resolve }));
			stored = body;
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
		)
	);
	return { writes, reads: () => reads };
}

describe('settings — opened again while the last write is out', () => {
	it('reads the settings once that write has landed, and draws what it saved', async () => {
		const backend = heldBackend({ ...appConfig(), image_cache_cap_mb: 100 });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(cacheCap()).not.toBeNull(), { timeout: 3000 });
		const cap = cacheCap()!;
		cap.value = '750';
		cap.dispatchEvent(new Event('input', { bubbles: true }));
		unmount(app);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 1000 });
		app = mount(SettingsPage, { target });
		await new Promise((r) => setTimeout(r, 100));
		// The page opened again has not read the settings yet.
		expect(backend.reads()).toBe(1);
		backend.writes[0].release();
		await vi.waitFor(() => expect(cacheCap()?.value).toBe('750'), { timeout: 3000 });
		expect(backend.reads()).toBe(2);
	});
});
