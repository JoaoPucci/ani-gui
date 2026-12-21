// Acceptance: a download dialog in Range when the episodes it offers go
// to be checked again.
//
// The show page tells its dialog while the page's check is out
// (`countPending`). A dialog already in Range, holding the range the
// backend opened it on, then lets go of it: From and To are empty and
// take nothing, no total shows and Start download waits, since the count
// the check brings could take that range back. Once the check is in
// with the same count, Range asks for its opening range afresh. A range
// the viewer typed is theirs: it stays through the check, and only the
// count it brings can refuse it. All, off while no count is known, says
// the dialog is checking until then.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';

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
	confirmProps.countUnchecked = false;
	confirmProps.availableEpisodes = COUNT;
	confirmProps.defaultDir = '/dl';
	confirmProps.quality = 'best';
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/** The dialog mounted over `confirmProps`, for a show Kitsu announces
 *  `announced` episodes of (null when it names no count). */
async function openDialog(announced: number | null, showThisEpisode = false) {
	// The same object until one of its fields changes, as the pages hand it.
	let handed: DownloadArgs = { ...args, episode_count: announced ?? undefined };
	dialog = mount(DownloadConfirm, {
		target,
		props: {
			get open() {
				return confirmProps.open;
			},
			set open(v: boolean) {
				confirmProps.open = v;
			},
			get args() {
				if (handed.quality !== confirmProps.quality)
					handed = { ...handed, quality: confirmProps.quality };
				return handed;
			},
			get defaultDir() {
				return confirmProps.defaultDir;
			},
			get availableEpisodes() {
				return confirmProps.availableEpisodes;
			},
			showThisEpisode,
			get countPending() {
				return confirmProps.countPending;
			},
			get countUnchecked() {
				return confirmProps.countUnchecked;
			},
			onClose: () => (confirmProps.open = false)
		} as ComponentProps<typeof DownloadConfirm>
	});
	await until(() => button(m.download_mode_range()) !== null, 'the dialog');
}

/** What All's tooltip says, or null while it has none. */
const allTip = () => target.querySelector('[role="tooltip"]')?.textContent?.trim() ?? null;

describe('download dialog — Range when the episodes offered are checked again', () => {
	it('lets go of its range while the check is out, and asks afresh once it is in', async () => {
		await openDialog(COUNT);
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
		await pause(50);
		expect(asked).toBe(before + 1);
		expect(from().value).toBe('1');
		expect(from().disabled).toBe(false);
		expect(button(m.download_button_confirm())!.disabled).toBe(false);
	});
});

describe('download dialog — the opening ranges asked around a check', () => {
	// An opening range asked while the check is out is for nobody: the
	// dialog writes no answer until the check is in, and asks afresh then.
	// So nothing is asked meanwhile, and the check's landing asks once.
	it('asks once, when the check lands, for a Range chosen while it was out', async () => {
		confirmProps.countPending = true;
		await openDialog(COUNT);
		button(m.download_mode_range())!.click();
		await until(() => to() !== null, 'the range inputs');
		await pause(50);
		expect(asked).toBe(0);
		expect([from().value, to().value]).toEqual(['', '']);
		expect(target.textContent).toContain(m.download_range_checking());

		confirmProps.countPending = false;
		await until(() => to().value === String(COUNT), 'the opening range');
		await pause(50);
		expect(asked).toBe(1);
		expect(from().value).toBe('1');
	});

	it('asks once for a dialog the check going out turned to Range', async () => {
		// The count known until then goes with the check: All has none to
		// offer, and the dialog opens again in Range.
		await openDialog(null);
		expect(button(m.download_mode_all())!.getAttribute('aria-pressed')).toBe('true');
		confirmProps.availableEpisodes = null;
		confirmProps.countPending = true;
		await until(() => to() !== null, 'the range inputs');
		await pause(50);
		expect(asked).toBe(0);
		expect([from().value, to().value]).toEqual(['', '']);

		confirmProps.countPending = false;
		await until(() => to().value === '10', 'the opening range');
		await pause(50);
		expect(asked).toBe(1);
	});

	it('asks nothing when the count the check brings opens the dialog on All', async () => {
		confirmProps.availableEpisodes = null;
		confirmProps.countPending = true;
		await openDialog(null);
		confirmProps.availableEpisodes = COUNT;
		confirmProps.countPending = false;
		await until(
			() => button(m.download_mode_all())!.getAttribute('aria-pressed') === 'true',
			'the dialog on All'
		);
		await pause(50);
		expect(asked).toBe(0);
	});
});

