// Acceptance: a watch history that cannot be read says so on Home.
//
// The history can be there and out of reach: behind a link to a drive
// that is not mounted, or in a folder the app may not open. The backend
// answers its read with the file error. Home used to take that for a
// history with nothing in it and leave Continue watching out. It now
// shows a note where the row would be, with the file error and a Try
// again that reads the history again; the cards come in once it reads.
// The maintainer's decision of 2026-12-22.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import { errorAnswer } from '../answers';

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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { HistoryEntry, KitsuAnimeRef } from '../../src/lib/api';
const ROW: HistoryEntry = {
	ep_no: '1',
	id: 'listing:seitokai-10497',
	title: 'Seitokai ni mo Ana wa Aru!',
	kitsu_id: '49877'
} as HistoryEntry;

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
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const buttonNamed = (name: string) =>
	Array.from(target.querySelectorAll('button')).find(
		(b) => b.textContent?.includes(name) || b.getAttribute('aria-label') === name
	);

describe('a watch history that cannot be read', () => {
	it('shows the file error where Continue watching would be, and Try again brings the row', async () => {
		let readable = false;
		server.use(
			...homeHandlers({ history: [ROW] }, [
				http.get(`${API_BASE}/api/history`, () =>
					readable
						? HttpResponse.json<HistoryEntry[]>([ROW])
						: errorAnswer(500, { key: 'error.io.generic', kind: 'io' })
				),
				http.get(`${API_BASE}/api/kitsu/anime/49877`, () =>
					HttpResponse.json<KitsuAnimeRef>(kitsuRef('49877', 'Seitokai ni mo Ana wa Aru!', 12))
				)
			])
		);
		app = mount(HomePage, { target });

		await until(
			() => target.textContent?.includes(m.home_strip_continue_failed()) ?? false,
			'the note'
		);
		expect(target.textContent).toContain(m.home_strip_continue_eyebrow());
		expect(target.textContent).toContain(m.backend_error_io_generic());
		const retry = buttonNamed(m.home_strip_continue_retry());
		expect(retry).toBeDefined();

		// A Try again that fails again says so, to a screen reader too:
		// the note itself reads as it did.
		retry!.focus();
		retry!.click();
		await until(
			() =>
				Array.from(target.querySelectorAll('[role="status"]')).some(
					(n) => n.textContent === m.home_strip_continue_failed()
				),
			'the failure announced'
		);

		readable = true;
		retry!.click();
		// The second click of a double click, on the button that has just
		// become Clear history under the pointer, opens nothing.
		await until(
			() => retry!.textContent?.includes(m.home_clear_history_action()) ?? false,
			'the button turned Clear history'
		);
		retry!.click();
		await until(
			() =>
				Array.from(target.querySelectorAll('button')).some((b) =>
					b.textContent?.includes('Seitokai ni mo Ana wa Aru!')
				),
			'the card'
		);
		expect(target.querySelector('[role="dialog"]')).toBeNull();
		expect(target.textContent).not.toContain(m.home_strip_continue_failed());
		// The landing is said, and the keyboard moves to the row itself:
		// the button it pressed is now the row's Clear history, and a
		// press meant for Try again must not land on it.
		await until(
			() =>
				Array.from(target.querySelectorAll('[role="status"]')).some(
					(n) => n.textContent === m.home_strip_continue_loaded()
				),
			'the landing announced'
		);
		const focused = document.activeElement as HTMLElement | null;
		expect(focused?.getAttribute('role')).toBe('region');
		expect(focused?.getAttribute('aria-label')).toBe(m.home_strip_continue_eyebrow());
		// Once a double click is over, Clear history is Clear history.
		await new Promise((r) => setTimeout(r, 700));
		retry!.click();
		await until(() => target.querySelector('[role="dialog"]') !== null, 'the Clear confirm');
	});

	it('still shows nothing when the history is only empty', async () => {
		let read = false;
		server.use(
			...homeHandlers({ history: [] }, [
				http.get(`${API_BASE}/api/history`, () => {
					read = true;
					return HttpResponse.json<HistoryEntry[]>([]);
				})
			])
		);
		app = mount(HomePage, { target });
		await until(() => read, 'the history read');
		await until(() => target.textContent?.includes(m.home_hero_empty_title()) ?? false, 'the page');
		await new Promise((r) => setTimeout(r, 50));
		expect(target.textContent).not.toContain(m.home_strip_continue_eyebrow());
		expect(target.textContent).not.toContain(m.backend_error_io_generic());
	});
});
