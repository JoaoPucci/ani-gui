// Acceptance: the Settings hint under "External player" quotes the
// button the play page shows, and that button names the configured
// player flavour. Switching the player flavour changes the quoted button with
// it, so the hint never names a button the user cannot find.
//
// A blank command runs the flavour's standard program (mpv, vlc,
// iina), so the hint and the field's greyed placeholder name that
// program, not mpv for every flavour. Custom has no standard program,
// and says so. The backend says where that program is installed on
// this computer, if anywhere, and the hint says so too: the found
// path, or that it wasn't found. When the backend can't be asked, or
// answers with something that isn't where the program is, the hint
// names the program alone, and the page throws nothing.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';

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
import { __resetApiBaseForTests } from '../../src/lib/api';
import type { AppInfo, Config, StandardProgram } from '../../src/lib/api';
import { appInfoAnswer, configAnswer, malformedAnswer } from '../answers';

const CONFIG: Config = configAnswer({
	locale: 'en',
	mode: 'sub',
	external_player: '',
	external_player_kind: 'mpv',
	external_player_custom_args: '',
	syncplay_binary: '',
	image_cache_cap_mb: 512,
	auto_play_next: true,
	download_bottom_bar_enabled: true,
	auto_skip_op: false,
	auto_skip_ed: false,
	use_custom_player_controls: true,
	update_include_prereleases: false,
	primary_account: ''
});

const APP_INFO: AppInfo = appInfoAnswer({
	version: '0.12.0',
	history_path: '/home/u/.local/state/ani-gui/history',
	proxy_base_url: 'http://127.0.0.1:31337'
});

/** The backend's answer about each type's standard program; a type
 *  it has no entry for answers 500, as an unreachable backend would. */
let standard: Record<string, { name: string | null; path: string | null; supported?: boolean }> =
	{};