describe('download dialog — what the page reads late', () => {
	const folder = () => target.querySelector<HTMLInputElement>('#dl-dir-input')!;

	it('fills in the default folder read after it opened, asking for no range again', async () => {
		confirmProps.availableEpisodes = null;
		confirmProps.defaultDir = '';
		await openDialog(null);
		await until(() => to()?.value === '10', 'the opening range');
		expect(asked).toBe(1);
		confirmProps.defaultDir = '/late';
		await until(() => folder().value === '/late', 'the folder');
		await pause(50);
		expect(asked).toBe(1);
		expect([from().value, to().value]).toEqual(['1', '10']);
	});

	it('keeps the folder the viewer typed when the check brings another count', async () => {
		await openDialog(COUNT);
		folder().value = '/mine';
		folder().dispatchEvent(new Event('input', { bubbles: true }));
		confirmProps.countPending = true;
		await until(() => target.textContent!.includes(m.download_range_checking()), 'the check');
		confirmProps.availableEpisodes = COUNT - 1;
		confirmProps.countPending = false;
		await until(
			() => button(m.download_mode_all())!.textContent!.includes(String(COUNT - 1)),
			'the count of the check'
		);
		expect(folder().value).toBe('/mine');
	});

	it.each([
		['the default folder is read', () => (confirmProps.defaultDir = '/late')],
		['the Settings name another quality', () => (confirmProps.quality = '720')]
	])('keeps the folder the viewer typed when %s after it', async (_what, land) => {
		confirmProps.defaultDir = '';
		await openDialog(COUNT);
		folder().value = '/mine';
		folder().dispatchEvent(new Event('input', { bubbles: true }));
		land();
		await pause(50);
		expect(folder().value).toBe('/mine');

		// Opened again, the dialog names the folder the page hands it.
		button(m.download_button_cancel())!.click();
		await until(() => folder() === null, 'the dialog to close');
		confirmProps.defaultDir = '/next';
		confirmProps.open = true;
		await until(() => folder() !== null, 'the dialog again');
		expect(folder().value).toBe('/next');
	});

	it('keeps the Range the viewer chose when the default folder is read after it', async () => {
		confirmProps.defaultDir = '';
		await openDialog(COUNT);
		button(m.download_mode_range())!.click();
		await until(() => to()?.value === String(COUNT), 'the opening range');
		confirmProps.defaultDir = '/late';
		await until(() => folder().value === '/late', 'the folder');
		expect(button(m.download_mode_range())!.getAttribute('aria-pressed')).toBe('true');
		expect(asked).toBe(1);
	});

	it.each([
		['Range', 'the show page', false, m.download_mode_range],
		['Range', 'the player', true, m.download_mode_range],
		['All', 'the player', true, m.download_mode_all]
	])(
		'keeps %s, as the viewer chose, when the Settings name another quality, on %s',
		async (_mode, _page, showThisEpisode, label) => {
			await openDialog(COUNT, showThisEpisode);
			button(label())!.click();
			await pause(50);
			expect(button(label())!.getAttribute('aria-pressed')).toBe('true');
			const before = asked;
			confirmProps.quality = '720';
			await pause(50);
			expect(button(label())!.getAttribute('aria-pressed')).toBe('true');
			expect(asked).toBe(before);
		}
	);

	it('keeps the question still out when the quality the Settings name lands', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				asked += 1;
				const body = (await request.json()) as StepsAsks;
				await held;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		);
		confirmProps.availableEpisodes = null;
		await openDialog(null);
		await until(() => asked === 1, 'the opening range to be asked');
		confirmProps.quality = '720';
		await pause(50);
		expect([from().value, to().value]).toEqual(['', '']);
		release();
		await until(() => to().value === '10', 'the opening range');
		await pause(50);
		expect(asked).toBe(1);
	});
});

