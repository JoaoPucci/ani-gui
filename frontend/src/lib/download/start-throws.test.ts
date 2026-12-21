// A download's failure nobody holds the promise of: startDownload
// starts it with `void`, and a step of its failure handling that
// throws settles the row as failed, logged once, rather than leaving
// it spinning on a download that is over.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storeMock = vi.hoisted(() => ({
	downloadStore: {
		add: vi.fn(),
		markQueued: vi.fn(),
		markActive: vi.fn(),
		setProgress: vi.fn(),
		markDone: vi.fn(),
		markError: vi.fn(),
		dismiss: vi.fn()
	}
}));
vi.mock('./store.svelte', () => storeMock);

const apiMock = vi.hoisted(() => ({
	downloadStream: vi.fn(),
	availabilityBatch: vi.fn()
}));
vi.mock('$lib/api', () => apiMock);

vi.mock('./queue', () => ({
	downloadQueue: {
		run: (task: () => Promise<unknown>, opts: { onStart: () => void }) => {
			opts.onStart();
			return task();
		}
	}
}));

const failureStoreMock = vi.hoisted(() => ({
	downloadFailureStore: { show: vi.fn(), dismiss: vi.fn() }
}));
vi.mock('./failure-store.svelte', () => failureStoreMock);

// The step a case breaks: the wording of the episode verdict, which
// waits on the availability cache.
const broken = vi.hoisted(() => ({ wording: null as Error | null }));
vi.mock('$lib/play/other-audio', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/other-audio')>();
	return {
		...real,
		describePlayFailureFromCache: (
			...args: Parameters<typeof real.describePlayFailureFromCache>
		) =>
			broken.wording ? Promise.reject(broken.wording) : real.describePlayFailureFromCache(...args)
	};
});

import { startDownload } from './start';
import { describeDownloadFailure } from './failure-copy';
import { m } from '$lib/paraglide/messages';
import { errorEnvelope } from '$lib/testing/wire-answers';

const baseArgs = {
	title: 'Demon Slayer',
	episode: '5',
	mode: 'sub',
	quality: '1080',
	destDir: '/tmp/dl',
	kitsu_id: '40684'
};

let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	for (const fn of Object.values(storeMock.downloadStore)) fn.mockReset();
	failureStoreMock.downloadFailureStore.show.mockReset();
	apiMock.downloadStream.mockReset();
	apiMock.availabilityBatch.mockReset();
	apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
	storeMock.downloadStore.add.mockReturnValue('dl-1');
	broken.wording = null;
	escaped = [];
	process.on('unhandledRejection', note);
});

afterEach(() => {
	process.off('unhandledRejection', note);
	vi.restoreAllMocks();
});

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('startDownload — a throw in its failure handling', () => {
	it('shows the episode verdict plainly when wording it with the other audio throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the cache cannot be asked');
		broken.wording = thrown;
		apiMock.downloadStream.mockRejectedValueOnce(
			errorEnvelope({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		startDownload(baseArgs);
		await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(storeMock.downloadStore.markError).toHaveBeenCalledExactlyOnceWith(
			'dl-1',
			m.play_play_failure_episode_unavailable()
		);
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('marks the row failed when routing a failure to its own surface throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the install notice cannot open');
		failureStoreMock.downloadFailureStore.show.mockImplementationOnce(() => {
			throw thrown;
		});
		const missing = errorEnvelope({
			kind: 'ffmpeg_missing',
			key: 'error.download.ffmpeg_missing'
		});
		apiMock.downloadStream.mockRejectedValueOnce(missing);
		startDownload(baseArgs);
		await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(storeMock.downloadStore.markError).toHaveBeenCalledExactlyOnceWith(
			'dl-1',
			describeDownloadFailure(missing)
		);
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});
