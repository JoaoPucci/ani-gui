// Acceptance: the Debug page lists a history whose rows share an id,
// one item per row, and throws nothing.
//
// The backend reads the history file a line at a time and keeps every
// line (backend/src/history/mod.rs `parse`), so a file that holds a
// show twice answers with its id twice. The page keyed the list by the
// id, and Svelte throws on a repeated key, in a release build too: the
// list never rendered and the error went uncaught.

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
import type { AppInfo, HistoryEntry } from '../../src/lib/api';
import { appInfoAnswer } from '../answers';

const ROWS: HistoryEntry[] = [
	{ ep_no: '3', id: 'allanime-1', title: 'Cowboy Bebop' },
	{ ep_no: '5', id: 'allanime-1', title: 'Cowboy Bebop' }
];

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	server.use(
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(appInfoAnswer({ version: '0.18.1' }))
		),
		http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>(ROWS))
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

const items = () =>
	Array.from(target.querySelectorAll('li')).map((li) => (li.textContent ?? '').trim());

describe('the Debug page — a history whose rows share an id', () => {
	it('lists every row and throws nothing', async () => {
		const uncaught: string[] = [];
		const onError = (e: unknown) => uncaught.push(String(e));
		process.on('unhandledRejection', onError);
		process.on('uncaughtException', onError);
		try {
			app = mount(DiagnosticsPage, { target });
			const expected: string[] = ROWS.map((r) =>
				m.diagnostics_history_entry_format({ title: r.title, epNo: r.ep_no, id: r.id })
			);
			await vi.waitFor(
				() => {
					expect(target.textContent).toContain(m.diagnostics_section_history_title({ count: 2 }));
					expect(items().filter((t) => expected.includes(t))).toEqual(expected);
				},
				{ timeout: 3000 }
			);
			unmount(app);
			app = null;
			for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
		} finally {
			process.off('unhandledRejection', onError);
			process.off('uncaughtException', onError);
		}
		expect(uncaught).toEqual([]);
	});
});
