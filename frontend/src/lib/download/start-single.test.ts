// A download of a show of one video names no episode in its row's
// failure: the episode verdict, an episode that cannot be played now
// and one with no dub, whether or not wording it with the other audio
// worked.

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

// Every message reads as its own key, so a case tells which message a
// surface chose even while two keys hold the same words.
vi.mock('$lib/paraglide/messages', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/paraglide/messages')>();
	const keyed = Object.fromEntries(Object.keys(real.m).map((key) => [key, () => key]));
	return { ...keyed, m: keyed };
});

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

beforeEach(() => {
	for (const fn of Object.values(storeMock.downloadStore)) fn.mockReset();
	apiMock.downloadStream.mockReset();
	apiMock.availabilityBatch.mockReset();
	apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
	storeMock.downloadStore.add.mockReturnValue('dl-1');
	broken.wording = null;
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function failsWith(payload: object, single: boolean | undefined): Promise<void> {
	apiMock.downloadStream.mockRejectedValueOnce(errorEnvelope(payload as never));
	startDownload({ ...baseArgs, single });
	await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
}

describe('startDownload — a show of one video', () => {
	it('names no episode in the episode verdict', async () => {
		await failsWith({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' }, true);
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			m.play_play_failure_episode_unavailable_single()
		);
	});

	it('names no episode in the verdict when wording it with the other audio throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		broken.wording = new Error('the cache cannot be asked');
		await failsWith({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' }, true);
		await vi.waitFor(() =>
			expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
				'dl-1',
				m.play_play_failure_episode_unavailable_single()
			)
		);
	});

	it('names no episode when it cannot be played now or has no dub', async () => {
		await failsWith({ kind: 'not_playable_now', key: 'error.play.not_playable_now' }, true);
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			m.play_play_failure_not_playable_now_single()
		);
		storeMock.downloadStore.markError.mockReset();
		await failsWith({ kind: 'no_dub', key: 'error.play.no_dub', sub_served: false }, true);
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			m.play_play_failure_no_dub_single()
		);
	});

	it('names no episode when its session is no longer valid', async () => {
		await failsWith({ kind: 'invalid_token', key: 'error.stream.invalid_token' }, true);
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			m.play_play_failure_invalid_token_single()
		);
	});

	it('marks its row as a show of one video', async () => {
		await failsWith({ kind: 'invalid_token', key: 'error.stream.invalid_token' }, true);
		expect(storeMock.downloadStore.add).toHaveBeenCalledWith(
			expect.objectContaining({ single: true })
		);
	});

	it('keeps the copy of a show of episodes otherwise', async () => {
		await failsWith({ kind: 'not_playable_now', key: 'error.play.not_playable_now' }, undefined);
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			m.backend_error_play_not_playable_now()
		);
	});
});
