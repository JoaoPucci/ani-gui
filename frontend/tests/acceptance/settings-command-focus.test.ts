// Acceptance: the command a player type change brings lands in the
// command field after the type is pressed, once the backend answers
// (`/api/external-player/after-kind-change`). A viewer who clicked into
// the field meanwhile, and has not typed, finds it selected, so the
// next keystroke replaces it: typing "x" over a landed "vlc" reads
// "x", not "vlcx". The viewer's own typing, and what the page saves of
// it, is never selected, and a field the viewer is not in is left as
// it is.
//
// happy-dom has no text selection to read back, so the scenarios spy
// on the field's select() and record what the field held when it ran.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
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
import { __resetApiBaseForTests } from '../../src/lib/api';
import type { AppInfo, Config, StandardProgram } from '../../src/lib/api';
import { appInfoAnswer, configAnswer } from '../answers';

const CONFIG: Config = configAnswer({
	locale: 'en',
	mode: 'sub',
	external_player: 'mpv',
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

/** The backend rule's answers, by `command|from|to`. */
const ANSWERS: Record<string, string> = {
	'mpv|mpv|vlc': 'vlc',
	'my-mpv|mpv|vlc': 'vlc',
	'|mpv|vlc': ''
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
/** What select() found in each field it ran on, as `label=value`. */
let selected: string[];
/** Lets the held answer go. */
let letThrough: () => void;

function serve(over: Partial<Config> = {}) {
	let stored: Config = { ...CONFIG, ...over };
	const held = new Promise<void>((resolve) => (letThrough = resolve));
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(stored)),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			stored = (await request.json()) as Config;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.12.0',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: 'http://127.0.0.1:31337'
				})
			)
		),
		http.get(`${API_BASE}/api/external-player/after-kind-change`, async ({ request }) => {
			await held;
			const q = new URL(request.url).searchParams;
			const key = `${q.get('command')}|${q.get('from')}|${q.get('to')}`;
			return key in ANSWERS
				? HttpResponse.json<string>(ANSWERS[key])
				: new HttpResponse(null, { status: 500 });
		}),
		http.get(`${API_BASE}/api/external-player/standard`, ({ request }) => {
			const kind = new URL(request.url).searchParams.get('kind');
			return HttpResponse.json<StandardProgram>({
				name: kind === 'custom' ? null : kind,
				path: null,
				supported: true
			});
		})
	);
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	selected = [];
	const select = HTMLInputElement.prototype.select;
	vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (
		this: HTMLInputElement
	) {
		selected.push(`${this.getAttribute('aria-label')}=${this.value}`);
		select.call(this);
	});
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	letThrough?.();
	if (app) unmount(app);
	app = null;
	target.remove();
	vi.restoreAllMocks();
});

async function settle() {
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

const LABEL = m.settings_field_external_player_key();

const command = () => target.querySelector<HTMLInputElement>(`input[aria-label="${LABEL}"]`)!;

const kind = (label: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(
		(b) => (b.textContent ?? '').trim() === label
	)!;

async function open(over: Partial<Config> = {}) {
	serve(over);
	app = mount(SettingsPage, { target });
	await settle();
}

function typeInto(field: HTMLInputElement, value: string) {
	field.value = value;
	field.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('settings — the command a type change brings, in the field the viewer is in', () => {
	it('is selected when it lands in the field the viewer clicked into', async () => {
		await open();
		kind(m.settings_external_player_kind_vlc()).click();
		await settle();
		command().focus();
		letThrough();
		await settle();
		expect(command().value).toBe('vlc');
		expect(selected).toEqual([`${LABEL}=vlc`]);
	});

	it('is left as it is when the viewer is not in the field', async () => {
		await open();
		const vlc = kind(m.settings_external_player_kind_vlc());
		vlc.focus();
		vlc.click();
		await settle();
		letThrough();
		await settle();
		expect(command().value).toBe('vlc');
		expect(selected).toEqual([]);
	});

	it('selects nothing when the answer keeps the command', async () => {
		await open({ external_player: '' });
		kind(m.settings_external_player_kind_vlc()).click();
		await settle();
		command().focus();
		letThrough();
		await settle();
		expect(command().value).toBe('');
		expect(selected).toEqual([]);
	});

	it("never selects the viewer's own typing, or the page's saves of it", async () => {
		await open();
		command().focus();
		typeInto(command(), 'my-mpv');
		await new Promise((r) => setTimeout(r, 400));
		await settle();
		kind(m.settings_external_player_kind_vlc()).click();
		await settle();
		command().focus();
		typeInto(command(), 'my-mpv --fs');
		letThrough();
		await new Promise((r) => setTimeout(r, 400));
		await settle();
		// The answer landed: the type is VLC, with the viewer's command.
		expect(kind(m.settings_external_player_kind_vlc()).getAttribute('aria-pressed')).toBe('true');
		expect(command().value).toBe('my-mpv --fs');
		expect(selected).toEqual([]);
	});
});