/** How many times Settings asked. */
let asked = 0;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(CONFIG)),
		http.put(`${API_BASE}/api/settings`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/app-info`, () => HttpResponse.json<AppInfo>(APP_INFO)),
		// What the command becomes on a type change: the configured
		// command is blank, and the backend's rule keeps a blank blank
		// whatever the types. Any other command is not this file's.
		http.get(`${API_BASE}/api/external-player/after-kind-change`, ({ request }) => {
			const command = new URL(request.url).searchParams.get('command');
			return command === ''
				? HttpResponse.json<string>('')
				: new HttpResponse(null, { status: 500 });
		}),
		http.get(`${API_BASE}/api/external-player/standard`, ({ request }) => {
			asked += 1;
			const kind = new URL(request.url).searchParams.get('kind') ?? '';
			const answer = standard[kind];
			return answer
				? HttpResponse.json<StandardProgram>({ supported: true, ...answer })
				: new HttpResponse(null, { status: 500 });
		})
	);
	standard = {};
	asked = 0;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

async function settle() {
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

const hint = () =>
	Array.from(target.querySelectorAll('.field-hint')).find((h) =>
		(h.textContent ?? '').includes('Command that')
	)?.textContent ?? '';

const field = () =>
	target.querySelector('input[aria-label="External player"]') as HTMLInputElement | null;

const flavour = (label: string) =>
	Array.from(target.querySelectorAll('button[aria-pressed]')).find(
		(b) => (b.textContent ?? '').trim() === label
	) as HTMLButtonElement | undefined;

describe('settings — the external player hint', () => {
	it('quotes the button for the configured player and follows a flavour switch', async () => {
		app = mount(SettingsPage, { target });
		await settle();
		expect(hint()).toContain('"Open in mpv"');

		flavour('VLC')!.click();
		await settle();
		expect(hint()).toContain('"Open in VLC"');

		flavour('Custom')!.click();
		await settle();
		expect(hint()).toContain('"Open in external player"');
		expect(hint()).not.toContain('Open in VLC');
	});

	it("names the flavour's own program in the hint and the blank field", async () => {
		app = mount(SettingsPage, { target });
		await settle();
		expect(field()!.value).toBe('');
		expect(hint()).toContain('Leave it blank to use mpv.');
		expect(field()!.placeholder).toBe('mpv');

		for (const [label, program] of [
			['VLC', 'vlc'],
			['IINA', 'iina'],
			['mpv', 'mpv']
		]) {
			flavour(label)!.click();
			await settle();
			expect(hint(), label).toContain(`Leave it blank to use ${program}.`);
			expect(field()!.placeholder, label).toBe(program);
		}

		flavour('Custom')!.click();
		await settle();
		expect(hint()).not.toContain('Leave it blank');
		expect(hint()).toContain('Custom has no standard program');
		expect(field()!.placeholder).toBe('');
	});

	it('says where the program was found on this computer', async () => {
		standard = {
			vlc: { name: 'vlc', path: 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe' },
			mpv: { name: 'mpv', path: null },
			custom: { name: null, path: null }
		};
		app = mount(SettingsPage, { target });
		await settle();
		expect(hint()).toContain("Leave it blank to use mpv, but it wasn't found on this computer.");
		expect(hint()).toContain('choose its program file with Browse');
		expect(field()!.placeholder).toBe('mpv');

		flavour('VLC')!.click();
		await settle();
		expect(hint()).toContain(
			'Leave it blank to use VLC, found at C:\\Program Files\\VideoLAN\\VLC\\vlc.exe.'
		);
		expect(field()!.placeholder).toBe('C:\\Program Files\\VideoLAN\\VLC\\vlc.exe');

		// Asked again for each type: an answer for another type is
		// never shown.
		flavour('IINA')!.click();
		await settle();
		expect(hint()).toContain('Leave it blank to use iina.');
		expect(hint()).not.toContain('VideoLAN');
		expect(field()!.placeholder).toBe('iina');
	});

	it('says IINA runs only on macOS where it does not exist', async () => {
		standard = {
			mpv: { name: 'mpv', path: '/usr/bin/mpv', supported: true },
			iina: { name: 'iina', path: null, supported: false }
		};
		app = mount(SettingsPage, { target });
		await settle();
		flavour('IINA')!.click();
		await settle();
		expect(hint()).toContain('IINA runs only on macOS.');
		// English names the control "Player flavour".
		expect(hint()).toContain('Pick another flavour, or Custom.');
		expect(hint()).not.toContain('Install it');
		expect(field()!.placeholder).toBe('iina');
	});

	it('names the program alone when the answer says nothing, and throws nothing', async () => {
		// A body of null, as the e2e suite's catch-all stub answered
		// every route it did not name: the page read a path out of it
		// and the error went uncaught.
		server.use(
			http.get(`${API_BASE}/api/external-player/standard`, () => {
				asked += 1;
				return malformedAnswer(null);
			})
		);
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown) => rejections.push(reason);
		process.on('unhandledRejection', onRejection);
		try {
			app = mount(SettingsPage, { target });
			await settle();
			expect(asked).toBe(1);
			expect(hint()).toContain('Leave it blank to use mpv.');
			expect(hint()).not.toContain('found');
			expect(field()!.placeholder).toBe('mpv');

			flavour('VLC')!.click();
			await settle();
			expect(asked).toBe(2);
			expect(hint()).toContain('Leave it blank to use vlc.');
			expect(field()!.placeholder).toBe('vlc');

			// Leaving the page, with the hint shown.
			unmount(app);
			app = null;
			await settle();
		} finally {
			process.off('unhandledRejection', onRejection);
		}
		expect(rejections.map(String)).toEqual([]);
	});

	it('keeps the type and says the save failed when the new command is not one', async () => {
		// A body of null for what the command becomes, as the e2e suite's
		// catch-all stub answered: the page saved the new type with no
		// command at all.
		const puts: unknown[] = [];
		server.use(
			http.get(`${API_BASE}/api/external-player/after-kind-change`, () => malformedAnswer(null)),
			http.put(`${API_BASE}/api/settings`, async ({ request }) => {
				puts.push(await request.json());
				return new HttpResponse(null, { status: 204 });
			})
		);
		app = mount(SettingsPage, { target });
		await settle();
		flavour('VLC')!.click();
		await settle();
		expect(puts).toEqual([]);
		expect(flavour('mpv')!.getAttribute('aria-pressed')).toBe('true');
		expect(flavour('VLC')!.getAttribute('aria-pressed')).toBe('false');
		expect(target.textContent).toContain("Couldn't save.");
	});

	it('asks once per type, not on every keystroke or save', async () => {
		standard = { mpv: { name: 'mpv', path: '/usr/bin/mpv', supported: true } };
		app = mount(SettingsPage, { target });
		await settle();
		expect(asked).toBe(1);
		const input = field()!;
		for (const typed of ['/', '/o', '/op']) {
			input.value = typed;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			await settle();
		}
		expect(asked).toBe(1);
		// The last keystroke's write goes, 300 ms after it, before the
		// page closes: one sent as it closes would outlive it.
		await new Promise((r) => setTimeout(r, 400));
		expect(asked).toBe(1);
	});
});
