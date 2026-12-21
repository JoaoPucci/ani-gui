// Acceptance: a list save or removal whose step after the write throws
// still says how it ended, and lets the editor go.
//
// The editor starts a write from a click and holds no promise of it.
// After the write answers it records the pending retry, reports the
// outcome and asks the page to read the entry again. A throw in one of
// those rejected unhandled, and a throw before the report left the
// viewer with no word of a write that landed. Each case breaks one step
// and asks that the outcome's toast shows once, Save and Remove come
// back, the throw is logged once, and nothing escapes.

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
const broken = vi.hoisted(() => ({ pending: null as Error | null }));
vi.mock('$lib/account/list-entry-pending', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/account/list-entry-pending')>();
	return {
		...real,
		pendingAfterSave: (...a: Parameters<typeof real.pendingAfterSave>) => {
			const thrown = broken.pending;
			broken.pending = null;
			if (thrown) throw thrown;
			return real.pendingAfterSave(...a);
		}
	};
});

import ListEntryEditor from '../../src/lib/components/ListEntryEditor.svelte';
import ToastHost from '../../src/lib/components/ToastHost.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type { EntryView, ListEntry } from '../../src/lib/account/types';

const KITSU_ID = '42';

let target: HTMLElement;
let stack: HTMLElement;
let editor: ReturnType<typeof mount> | null = null;
let toasts: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.pending = null;
	escaped = [];
	process.on('unhandledRejection', note);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	accountStore.setConnected('anilist', {
		access_token: 'test-bearer',
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'user-1',
		username: 'tester',
		avatar_url: null
	});
	server.use(
		http.get(`${API_BASE}/api/account/entry/anilist`, () =>
			HttpResponse.json<EntryView | null>({ status: 'watching', progress: 3 })
		),
		http.post(`${API_BASE}/api/account/set/anilist`, () =>
			HttpResponse.json<ListEntry | null>({
				provider: 'anilist',
				media_id: 7,
				mal_id: 21,
				status: 'dropped',
				progress_episodes: 3,
				score_0_to_100: null,
				updated_at_epoch_s: 0,
				title: 'x'
			})
		),
		http.delete(
			`${API_BASE}/api/account/entry/anilist`,
			() => new HttpResponse(null, { status: 204 })
		)
	);
	target = document.createElement('div');
	stack = document.createElement('div');
	document.body.appendChild(target);
	document.body.appendChild(stack);
});

afterEach(() => {
	process.off('unhandledRejection', note);
	if (editor) unmount(editor);
	if (toasts) unmount(toasts);
	editor = null;
	toasts = null;
	target.remove();
	stack.remove();
	accountStore.setDisconnected('anilist');
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(
		`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}\n--- toasts ---\n${stack.textContent}`
	);
}

const trigger = () => target.querySelector('button') as HTMLButtonElement;
const statusSelect = () => target.querySelector('select') as HTMLSelectElement | null;
const buttonNamed = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) ??
	null;
const toastCount = (text: string) => toastStore.items.filter((t) => t.message === text).length;
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

function open(onReconcile: () => void = () => {}) {
	toasts = mount(ToastHost, { target: stack });
	editor = mount(ListEntryEditor, {
		target,
		props: {
			kitsuId: KITSU_ID,
			total: 12,
			current: { status: 'watching', progress: 3 },
			onReconcile
		}
	});
	trigger().click();
}

async function saveDropped() {
	await until(() => statusSelect() !== null, 'the status control');
	const select = statusSelect()!;
	select.value = 'dropped';
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await until(() => buttonNamed(m.detail_list_save()) !== null, 'the Save control');
	buttonNamed(m.detail_list_save())!.click();
}

describe('list editor — a step after the write that throws', () => {
	it('still says the save landed when recording its pending retry throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('recording the retry threw');
		open();
		broken.pending = thrown;
		await saveDropped();
		await until(() => toastCount(m.detail_list_saved()) > 0, 'the saved toast');
		await new Promise((r) => setTimeout(r, 50));
		expect(toastCount(m.detail_list_saved())).toBe(1);
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('says the save landed once when the page read again throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('reading again threw');
		open(() => {
			throw thrown;
		});
		await saveDropped();
		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await new Promise((r) => setTimeout(r, 50));
		expect(toastCount(m.detail_list_saved())).toBe(1);
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('says the removal landed once when the page read again throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('reading again threw');
		open(() => {
			throw thrown;
		});
		await until(() => buttonNamed(m.detail_list_remove()) !== null, 'the Remove control');
		buttonNamed(m.detail_list_remove())!.click();
		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await new Promise((r) => setTimeout(r, 50));
		expect(toastCount(m.detail_list_removed())).toBe(1);
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});
});
