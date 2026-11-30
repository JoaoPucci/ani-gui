// Acceptance: the Debug page's flag overrides. A build whose backend has
// none (a release, which answers the route 404) shows no section and the
// rest of the page as before. One that has them lists every flag with
// Off, Default and On, Default checked while nothing is saved, and the
// lines saying what Default gives and what this launch has. A choice is
// saved and the page says it applies the next time ani-gui starts. A
// refused save says so and puts the choice back.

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

import DiagnosticsPage from '../../src/routes/diagnostics/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import type { AppInfo, FlagOverrideRow, FlagOverridesView, HistoryEntry } from '../../src/lib/api';
import { appInfoAnswer, errorAnswer } from '../answers';

const FLAG = 'hero_airing_first';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let puts: { name: string; value: boolean | null }[];

/** A backend with overrides: one flag, off from the flags file, with
 *  `saved` saved. A PUT is answered with the view it leaves, or refused
 *  with a 503 when `refuse`. */
function useOverrides(saved: boolean | null = null, refuse = false) {
	puts = [];
	let current = saved;
	const view = (): FlagOverridesView => ({
		flags: [
			{
				name: FLAG,
				value: false,
				origin: 'file',
				base: false,
				base_origin: 'file',
				launch: null,
				saved: current
			} satisfies FlagOverrideRow
		]
	});
	server.use(
		http.get(`${API_BASE}/api/flags/overrides`, () => HttpResponse.json<FlagOverridesView>(view())),
		http.put(`${API_BASE}/api/flags/overrides/:name`, async ({ request, params }) => {
			const body = (await request.json()) as { value: boolean | null };
			puts.push({ name: String(params.name), value: body.value });
			if (refuse) return errorAnswer(503);
			current = body.value;
			return HttpResponse.json<FlagOverridesView>(view());
		})
	);
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	server.use(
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

async function until(predicate: () => boolean, what: string, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}

const section = () => target.querySelector<HTMLElement>('[data-testid="flag-overrides"]');
const row = () =>
	section()?.querySelector<HTMLElement>(`[data-testid="flag-override"][data-name="${FLAG}"]`) ??
	null;
const radios = () => [...(row()?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? [])];
const radio = (label: string) =>
	radios().find((r) => r.closest('label')?.textContent?.trim() === label) ?? null;

describe('the Debug page’s flag overrides', () => {
	it('shows no section in a build without them, and the rest of the page', async () => {
		let asked = false;
		server.use(
			http.get(`${API_BASE}/api/flags/overrides`, () => {
				asked = true;
				return new HttpResponse(null, { status: 404 });
			})
		);
		app = mount(DiagnosticsPage, { target });
		await until(() => asked, 'the overrides read');
		await until(
			() => target.textContent!.includes(m.diagnostics_section_metadata_cache()),
			'the page'
		);
		// A 404 leaves nothing on the page to wait for: give the read's
		// answer a moment to settle before asserting the section is absent.
		await new Promise((r) => setTimeout(r, 50));
		expect(section()).toBeNull();
		expect(target.textContent).not.toContain(m.diagnostics_section_flag_overrides());
		expect(target.querySelector('[data-testid="hero-walk"]')).not.toBeNull();
	});

	it('lists a flag with Off, Default and On, and what Default and this launch give', async () => {
		useOverrides();
		app = mount(DiagnosticsPage, { target });
		await until(() => row() !== null, 'the flag');
		expect(section()!.textContent).toContain(m.diagnostics_section_flag_overrides());
		expect(radios().map((r) => r.closest('label')!.textContent!.trim())).toEqual([
			m.diagnostics_flag_overrides_off(),
			m.diagnostics_flag_overrides_default(),
			m.diagnostics_flag_overrides_on()
		]);
		expect(radio(m.diagnostics_flag_overrides_default())!.checked).toBe(true);
		const off = m.diagnostics_hero_walk_flag_off();
		const file = m.diagnostics_hero_walk_origin_file();
		expect(row()!.textContent).toContain(
			m.diagnostics_flag_overrides_default_is({ state: off, origin: file })
		);
		expect(row()!.textContent).toContain(
			m.diagnostics_flag_overrides_now({ state: off, origin: file })
		);
		expect(row()!.textContent).not.toContain(m.diagnostics_flag_overrides_waiting());
	});

	it('saves On, Off and Default, each waiting for the next start until it is the launch’s', async () => {
		useOverrides();
		app = mount(DiagnosticsPage, { target });
		await until(() => row() !== null, 'the flag');
		radio(m.diagnostics_flag_overrides_on())!.click();
		await until(() => row()?.dataset.saved === 'true', 'On saved');
		expect(row()!.textContent).toContain(m.diagnostics_flag_overrides_waiting());
		expect(radio(m.diagnostics_flag_overrides_on())!.checked).toBe(true);
		radio(m.diagnostics_flag_overrides_off())!.click();
		await until(() => row()?.dataset.saved === 'false', 'Off saved');
		expect(row()!.textContent).toContain(m.diagnostics_flag_overrides_waiting());
		radio(m.diagnostics_flag_overrides_default())!.click();
		await until(() => row()?.dataset.saved === 'null', 'Default saved');
		expect(row()!.textContent).not.toContain(m.diagnostics_flag_overrides_waiting());
		expect(puts).toEqual([
			{ name: FLAG, value: true },
			{ name: FLAG, value: false },
			{ name: FLAG, value: null }
		]);
	});

	it('says a refused save failed, and puts the choice back', async () => {
		useOverrides(null, true);
		app = mount(DiagnosticsPage, { target });
		await until(() => row() !== null, 'the flag');
		radio(m.diagnostics_flag_overrides_on())!.click();
		await until(
			() => section()!.textContent!.includes(m.diagnostics_flag_overrides_failed()),
			'the failure'
		);
		expect(radio(m.diagnostics_flag_overrides_default())!.checked).toBe(true);
		expect(radio(m.diagnostics_flag_overrides_on())!.checked).toBe(false);
		expect(row()!.dataset.saved).toBe('null');
	});
});
