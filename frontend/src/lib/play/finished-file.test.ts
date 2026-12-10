// Finishing a file that holds several episodes: the backend records the
// last of them, and the trackers are told it.

import { describe, expect, it, vi } from 'vitest';
import type { PlayArgs } from '$lib/api';
import { finishFile, type FinishedFile } from './finished-file';

const ARGS: PlayArgs = { title: 'Gintama', episode: '1', mode: 'sub', kitsu_id: '7' };

function file(over: Partial<FinishedFile> = {}): FinishedFile {
	return {
		args: ARGS,
		showId: '7',
		covers: 2,
		mirror: true,
		seriesTotal: 12,
		seriesFinished: true,
		...over
	};
}

describe('finishFile', () => {
	it('records the last episode the file holds and sets the trackers to it', async () => {
		const finished = vi.fn(async () => ({ marked: 2 }));
		const syncTrackers = vi.fn(async () => {});
		expect(await finishFile(file(), { finished, syncTrackers })).toBe(2);
		expect(finished).toHaveBeenCalledWith(ARGS);
		expect(syncTrackers).toHaveBeenCalledWith('7', 2, 12, true);
	});

	it('asks nothing for a file of one episode', async () => {
		const finished = vi.fn(async () => ({ marked: 2 }));
		const syncTrackers = vi.fn(async () => {});
		expect(await finishFile(file({ covers: null }), { finished, syncTrackers })).toBeNull();
		expect(finished).not.toHaveBeenCalled();
		expect(syncTrackers).not.toHaveBeenCalled();
	});

	it('writes nothing to the trackers when the backend recorded nothing, or it failed', async () => {
		const syncTrackers = vi.fn(async () => {});
		const none = vi.fn(async () => ({ marked: null }));
		expect(await finishFile(file(), { finished: none, syncTrackers })).toBeNull();
		const failing = vi.fn(() => Promise.reject(new Error('down')));
		expect(await finishFile(file(), { finished: failing, syncTrackers })).toBeNull();
		expect(syncTrackers).not.toHaveBeenCalled();
	});

	it('writes nothing to the trackers for a play that does not, and survives a tracker failure', async () => {
		const finished = vi.fn(async () => ({ marked: 2 }));
		const quiet = vi.fn(async () => {});
		expect(await finishFile(file({ mirror: false }), { finished, syncTrackers: quiet })).toBe(2);
		expect(quiet).not.toHaveBeenCalled();
		const broken = vi.fn(() => Promise.reject(new Error('tracker down')));
		expect(await finishFile(file(), { finished, syncTrackers: broken })).toBe(2);
	});
});
