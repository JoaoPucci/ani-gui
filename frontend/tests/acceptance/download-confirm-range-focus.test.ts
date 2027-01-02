// Acceptance: the range the download dialog opens Range on, landing in a
// field the viewer is already in.
//
// Pressing Range asks the backend for the range to open on. The fields
// are empty and can be typed in meanwhile, and the answer is written
// into them when it lands, unless the viewer typed first. A viewer who
// clicked into From to type their own range, and had not typed yet when
// the answer landed, had what they typed next go after the written
// range: "4" after a From of 1 read 14. Now the field the viewer is in
// has what was written selected, so the next keystroke replaces it. A
// field the viewer is not in is left as it is.
//
// The acceptance DOM (happy-dom) keeps no selection on a number field,
// so the scenario records which fields were selected, and what each
// held then.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, type ComponentProps } from 'svelte';

import { API_BASE, server } from './setup';
import { fakeSteps } from '../../src/test/steps-fake';
import DownloadConfirm from '../../src/lib/components/DownloadConfirm.svelte';
import { __resetApiBaseForTests, type DownloadArgs } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const COUNT = 12;

let target: HTMLElement;
let dialog: ReturnType<typeof mount> | null = null;
let release: () => void = () => {};
let selected: string[] = [];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	// The opening range is held until the scenario lets it land.
	const held = new Promise<void>((r) => (release = r));
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			await held;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		})
	);
	selected = [];
	vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (
		this: HTMLInputElement
	) {
		selected.push(`${this.getAttribute('aria-label')}=${this.value}`);
	});
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	release();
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
	title: 'Focus Show',
	episode: '1',
	mode: 'sub',
	quality: 'best',
	episode_count: COUNT,
	kitsu_id: '92'
};

const button = (words: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		(b.textContent ?? '').includes(words)
	) ?? null;
const input = (label: string) =>
	target.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const fromLabel = m.download_range_from_aria_label();
const toLabel = m.download_range_to_aria_label();
const from = () => input(fromLabel)!;
const to = () => input(toLabel)!;
const busy = () => target.querySelector('.dl-row-eps')?.getAttribute('aria-busy') === 'true';

/** The show page's dialog, open on All, turned to Range with its
 *  opening range still out. */
async function rangeAsking() {
	dialog = mount(DownloadConfirm, {
		target,
		props: {
			open: true,
			args,
			defaultDir: '/dl',
			availableEpisodes: COUNT,
			showThisEpisode: false,
			onClose: () => {}
		} as ComponentProps<typeof DownloadConfirm>
	});
	await until(() => button(m.download_mode_range()) !== null, 'the dialog');
	button(m.download_mode_range())!.click();
	await until(() => input(fromLabel) !== null && busy(), 'Range asking for its range');
	expect([from().value, to().value]).toEqual(['', '']);
}

/** Lets the opening range land, and waits for it in the fields. */
async function land() {
	release();
	await until(() => !busy() && to().value === String(COUNT), 'the opening range');
	await pause(20);
}

describe('download dialog — the opening range lands in the field the viewer is in', () => {
	it('selects From when the viewer is in it, holding the range written', async () => {
		await rangeAsking();
		from().focus();
		await land();
		expect(document.activeElement).toBe(from());
		expect(selected).toEqual([`${fromLabel}=1`]);
	});

	it('selects To when the viewer is in it, and leaves From alone', async () => {
		await rangeAsking();
		to().focus();
		await land();
		expect(selected).toEqual([`${toLabel}=${COUNT}`]);
	});

	it('selects nothing when the viewer is elsewhere', async () => {
		await rangeAsking();
		button(m.download_mode_range())!.focus();
		await land();
		expect(from().value).toBe('1');
		expect(selected).toEqual([]);
	});

	it('writes nothing over a range the viewer typed first', async () => {
		await rangeAsking();
		from().focus();
		from().value = '4';
		from().dispatchEvent(new Event('input', { bubbles: true }));
		release();
		await until(() => !busy(), 'the ask to end');
		await pause(50);
		expect(from().value).toBe('4');
		expect(to().value).toBe('');
		expect(selected).toEqual([]);
	});
});
