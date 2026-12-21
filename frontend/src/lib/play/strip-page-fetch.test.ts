// The player starts each read of its episode strip with `void`. A step
// that throws (the pager answering a failure, the words for it) is
// logged once, nothing rejects, the strip is not left loading, and a
// read that failed shows the strip's failure note, in plain words when
// wording it throws.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { m } from '$lib/paraglide/messages';
import { fetchStripPage, type StripPageFetch } from './strip-page-fetch';

afterEach(() => vi.restoreAllMocks());

function strip(over: Partial<StripPageFetch<number>> = {}) {
	const seen = {
		landed: [] as number[][],
		notes: [] as string[],
		loading: [] as boolean[],
		retries: 0
	};
	const f: StripPageFetch<number> = {
		gen: 1,
		initial: false,
		pager: {
			completed: () => true,
			failed: () => ({ surface: true, retry: { fetch: false } }),
			isCurrent: () => true
		},
		read: async () => {
			throw new Error('the read failed');
		},
		land: (rows) => seen.landed.push(rows),
		retry: () => (seen.retries += 1),
		fail: (words) => seen.notes.push(words),
		describe: () => 'the read failed, worded',
		setLoading: (b) => seen.loading.push(b),
		...over
	};
	return { f, seen };
}
const boom = (what: string) => () => {
	throw new Error(`${what} threw`);
};

describe('a strip read whose failure handling throws', () => {
	it('shows the note in plain words when wording the failure throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { f, seen } = strip({ describe: boom('describe') });
		await expect(fetchStripPage(f)).resolves.toBeUndefined();
		expect(seen.notes).toEqual([m.errors_reason_generic()]);
		expect(seen.loading.at(-1)).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('shows the note, and stops loading, when the pager answering the failure throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { f, seen } = strip();
		f.pager.failed = boom('failed');
		await expect(fetchStripPage(f)).resolves.toBeUndefined();
		expect(seen.notes).toEqual([m.errors_reason_generic()]);
		expect(seen.loading.at(-1)).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('shows no note for a read the pager no longer counts current', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { f, seen } = strip();
		f.pager.failed = boom('failed');
		f.pager.isCurrent = () => false;
		await fetchStripPage(f);
		expect(seen.notes).toEqual([]);
		expect(seen.loading).toEqual([true]);
	});

	it('shows the note, in plain words, when landing the rows it read throws', async () => {
		// As the read's catch did before the read moved here: a strip
		// with no rows and no note reads as still loading.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { f, seen } = strip({ read: async () => [1, 2], land: boom('land'), initial: true });
		await expect(fetchStripPage(f)).resolves.toBeUndefined();
		expect(seen.notes).toEqual([m.errors_reason_generic()]);
		expect(seen.loading.at(-1)).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('shows the note when asking the pager whether the read completed throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { f, seen } = strip({ read: async () => [1, 2] });
		f.pager.completed = boom('completed');
		await fetchStripPage(f);
		expect(seen.notes).toEqual([m.errors_reason_generic()]);
	});

	it('never rejects, and never leaves a current strip loading (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<'none' | 'failed' | 'describe' | 'land' | 'fail'>(
					'none',
					'failed',
					'describe',
					'land',
					'fail'
				),
				fc.boolean(),
				async (broken, readFails) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const { f, seen } = strip(readFails ? {} : { read: async () => [1, 2] });
						if (broken === 'failed') f.pager.failed = boom('failed');
						if (broken === 'describe') f.describe = boom('describe');
						if (broken === 'land') f.land = boom('land');
						if (broken === 'fail') f.fail = boom('fail');
						await expect(fetchStripPage(f)).resolves.toBeUndefined();
						expect(seen.loading.at(-1)).toBe(false);
						// A read that failed, or rows that could not be landed,
						// leave the strip its note.
						if ((readFails || broken === 'land') && broken !== 'fail')
							expect(seen.notes.length).toBeGreaterThan(0);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
