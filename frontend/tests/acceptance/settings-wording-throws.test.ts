// Acceptance: a Settings failure whose wording throws is still shown.
//
// The page words each failure in its catch: the settings read, a save,
// a clear. Wording reads the error it was handed, and a throw there
// skipped the rest of the catch: the page showed nothing (a failed
// read left it on its loading line for good) and the throw rejected
// out of a flow nobody holds. Each case breaks the wording once and
// asks that the failure shows in plain words, the throw is logged once,
// and nothing escapes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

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
// The wording each case breaks, armed by the case and consumed once.
const { broken, breakOnce } = vi.hoisted(() => {
	const broken = { wording: null as Error | null };
	const breakOnce =
		<A extends unknown[]>(real: (...a: A) => string) =>
		(...a: A) => {
			const thrown = broken.wording;
			broken.wording = null;
			if (thrown) throw thrown;
			return real(...a);
		};
	return { broken, breakOnce };
});
vi.mock('$lib/settings/failure-copy', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/settings/failure-copy')>();
	return { ...real, describeSettingsFailure: breakOnce(real.describeSettingsFailure) };
});
vi.mock('$lib/play/error-copy', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/error-copy')>();
	return { ...real, describeError: breakOnce(real.describeError) };
});

import SettingsPage from '../../src/routes/settings/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AppInfo, Config } from '../../src/lib/api';
import { appInfoAnswer, errorAnswer } from '../answers';
const APP_INFO = appInfoAnswer({
	version: '0.12.0',
	history_path: '/home/u/.local/state/ani-gui/history',
	proxy_base_url: 'http://127.0.0.1:31337',
	removed_legacy_paths: []
});
const refused = () => errorAnswer(500, { key: 'error.io.generic', kind: 'io' });

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.wording = null;
	escaped = [];
	process.on('unhandledRejection', note);
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/app-info`, () => HttpResponse.json<AppInfo>(APP_INFO)),
		http.put(`${API_BASE}/api/settings`, refused),
		http.delete(`${API_BASE}/api/history`, refused),
		http.delete(`${API_BASE}/api/cache/images`, refused)
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	process.off('unhandledRejection', note);
	if (app) unmount(app);
	app = null;
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const button = (label: string) =>
	(Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(label)) as
		| HTMLButtonElement
		| undefined) ?? null;
const alert = () => {
	const el = target.querySelector('[role="alert"]');
	if (!el) return null;
	return {
		headline: el.querySelector('.state-headline')?.textContent?.trim() ?? '',
		detail: el.querySelector('.state-detail')?.textContent?.trim() ?? ''
	};
};
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

async function settle() {
	await new Promise((r) => setTimeout(r, 50));
}

describe('settings — a failure whose wording throws', () => {
	it('shows a failed read of the settings in plain words', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		server.use(http.get(`${API_BASE}/api/settings`, refused));
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		app = mount(SettingsPage, { target });
		await until(() => alert() !== null, 'the load failure');
		expect(alert()!.detail).toBe(m.errors_reason_generic());
		await settle();
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('shows a failed save in plain words', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		app = mount(SettingsPage, { target });
		const toggle = () =>
			target.querySelector(
				`input[aria-label="${m.settings_cache_resolutions_aria_label()}"]`
			) as HTMLInputElement | null;
		await until(() => toggle() !== null, 'the page');
		const thrown = new Error('the wording threw');
		broken.wording = thrown;
		toggle()!.click();
		await until(() => alert() !== null, 'the save failure');
		expect(alert()).toEqual({
			headline: m.settings_error_save_headline(),
			detail: m.errors_reason_generic()
		});
		await settle();
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	for (const [name, label, headline] of [
		['history', () => m.settings_clear_history_button(), () => m.settings_clear_history_failed()],
		['image cache', () => m.settings_clear_images_button(), () => m.settings_clear_images_failed()]
	] as const) {
		it(`shows a failed ${name} clear in plain words, and the button comes back`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			app = mount(SettingsPage, { target });
			await until(() => button(label()) !== null, `the clear ${name} button`);
			const thrown = new Error('the wording threw');
			broken.wording = thrown;
			button(label())!.click();
			await until(() => alert() !== null, 'the clear failure');
			expect(alert()).toEqual({ headline: headline(), detail: m.errors_reason_generic() });
			await until(() => !button(label())!.disabled, 'the button back');
			await settle();
			expect(logsOf(logged, thrown)).toHaveLength(1);
			expect(escaped).toEqual([]);
		});
	}
});
