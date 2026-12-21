// Acceptance: a button that asks the desktop shell for something (a
// file or folder picker, opening a folder, opening a link in the
// browser) escapes nowhere when that call fails.
//
// Each of these asks the Electron preload over IPC, and an IPC call can
// reject. The buttons start the call and hold no promise of it, so a
// rejection went unhandled. Each case fails the call and asks that it
// is logged once, nothing escapes, and the page is left as it was.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig } from './home-handlers';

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
import DownloadConfirm from '../../src/lib/components/DownloadConfirm.svelte';
import DownloadDock from '../../src/lib/components/DownloadDock.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { downloadStore } from '../../src/lib/download/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type { AppInfo, Config } from '../../src/lib/api';
import { appInfoAnswer } from '../answers';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);
const thrown = new Error('An object could not be cloned.');
const failing = vi.fn(() => Promise.reject(thrown));

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	escaped = [];
	failing.mockClear();
	process.on('unhandledRejection', note);
	(window as unknown as { aniGui: unknown }).aniGui = {
		pickFile: failing,
		pickDirectory: failing,
		revealInFolder: failing,
		openExternal: failing
	};
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.12.0',
					history_path: '/h',
					proxy_base_url: 'http://127.0.0.1:1',
					removed_legacy_paths: []
				})
			)
		)
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	process.off('unhandledRejection', note);
	if (app) unmount(app);
	app = null;
	(window as unknown as { aniGui?: unknown }).aniGui = undefined;
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
}
const byLabel = (root: ParentNode, label: string) =>
	root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const byText = (root: ParentNode, text: string) =>
	Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		b.textContent?.includes(text)
	) ?? null;

/** Click `button`, and expect the failed call logged once and nothing escaped. */
async function clickAndSettle(button: HTMLButtonElement) {
	const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
	button.click();
	await until(() => failing.mock.calls.length > 0, 'the call to the shell');
	await new Promise((r) => setTimeout(r, 50));
	expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	expect(escaped).toEqual([]);
}

describe('a call to the desktop shell that fails', () => {
	for (const [name, label] of [
		['the external player', () => m.settings_field_external_player_browse_aria_label()],
		['Syncplay', () => m.settings_field_syncplay_binary_browse_aria_label()]
	] as const) {
		it(`Settings' Browse for ${name}`, async () => {
			app = mount(SettingsPage, { target });
			await until(() => byLabel(target, label()) !== null, 'the Browse button');
			await clickAndSettle(byLabel(target, label())!);
		});
	}

	it("the download dialog's Browse, which leaves the folder as it was", async () => {
		app = mount(DownloadConfirm, {
			target,
			props: {
				open: true,
				args: { title: 'Re:Zero', episode: '1', mode: 'sub', episode_count: 12 },
				defaultDir: '/home/me/Videos',
				onClose: () => {}
			}
		});
		flushSync();
		const browse = byText(document.body, m.download_button_browse());
		expect(browse).not.toBeNull();
		await clickAndSettle(browse!);
		const dir = Array.from(document.body.querySelectorAll('input')).find(
			(i) => i.value === '/home/me/Videos'
		);
		expect(dir).toBeDefined();
	});

	it("the download dock's open-folder button", async () => {
		const id = downloadStore.add({
			title: 'Re:Zero',
			episode: '2',
			mode: 'sub',
			quality: '1080',
			destDir: '/home/me/Videos'
		});
		downloadStore.markDone(id, '/home/me/Videos/Re - Zero');
		app = mount(DownloadDock, { target });
		flushSync();
		target.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click();
		flushSync();
		const pop = document.getElementById('dl-dock-pop')!;
		await clickAndSettle(byLabel(pop, m.download_dock_reveal_aria_label())!);
	});

	it("the Accounts page's privacy link", async () => {
		app = mount(AccountPage, { target });
		await until(() => byText(target, m.account_privacy_link_label()) !== null, 'the privacy link');
		await clickAndSettle(byText(target, m.account_privacy_link_label())!);
	});
});
