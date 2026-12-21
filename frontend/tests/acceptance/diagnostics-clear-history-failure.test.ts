// Acceptance: a failed Clear history on Diagnostics says the clear
// failed, and keeps the history list it had loaded.
//
// The clear's failure went into the load's error, so the section read
// "Couldn't load history." and the list that had loaded was replaced
// by it.
//
// The last case breaks the failure's wording once: before the guard the
// throw skipped the clear's error and rejected out of a click nobody
// holds the promise of.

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
const broken = vi.hoisted(() => ({ wording: null as Error | null }));
vi.mock('$lib/play/error-copy', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/error-copy')>();
	return {
		...real,
		describeError: (...a: Parameters<typeof real.describeError>) => {
			const thrown = broken.wording;
			broken.wording = null;
			if (thrown) throw thrown;
			return real.describeError(...a);
		}
	};
});

import DiagnosticsPage from '../../src/routes/diagnostics/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AppInfo, HistoryEntry } from '../../src/lib/api';
import { errorAnswer, appInfoAnswer } from '../answers';
const ROW = { ep_no: '3', id: 'allanime-1', title: 'Cowboy Bebop' };
let failing = true;
let listFails = false;
let listHeld: Promise<void> | null = null;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	failing = true;
	listFails = false;
	listHeld = null;
	broken.wording = null;
	server.use(
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.15.1',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: API_BASE,
					removed_legacy_paths: []
				})
			)
		),
		http.get(`${API_BASE}/api/history`, async () => {
			if (listHeld) await listHeld;
			return listFails
				? errorAnswer(500, { key: 'error.io.generic', kind: 'io' })
				: HttpResponse.json<HistoryEntry[]>([ROW]);
		}),
		http.delete(`${API_BASE}/api/history`, () =>
			failing
				? errorAnswer(500, { key: 'error.io.generic', kind: 'io' })
				: new HttpResponse(null, { status: 204 })
		)
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	localStorage.clear();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const clearButton = () =>
	(Array.from(target.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === m.diagnostics_clear_history_button()
	) as HTMLButtonElement | undefined) ?? null;
const listed = () => (target.textContent ?? '').includes(ROW.id);
const text = () => target.textContent ?? '';

describe('diagnostics — a failed Clear history', () => {
	it('says the clear failed, not the load, and keeps the list', async () => {
		app = mount(DiagnosticsPage, { target });
		await until(() => listed() && clearButton() !== null, 'the history list');
		clearButton()!.click();
		await until(() => text().includes(m.diagnostics_history_clear_error()), 'the clear error');
		expect(text()).not.toContain(m.diagnostics_history_error());
		expect(listed()).toBe(true);
	});

	it('takes the failure down when a later clear lands', async () => {
		app = mount(DiagnosticsPage, { target });
		await until(() => listed() && clearButton() !== null, 'the history list');
		clearButton()!.click();
		await until(() => text().includes(m.diagnostics_history_clear_error()), 'the clear error');
		failing = false;
		clearButton()!.click();
		await until(() => !listed(), 'the list to empty');
		expect(text()).not.toContain(m.diagnostics_history_clear_error());
	});

	const refreshButton = () =>
		(Array.from(target.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === m.diagnostics_refresh_button()
		) as HTMLButtonElement | undefined) ?? null;

	it('takes the clear’s failure down when a refresh loads the list', async () => {
		app = mount(DiagnosticsPage, { target });
		await until(() => listed() && clearButton() !== null, 'the history list');
		clearButton()!.click();
		await until(() => text().includes(m.diagnostics_history_clear_error()), 'the clear error');
		await until(() => !refreshButton()!.disabled, 'the buttons back');
		refreshButton()!.click();
		await until(() => !text().includes(m.diagnostics_history_clear_error()), 'the error to go');
		expect(listed()).toBe(true);
	});

	it('shows the load’s error, not the clear’s, when the refresh fails', async () => {
		app = mount(DiagnosticsPage, { target });
		await until(() => listed() && clearButton() !== null, 'the history list');
		clearButton()!.click();
		await until(() => text().includes(m.diagnostics_history_clear_error()), 'the clear error');
		await until(() => !refreshButton()!.disabled, 'the buttons back');
		listFails = true;
		refreshButton()!.click();
		await until(() => text().includes(m.diagnostics_history_error()), 'the load error');
		expect(text()).not.toContain(m.diagnostics_history_clear_error());
	});

	it('takes a failed load’s error down when a clear lands after it', async () => {
		app = mount(DiagnosticsPage, { target });
		await until(() => listed() && clearButton() !== null, 'the history list');
		listFails = true;
		refreshButton()!.click();
		await until(() => text().includes(m.diagnostics_history_error()), 'the load error');
		failing = false;
		clearButton()!.click();
		await until(() => text().includes(m.diagnostics_history_empty()), 'the empty history');
		expect(text()).not.toContain(m.diagnostics_history_error());
	});

	it('holds Clear history while a refresh is out', async () => {
		app = mount(DiagnosticsPage, { target });
		await until(() => listed() && clearButton() !== null, 'the history list');
		let release: () => void = () => {};
		listHeld = new Promise<void>((r) => (release = r));
		refreshButton()!.click();
		await new Promise((r) => setTimeout(r, 30));
		expect(clearButton()!.disabled).toBe(true);
		release();
		await until(() => !clearButton()!.disabled, 'Clear history back');
	});

	it('leaves no loading state behind a clear when the first load failed', async () => {
		listFails = true;
		app = mount(DiagnosticsPage, { target });
		await until(() => text().includes(m.diagnostics_history_error()), 'the load error');
		clearButton()!.click();
		await until(() => text().includes(m.diagnostics_history_clear_error()), 'the clear error');
		expect(text()).not.toContain(m.diagnostics_history_loading());
		// With no list, the load's error stays beside the clear's.
		expect(text()).toContain(m.diagnostics_history_error());
	});

	it('says the clear failed, in plain words, when wording its failure throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			app = mount(DiagnosticsPage, { target });
			await until(() => listed() && clearButton() !== null, 'the history list');
			const thrown = new Error('the wording threw');
			broken.wording = thrown;
			clearButton()!.click();
			await until(() => text().includes(m.diagnostics_history_clear_error()), 'the clear error');
			expect(text()).toContain(m.errors_reason_generic());
			await until(() => !clearButton()!.disabled, 'Clear history back');
			await new Promise((r) => setTimeout(r, 20));
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', note);
			logged.mockRestore();
		}
	});
});
