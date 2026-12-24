// Acceptance: a list write AniList refuses the bearer for ends the
// sign-in, and says why in the log.
//
// AniList's bearer carries no refresh token, so a refused bearer is a
// sign-in that ended: the store marks it expired, which the
// expired-session notice reads (sign-in-renewal-notice.test.ts). A
// progress write, the list editor's save and its removal each used to
// answer "Couldn't save" on every try and leave the sign-in as it was.
// Each case answers one write with the backend's refused bearer and
// asks that the sign-in ends and the log names the call and the error
// key but never the bearer; the progress write's also asks that the
// viewer is told it failed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { errorAnswer } from '../answers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));

import ListEntryEditor from '../../src/lib/components/ListEntryEditor.svelte';
import ToastHost from '../../src/lib/components/ToastHost.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { syncWatchedToTrackers } from '../../src/lib/account/push-watched';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type { EntryView } from '../../src/lib/account/types';

const KITSU_ID = '42';
const BEARER = 'test-bearer-9c1d';
const refused = () =>
	errorAnswer(401, { kind: 'invalid_token', key: 'error.stream.invalid_token' });

let target: HTMLElement;
let stack: HTMLElement;
let editor: ReturnType<typeof mount> | null = null;
let toasts: ReturnType<typeof mount> | null = null;
let warned: string[];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	warned = [];
	vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
		warned.push(args.map(String).join(' '));
	});
	accountStore.setConnected('anilist', {
		access_token: BEARER,
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'user-1',
		username: 'tester',
		avatar_url: null
	});
	server.use(
		http.get(`${API_BASE}/api/account/entry/anilist`, () =>
			Response.json({ status: 'watching', progress: 3 } satisfies EntryView)
		),
		http.post(`${API_BASE}/api/account/set/anilist`, refused),
		http.delete(`${API_BASE}/api/account/entry/anilist`, refused),
		http.post(`${API_BASE}/api/account/update/anilist`, refused)
	);
	target = document.createElement('div');
	stack = document.createElement('div');
	document.body.appendChild(target);
	document.body.appendChild(stack);
});

afterEach(() => {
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
		`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}\n--- toasts ---\n${stack.textContent}\n--- log ---\n${warned.join('\n')}`
	);
}

const ended = () => accountStore.byProvider.anilist.kind === 'expired';
const statusSelect = () => target.querySelector('select') as HTMLSelectElement | null;
const buttonNamed = (label: string) =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) ??
	null;

function open() {
	toasts = mount(ToastHost, { target: stack });
	editor = mount(ListEntryEditor, {
		target,
		props: { kitsuId: KITSU_ID, total: 12, current: { status: 'watching', progress: 3 } }
	});
	(target.querySelector('button') as HTMLButtonElement).click();
}

function expectSaid(call: string) {
	expect(warned).toContain(
		`account: ${call} on anilist failed: HTTP 401 error.stream.invalid_token`
	);
	expect(warned.join('\n')).not.toContain(BEARER);
}

describe('a list write AniList refuses the bearer for', () => {
	it('a progress write ends the sign-in, tells the viewer, and says why', async () => {
		await syncWatchedToTrackers(KITSU_ID, 4);
		await until(ended, 'the ended sign-in');
		expect(toastStore.items.map((t) => t.message)).toContain(
			m.account_progress_save_failed({ provider: m.account_provider_anilist() })
		);
		expectSaid('progress write');
	});

	it("the editor's save ends the sign-in and says why", async () => {
		open();
		await until(() => statusSelect() !== null, 'the status control');
		const select = statusSelect()!;
		select.value = 'dropped';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		await until(() => buttonNamed(m.detail_list_save()) !== null, 'the Save control');
		buttonNamed(m.detail_list_save())!.click();
		await until(ended, 'the ended sign-in');
		expectSaid('list save');
	});

	it("the editor's removal ends the sign-in and says why", async () => {
		open();
		await until(() => buttonNamed(m.detail_list_remove()) !== null, 'the Remove control');
		buttonNamed(m.detail_list_remove())!.click();
		await until(ended, 'the ended sign-in');
		expectSaid('list removal');
	});
});
