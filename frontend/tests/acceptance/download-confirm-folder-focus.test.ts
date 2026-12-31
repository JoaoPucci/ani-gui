// Acceptance: the default folder landing in the download dialog's folder
// field while the viewer is already in it.
//
// A page reads the default folder once, and may hand it after the dialog
// opened. The dialog then writes it into the folder field, unless the
// viewer typed there first. A viewer who had clicked into the field and
// not typed yet had what they typed next go after the written folder.
// Now the field has what was written selected, so the next keystroke
// replaces it. A folder written as the dialog opens, or into a field the
// viewer is not in, is not selected.
//
// As in download-confirm-range-focus.test.ts, the scenario records
// which fields `select()` was called on, and what each held then.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, type ComponentProps } from 'svelte';

import { API_BASE, server } from './setup';
import { confirmProps } from './download-confirm-props.svelte';
import { fakeSteps } from '../../src/test/steps-fake';
import DownloadConfirm from '../../src/lib/components/DownloadConfirm.svelte';
import { __resetApiBaseForTests, type DownloadArgs } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

let target: HTMLElement;
let dialog: ReturnType<typeof mount> | null = null;
let selected: string[] = [];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	confirmProps.open = true;
	confirmProps.defaultDir = '';
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		})
	);
	selected = [];
	vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (
		this: HTMLInputElement
	) {
		selected.push(`${this.id}=${this.value}`);
	});
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (dialog) unmount(dialog);
	dialog = null;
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const args: DownloadArgs = {
	title: 'Folder Show',
	episode: '1',
	mode: 'sub',
	quality: 'best',
	episode_count: 12,
	kitsu_id: '93'
};

const folder = () => target.querySelector<HTMLInputElement>('#dl-dir-input')!;
const button = (words: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		(b.textContent ?? '').includes(words)
	) ?? null;

/** The show page's dialog over `confirmProps`, open and drawn. */
async function openDialog(single = false) {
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
			get defaultDir() {
				return confirmProps.defaultDir;
			},
			availableEpisodes: 12,
			showThisEpisode: false,
			single,
			onClose: () => (confirmProps.open = false)
		} as ComponentProps<typeof DownloadConfirm>
	});
	await until(() => target.querySelector('#dl-dir-input') !== null, 'the dialog');
}

/** Hands the dialog `dir` as the page's default folder, and waits for it
 *  in the field. */
async function handLate(dir: string) {
	confirmProps.defaultDir = dir;
	await until(() => folder().value === dir, 'the folder handed late');
	await pause(20);
}

describe('download dialog — the default folder lands in the field the viewer is in', () => {
	it('selects the folder handed late when the viewer is in the field', async () => {
		await openDialog();
		expect(folder().value).toBe('');
		folder().focus();
		await handLate('/dl/late');
		expect(document.activeElement).toBe(folder());
		expect(selected).toEqual(['dl-dir-input=/dl/late']);
	});

	it('selects nothing when the viewer is elsewhere', async () => {
		await openDialog();
		button(m.download_mode_range())!.focus();
		await handLate('/dl/late');
		expect(selected).toEqual([]);
	});

	it('selects nothing for the folder written as the dialog opens', async () => {
		// A show of one video offers no choice of episodes: the dialog
		// opens with focus in the folder field.
		confirmProps.defaultDir = '/dl/known';
		await openDialog(true);
		await pause(50);
		expect(document.activeElement).toBe(folder());
		expect(folder().value).toBe('/dl/known');
		expect(selected).toEqual([]);
	});

	it('writes nothing over a folder the viewer typed first', async () => {
		await openDialog();
		folder().focus();
		folder().value = '/mine';
		folder().dispatchEvent(new Event('input', { bubbles: true }));
		confirmProps.defaultDir = '/dl/late';
		await pause(50);
		expect(folder().value).toBe('/mine');
		expect(selected).toEqual([]);
	});
});
