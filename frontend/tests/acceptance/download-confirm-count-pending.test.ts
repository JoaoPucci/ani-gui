// Acceptance: a download dialog in Range when the episodes it offers go
// to be checked again.
//
// The show page tells its dialog while the page's check is out
// (`countPending`). A dialog already in Range, holding the range the
// backend opened it on, then lets go of it: From and To are empty and
// take nothing, no total shows and Start download waits, since the count
// the check brings could take that range back. Once the check is in
// with the same count, Range asks for its opening range afresh.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { confirmProps } from './download-confirm-props.svelte';
import { fakeSteps } from '../../src/test/steps-fake';
import DownloadConfirm from '../../src/lib/components/DownloadConfirm.svelte';
import { __resetApiBaseForTests, type DownloadArgs } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const COUNT = 23;

let target: HTMLElement;
let dialog: ReturnType<typeof mount> | null = null;
let asked = 0;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	confirmProps.open = true;
	confirmProps.countPending = false;
	asked = 0;
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			asked += 1;
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		})
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (dialog) unmount(dialog);
	dialog = null;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const args: DownloadArgs = {
	title: 'Pending Show',
	episode: '1',
	mode: 'sub',
	quality: 'best',
	episode_count: COUNT,
	kitsu_id: '91'
};

const button = (words: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		(b.textContent ?? '').includes(words)
	) ?? null;
const input = (label: string) =>
	target.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const from = () => input(m.download_range_from_aria_label());
const to = () => input(m.download_range_to_aria_label());

describe('download dialog — Range when the episodes offered are checked again', () => {
	it('lets go of its range while the check is out, and asks afresh once it is in', async () => {
		dialog = mount(DownloadConfirm, {
			target,
			props: {
				get open() {
					return confirmProps.open;
				},
				set open(v: boolean) {
					confirmProps.open = v;
				},
				args,
				defaultDir: '/dl',
				availableEpisodes: COUNT,
				showThisEpisode: false,
				get countPending() {
					return confirmProps.countPending;
				},
				onClose: () => (confirmProps.open = false)
			}
		});
		await until(() => button(m.download_mode_range()) !== null, 'the dialog');
		button(m.download_mode_range())!.click();
		await until(() => to()?.value === String(COUNT), 'the opening range');
		expect(from().value).toBe('1');

		confirmProps.countPending = true;
		await until(() => to().value === '', 'Range to let go of its range');
		expect(from().value).toBe('');
		expect(from().disabled).toBe(true);
		expect(to().disabled).toBe(true);
		expect(target.querySelector('.dl-range-total')).toBeNull();
		expect(target.textContent).toContain(m.download_range_checking());
		const confirm = button(m.download_button_confirm())!;
		expect(confirm.disabled).toBe(true);
		expect(confirm.getAttribute('aria-busy')).toBe('true');

		const before = asked;
		confirmProps.countPending = false;
		await until(() => to().value === String(COUNT), 'the opening range asked afresh');
		expect(asked).toBeGreaterThan(before);
		expect(from().value).toBe('1');
		expect(from().disabled).toBe(false);
		expect(button(m.download_button_confirm())!.disabled).toBe(false);
	});
});
