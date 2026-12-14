// Acceptance: the account page's primary tracker, picked while a
// Settings write is still out, saves after that write and keeps what
// it saved.
//
// Every settings write sends the whole settings file. The account page
// read its settings when it opened, so a pick made while the Settings
// page's last write was still out sent the value that write was
// replacing, and put it back. The pick's write now goes in turn with
// every Settings write, and reads the settings at its turn.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig, homeHandlers } from './home-handlers';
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
import AccountPage from '../../src/routes/account/+page.svelte';
import { __resetApiBaseForTests, type AppInfo, type Config } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { primaryAccountStore } from '../../src/lib/account/primary-store.svelte';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import type { ListEntry, PersistedAccount, Provider } from '../../src/lib/account/types';

const SAVED: PersistedAccount = {
	access_token: 'bearer',
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: '7',
	username: 'shiro',
	avatar_url: null
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	(window as unknown as { aniGui: unknown }).aniGui = {
		apiBase: API_BASE,
		account: {
			getToken: async () => ({ ok: true, payload: SAVED }),
			setToken: async () => ({ ok: true }),
			clearToken: async () => ({ ok: true }),
			openOAuth: () => new Promise(() => {}),
			cancelOAuth: async () => true
		}
	};
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	primaryAccountStore.set(null);
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	(window as unknown as { aniGui?: unknown }).aniGui = undefined;
});

/** A backend whose settings writes are held until released, and whose
 *  reads answer what the last write to land saved. */
function heldSettings(start: Config, failedRead?: (read: number) => Promise<void> | null) {
	let stored = start;
	let reads = 0;
	const writes: { body: Config; release: () => void }[] = [];
	server.use(
		...homeHandlers({}, [
			http.post(`${API_BASE}/api/account/list/:provider`, () => HttpResponse.json<ListEntry[]>([])),
			http.get(`${API_BASE}/api/account/list/:provider/cached`, () =>
				HttpResponse.json<ListEntry[]>([])
			)
		])
	);
	// Used after the handlers above, these answer first.
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			reads += 1;
			const failing = failedRead?.(reads);
			if (failing) {
				await failing;
				return new HttpResponse(null, { status: 500 });
			}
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
	return { writes, stored: () => stored, reads: () => reads };
}

const cacheCap = () =>
	target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.settings_image_cache_cap_aria_label()}"]`
	);

function makePrimary(provider: Provider): HTMLButtonElement | undefined {
	const name = provider === 'anilist' ? 'AniList' : 'MyAnimeList';
	const card = Array.from(target.querySelectorAll<HTMLElement>('.provider-card')).find(
		(el) => el.querySelector('.provider-name')?.textContent?.trim() === name
	);
	return Array.from(card?.querySelectorAll('button') ?? []).find(
		(b) => b.textContent?.trim() === m.account_primary_make()
	);
}

/** Pick `provider` as primary. A pick before the page holds its
 *  settings does nothing, so pick until one takes: the card then
 *  offers no "Make primary". */
async function pick(provider: Provider) {
	await vi.waitFor(() => expect(makePrimary(provider)).toBeDefined(), { timeout: 3000 });
	await vi.waitFor(
		() => {
			makePrimary(provider)?.click();
			expect(makePrimary(provider)).toBeUndefined();
		},
		{ timeout: 3000 }
	);
}

describe('the primary tracker, picked while a Settings write is out', () => {
	it('saves after that write, with what it saved', async () => {
		const backend = heldSettings({ ...appConfig(), image_cache_cap_mb: 100, primary_account: '' });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(cacheCap()).not.toBeNull(), { timeout: 3000 });
		const cap = cacheCap()!;
		cap.value = '750';
		cap.dispatchEvent(new Event('input', { bubbles: true }));
		// Leaving the page sends the typed value, which the backend holds.
		unmount(app);
		app = null;
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 1000 });

		app = mount(AccountPage, { target });
		// The page has read its settings, before the held write landed.
		await vi.waitFor(() => expect(backend.reads()).toBe(2), { timeout: 3000 });
		await pick('mal');

		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release();
		await vi.waitFor(() => expect(backend.stored().primary_account).toBe('mal'), {
			timeout: 3000
		});
		expect(backend.stored().image_cache_cap_mb).toBe(750);
	});
});

describe('a primary pick whose settings cannot be read at its turn', () => {
	it('saves nothing, puts the primary back, and says the save failed', async () => {
		// The page's own read answers. The one at the pick's turn fails
		// once let go, after the pick has shown.
		let fail = () => {};
		const failed = new Promise<void>((resolve) => (fail = resolve));
		const backend = heldSettings({ ...appConfig(), primary_account: '' }, (read) =>
			read > 1 ? failed : null
		);
		app = mount(AccountPage, { target });
		await vi.waitFor(() => expect(backend.reads()).toBe(1), { timeout: 3000 });
		await pick('mal');
		expect(primaryAccountStore.value).toBe('mal');
		fail();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(m.account_primary_save_error()),
			{ timeout: 3000 }
		);
		expect(backend.reads()).toBe(2);
		expect(backend.writes).toHaveLength(0);
		expect(makePrimary('mal')).toBeDefined();
		expect(primaryAccountStore.value).toBeNull();
	});
});