describe('download dialog — a range the viewer typed', () => {
	const type = (el: HTMLInputElement, value: string) => {
		el.value = value;
		el.dispatchEvent(new Event('input', { bubbles: true }));
	};
	const chosen = (label: string) => button(label)!.getAttribute('aria-pressed') === 'true';

	it.each([
		['a count lands', () => (confirmProps.availableEpisodes = COUNT)],
		['the Settings name another quality', () => (confirmProps.quality = '720')]
	])('stays when %s', async (_what, land) => {
		confirmProps.availableEpisodes = null;
		await openDialog(null);
		await until(() => to()?.value === '10', 'the opening range');
		type(from(), '3');
		type(to(), '5');
		land();
		await pause(50);
		expect(chosen(m.download_mode_range())).toBe(true);
		expect([from().value, to().value]).toEqual(['3', '5']);
		expect(asked).toBe(1);
	});

	/** The dialog in Range on `COUNT` episodes, the viewer's `first` to
	 *  `last` in it, and the check of another audio out. */
	async function typeThenCheck(first: string, last: string, showThisEpisode = false) {
		await openDialog(COUNT, showThisEpisode);
		button(m.download_mode_range())!.click();
		await until(() => to()?.value === String(COUNT), 'the opening range');
		type(from(), first);
		type(to(), last);
		// The count known until then goes with the check.
		confirmProps.availableEpisodes = null;
		confirmProps.countPending = true;
		await pause(50);
	}
	const confirm = () => button(m.download_button_confirm())!;
	const error = () => target.querySelector('[role="alert"]')?.textContent?.trim() ?? null;

	it.each([
		['the show page', false],
		['the player', true]
	])('stays while the episodes are checked again, and after, on %s', async (_page, showThis) => {
		await typeThenCheck('3', '5', showThis);
		expect(chosen(m.download_mode_range())).toBe(true);
		expect([from().value, to().value]).toEqual(['3', '5']);
		// The viewer can go on typing: nothing takes the range back.
		expect([from().disabled, to().disabled]).toEqual([false, false]);
		// Start download waits for the check, and nothing is asked for.
		expect(confirm().disabled).toBe(true);
		expect(confirm().getAttribute('aria-busy')).toBe('true');
		expect(target.textContent).toContain(m.download_range_checking());
		expect(asked).toBe(1);
		type(to(), '6');

		confirmProps.availableEpisodes = COUNT - 1;
		confirmProps.countPending = false;
		await until(() => !confirm().disabled, 'Start download');
		await pause(50);
		expect(chosen(m.download_mode_range())).toBe(true);
		expect([from().value, to().value]).toEqual(['3', '6']);
		expect(error()).toBeNull();
		expect(asked).toBe(1);
	});

	it('is refused, still in Range, when the count the check brings ends before it', async () => {
		await typeThenCheck('3', '20');
		expect(error()).toBeNull();
		confirmProps.availableEpisodes = 12;
		confirmProps.countPending = false;
		await until(() => error() !== null, 'the error');
		expect(error()).toBe(m.download_range_error_end_over_max({ max: '12' }));
		expect(chosen(m.download_mode_range())).toBe(true);
		expect([from().value, to().value]).toEqual(['3', '20']);
		expect(confirm().disabled).toBe(true);
		expect(confirm().getAttribute('aria-busy')).toBeNull();
	});

	it('is let go of when the viewer leaves Range while the check is out', async () => {
		await typeThenCheck('3', '5');
		button(m.download_mode_all())!.click();
		await until(() => to() === null, 'All');
		button(m.download_mode_range())!.click();
		await until(() => to() !== null, 'Range');
		expect([from().value, to().value]).toEqual(['', '']);
		expect([from().disabled, to().disabled]).toEqual([true, true]);
		confirmProps.countPending = false;
		await until(() => to().value === String(COUNT), 'the opening range asked afresh');
	});

	it('is gone once the dialog is closed, or the viewer left Range', async () => {
		confirmProps.availableEpisodes = null;
		await openDialog(null);
		await until(() => to()?.value === '10', 'the opening range');
		type(to(), '5');
		button(m.download_button_cancel())!.click();
		await until(() => to() === null, 'the dialog to close');
		confirmProps.open = true;
		await until(() => to()?.value === '10', 'the opening range again');
		// Nothing typed since: a count opens the dialog on All.
		confirmProps.availableEpisodes = COUNT;
		await until(() => chosen(m.download_mode_all()), 'the dialog on All');
		button(m.download_mode_range())!.click();
		await until(() => to()?.value === String(COUNT), 'the opening range of the count');
		type(to(), '5');
		button(m.download_mode_all())!.click();
		await until(() => to() === null, 'All');
		button(m.download_mode_range())!.click();
		await until(() => to()?.value === String(COUNT), 'the opening range asked afresh');
		// Nothing typed since: another count fills Range afresh.
		confirmProps.availableEpisodes = COUNT + 1;
		await until(() => to().value === String(COUNT + 1), 'the opening range of the new count');
	});
});

