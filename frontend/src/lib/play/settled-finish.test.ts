// A late settle in a session whose file was watched to its end: the
// file's last episode is what reaches the trackers, never its first.

import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	__resetFileEndsForTests,
	fileEndOf,
	noteFileEnd,
	settledFile,
	settledRecordOf,
	type FileEnd
} from './settled-finish';
import type { FinishedFile } from './finished-file';

/** Lets the answers already given reach what waits on them. */
const answered = () => new Promise((r) => setTimeout(r, 0));

describe('settledRecordOf', () => {
	it('records the play in a session whose file was not watched to its end', () => {
		expect(settledRecordOf(undefined)).toBe('play');
	});

	it('waits while the end is still asked', () => {
		// A record made now would be the play's first episode, sent after
		// the end recorded its last.
		expect(settledRecordOf({ state: 'asking' })).toBe('wait');
	});

	it("finishes the file again once its end recorded an episode, recording nothing of the play's first", () => {
		expect(settledRecordOf({ state: 'answered', marked: 2 })).toBe('finish');
	});

	it('records the play when the end recorded nothing, or failed', () => {
		// Nothing was recorded past the play's own episode: its record
		// sends no earlier one than the watch holds.
		expect(settledRecordOf({ state: 'answered', marked: null })).toBe('play');
	});

	it('is decided by the end alone (property)', () => {
		const ends: fc.Arbitrary<FileEnd | undefined> = fc.oneof(
			fc.constant(undefined),
			fc.constant({ state: 'asking' } as const),
			fc.record({
				state: fc.constant('answered' as const),
				marked: fc.option(fc.integer({ min: 2, max: 2000 }), { nil: null })
			})
		);
		fc.assert(
			fc.property(ends, (end) => {
				const expected =
					end === undefined
						? 'play'
						: end.state === 'asking'
							? 'wait'
							: end.marked === null
								? 'play'
								: 'finish';
				expect(settledRecordOf(end)).toBe(expected);
			})
		);
	});
});

describe('the file ends kept by session', () => {
	afterEach(() => __resetFileEndsForTests());

	it('is asking until the end answers, then the episode it recorded, and tells it once', async () => {
		let answer!: (marked: number | null) => void;
		const told = vi.fn();
		noteFileEnd('s-1', new Promise((r) => (answer = r)), told);
		await answered();
		expect(fileEndOf('s-1')).toEqual({ state: 'asking' });
		expect(told).not.toHaveBeenCalled();
		answer(2);
		await answered();
		expect(fileEndOf('s-1')).toEqual({ state: 'answered', marked: 2 });
		expect(told).toHaveBeenCalledOnce();
	});

	it('reads an end that failed as one that recorded nothing', async () => {
		noteFileEnd('s-1', Promise.reject(new Error('down')));
		await answered();
		expect(fileEndOf('s-1')).toEqual({ state: 'answered', marked: null });
	});

	it("keeps each session's latest end, apart from another session's, and a former end's answer changes nothing", async () => {
		let former!: (marked: number | null) => void;
		noteFileEnd('s-1', new Promise((r) => (former = r)));
		noteFileEnd('s-2', Promise.resolve(null));
		// The file played to its end again in the same session.
		noteFileEnd('s-1', new Promise(() => {}));
		former(2);
		await answered();
		expect(fileEndOf('s-1')).toEqual({ state: 'asking' });
		expect(fileEndOf('s-2')).toEqual({ state: 'answered', marked: null });
		expect(fileEndOf('s-3')).toBeUndefined();
	});

	it('logs a told callback that throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			noteFileEnd('s-1', Promise.resolve(2), () => {
				throw new Error('boom');
			});
			await answered();
			expect(fileEndOf('s-1')).toEqual({ state: 'answered', marked: 2 });
			expect(logged).toHaveBeenCalledOnce();
		} finally {
			logged.mockRestore();
		}
	});

	it('lets the oldest go past 64 sessions', () => {
		for (let i = 0; i <= 64; i++) noteFileEnd(`s-${i}`, Promise.resolve(2));
		expect(fileEndOf('s-0')).toBeUndefined();
		expect(fileEndOf('s-1')).toBeDefined();
		expect(fileEndOf('s-64')).toBeDefined();
	});

	it('forgets every end on reset', () => {
		noteFileEnd('s-1', Promise.resolve(2));
		__resetFileEndsForTests();
		expect(fileEndOf('s-1')).toBeUndefined();
	});
});

describe('settledFile', () => {
	const file = (over: Partial<FinishedFile> = {}): FinishedFile => ({
		args: { title: 'Gintama', episode: '1', mode: 'sub', guess_row: 'row-1', guess_id: '7' },
		showId: '7',
		episode: 1,
		covers: 2,
		mirror: true,
		seriesTotal: 201,
		seriesFinished: true,
		...over
	});

	it("records a guessed session's file as the show, with its Kitsu id, beside the card's row", () => {
		// The settle's record of the play put the Kitsu id on the card's
		// row: the file's end, made in its place, has to as well.
		expect(settledFile(file(), '7', true)?.args).toEqual({
			title: 'Gintama',
			episode: '1',
			mode: 'sub',
			guess_row: 'row-1',
			guess_id: '7',
			kitsu_id: '7'
		});
	});

	it('keeps what the trackers are told as the file was built', () => {
		for (const mirror of [true, false]) {
			const settled = settledFile(file({ mirror }), '7', true);
			expect(settled).toMatchObject({ mirror, showId: '7', episode: 1, covers: 2 });
		}
	});

	it('is nothing for no file', () => {
		expect(settledFile(null, '7', true)).toBeNull();
	});
});
