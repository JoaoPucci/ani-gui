// A download of a show of one video names no episode in what its row
// reports: still looking, and the video unavailable to it. A download
// of a show of episodes keeps its own sentence.

import { describe, expect, it, vi } from 'vitest';

// Every message reads as its own key, so a case tells which message a
// report chose even while two keys hold the same words.
vi.mock('$lib/paraglide/messages', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/paraglide/messages')>();
	const keyed = Object.fromEntries(Object.keys(real.m).map((key) => [key, () => key]));
	return { ...keyed, m: keyed };
});

import { m } from '$lib/paraglide/messages';
import { progressTitle, reportText } from './report-copy';
import { rowState } from './row-state';
import type { DownloadItem, ProgressStatus } from './store.svelte';

const stillLooking: ProgressStatus = { key: 'still_looking', path: null };
const unavailable: ProgressStatus = { key: 'unavailable', path: '1' };
const alreadyHere: ProgressStatus = { key: 'already_here', path: null };

function item(over: Partial<DownloadItem>): DownloadItem {
	return {
		id: 'dl-1',
		title: 'A Film',
		episode: '1',
		mode: 'sub',
		quality: '1080',
		destDir: '/dl',
		status: 'active',
		progress: null,
		error: null,
		startedAt: 0,
		abort: null,
		unseen: false,
		rangeTotal: null,
		currentEp: null,
		progressStatus: null,
		speed: null,
		...over
	};
}

describe('the reports of a download of a show of one video', () => {
	it('say it is still looking without naming an episode', () => {
		expect(reportText(stillLooking, true)).toBe(m.download_status_still_looking_single());
		expect(reportText(stillLooking)).toBe(m.download_status_still_looking());
	});

	it('say the video is not available without naming an episode', () => {
		expect(reportText(unavailable, true)).toBe(m.download_status_unavailable_single());
		expect(reportText(unavailable)).toBe(m.download_status_unavailable({ episode: '1' }));
	});

	it('say the video is already in the folder without naming an episode', () => {
		expect(reportText(alreadyHere, true)).toBe(m.download_status_already_here_single());
		expect(reportText(alreadyHere)).toBe(m.download_status_already_here());
	});

	it("are worded for the row's show on every surface of the row", () => {
		const film = item({ single: true, progressStatus: stillLooking });
		expect(progressTitle(film)).toBe(m.download_status_still_looking_single());
		expect(rowState(film).note).toBe(m.download_status_still_looking_single());
		const skipping = item({ single: true, progressStatus: unavailable });
		expect(progressTitle(skipping)).toBe(m.download_status_unavailable_single());
		const series = item({ progressStatus: stillLooking });
		expect(progressTitle(series)).toBe(m.download_status_still_looking());
	});
});