describe('download dialog — a Range the viewer pressed, as the count moves', () => {
	const chosen = (label: string) => button(label)!.getAttribute('aria-pressed') === 'true';
	const confirm = () => button(m.download_button_confirm())!;
	const both: [string, boolean][] = [
		['the show page', false],
		['the player', true]
	];

	/** The opening ranges, each held until `answer`. The backend opens a
	 *  download on episode 2, so a range the dialog made up shows. */
	function holdRanges() {
		const out: (() => void)[] = [];
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				asked += 1;
				const body = (await request.json()) as StepsAsks;
				await new Promise<void>((r) => out.push(r));
				const steps = fakeSteps(body.asks).map((s) => ({
					...s,
					download: { ...s.download, from: 2 }
				}));
				return HttpResponse.json<{ steps: Steps[] }>({ steps });
			})
		);
		return { answer: () => out.splice(0).forEach((end) => end()), waiting: () => out.length };
	}

	const moves: [string, number | null, number | null][] = [
		['comes', null, COUNT],
		['grows', COUNT, COUNT + 10],
		['shrinks', COUNT, 12],
		['goes', COUNT, null]
	];
	const cases = both.flatMap(([where, showThis]) =>
		moves.map(([how, before, after]) => ({ how, where, showThis, before, after }))
	);

	it.each(cases)(
		'stays, filled with the range asked for it, when a count $how, on $where',
		async ({ showThis, before, after }) => {
			const ranges = holdRanges();
			confirmProps.availableEpisodes = before;
			await openDialog(null, showThis);
			// Pressed, even where the dialog opened on it by itself.
			button(m.download_mode_range())!.click();
			await until(() => ranges.waiting() === 1, 'the opening range to be asked');
			ranges.answer();
			await until(() => to()?.value === String(before ?? 10), 'the opening range');

			confirmProps.availableEpisodes = after;
			flushSync();
			// Start download takes nothing the inputs do not show.
			expect(confirm().disabled).toBe(true);
			expect([from().value, to().value]).toEqual(['', '']);
			await until(() => ranges.waiting() === 1, 'the range of the new count to be asked');
			expect(chosen(m.download_mode_range())).toBe(true);
			expect(confirm().disabled).toBe(true);
			expect(confirm().getAttribute('aria-busy')).toBe('true');
			ranges.answer();
			await until(() => to().value === String(after ?? 10), 'the range of the new count');
			expect(from().value).toBe('2');
			expect(chosen(m.download_mode_range())).toBe(true);
			expect(confirm().disabled).toBe(false);
			await pause(50);
			expect(asked).toBe(2);
		}
	);

	it('is the only Range that stays: one the dialog opened on turns to All', async () => {
		confirmProps.availableEpisodes = null;
		await openDialog(null);
		await until(() => to()?.value === '10', 'the opening range');
		confirmProps.availableEpisodes = COUNT;
		await until(() => chosen(m.download_mode_all()), 'the dialog on All');
		await pause(50);
		expect(asked).toBe(1);
	});

	it('is forgotten once the dialog is closed', async () => {
		confirmProps.availableEpisodes = null;
		await openDialog(null);
		button(m.download_mode_range())!.click();
		button(m.download_button_cancel())!.click();
		await until(() => to() === null, 'the dialog to close');
		confirmProps.open = true;
		await until(() => to()?.value === '10', 'the opening range');
		confirmProps.availableEpisodes = COUNT;
		await until(() => chosen(m.download_mode_all()), 'the dialog on All');
	});
});

describe('download dialog — why All is off', () => {
	// All needs a count. While the check that may bring one is out, the
	// dialog says it is checking; only once the check is in without one
	// does it say All is off for the show.
	it.each([
		['the show page', false],
		['the player', true]
	])('says it is checking while the check is out, on %s', async (_page, showThisEpisode) => {
		confirmProps.availableEpisodes = null;
		confirmProps.countPending = true;
		await openDialog(null, showThisEpisode);
		expect(button(m.download_mode_all())!.getAttribute('aria-disabled')).toBe('true');
		expect(allTip()).toBe(m.download_range_checking());

		confirmProps.countPending = false;
		await until(() => allTip() !== m.download_range_checking(), 'the check to be in');
		expect(button(m.download_mode_all())!.getAttribute('aria-disabled')).toBe('true');
		expect(allTip()).toBe(m.download_disabled_all_tooltip());
	});

	it.each([
		['the show page', false],
		['the player', true]
	])('says it could not check, once the check failed, on %s', async (_page, showThisEpisode) => {
		confirmProps.availableEpisodes = null;
		confirmProps.countPending = true;
		confirmProps.countUnchecked = true;
		await openDialog(null, showThisEpisode);
		// While it is asked again, it is checking.
		expect(allTip()).toBe(m.download_range_checking());
		confirmProps.countPending = false;
		await until(() => allTip() !== m.download_range_checking(), 'the check to be over');
		expect(allTip()).toBe(m.download_range_unchecked());
		expect(button(m.download_mode_all())!.getAttribute('aria-disabled')).toBe('true');
	});

	it('has no tooltip once the check brings a count', async () => {
		confirmProps.availableEpisodes = null;
		confirmProps.countPending = true;
		await openDialog(null);
		expect(allTip()).toBe(m.download_range_checking());
		confirmProps.availableEpisodes = COUNT;
		confirmProps.countPending = false;
		await until(() => allTip() === null, 'the tooltip to go');
		expect(button(m.download_mode_all())!.getAttribute('aria-disabled')).toBe('false');
	});
});
