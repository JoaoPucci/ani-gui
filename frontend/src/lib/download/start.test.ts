import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mocks must be declared before the module under test is imported.
// Vitest hoists vi.mock to the top of the file, so the relative
// imports inside `start.ts` resolve to these stubs at load time.

const apiMock = vi.hoisted(() => ({
	downloadStream: vi.fn<typeof Api.downloadStream>(),
	availabilityBatch: vi.fn<typeof Api.availabilityBatch>(),
	availabilityOtherAudio: vi.fn<typeof Api.availabilityOtherAudio>()
}));
vi.mock('$lib/api', () => apiMock);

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

// The queue stands aside here: these cases are about what the start
// path does with a download's answer, and several leave a download
// running forever, which against the real queue would hold its slots
// for every case after. How many run at once is the queue's own spec
// (queue.test.ts) and the dock's acceptance case.
vi.mock('./queue', () => ({
	downloadQueue: {
		run: (task: () => Promise<unknown>, opts: { onStart: () => void }) => {
			opts.onStart();
			return task();
		}
	}
}));

const failureStoreMock = vi.hoisted(() => ({
	downloadFailureStore: {
		show: vi.fn(),
		dismiss: vi.fn()
	}
}));
vi.mock('./failure-store.svelte', () => failureStoreMock);

import { startDownload } from './start';
import { describeDownloadFailure } from './failure-copy';
import { m } from '$lib/paraglide/messages';
import { describeError, describePlayFailure } from '$lib/play/error-copy';

import type * as Api from '$lib/api';
import type { AniErrorPayload, AvailabilityBatchResponse } from '$lib/api';
import { otherAudioThrough } from '../../test/steps-fake';
import { errorEnvelope, malformedAs } from '$lib/testing/wire-answers';
const baseArgs = {
	title: 'Demon Slayer',
	episode: '5',
	mode: 'sub',
	quality: '1080',
	destDir: '/tmp/dl'
};

describe('startDownload', () => {
	beforeEach(() => {
		storeMock.downloadStore.add.mockReset();
		storeMock.downloadStore.markActive.mockReset();
		storeMock.downloadStore.markQueued.mockReset();
		storeMock.downloadStore.setProgress.mockReset();
		storeMock.downloadStore.markDone.mockReset();
		storeMock.downloadStore.markError.mockReset();
		storeMock.downloadStore.dismiss.mockReset();
		failureStoreMock.downloadFailureStore.show.mockReset();
		failureStoreMock.downloadFailureStore.dismiss.mockReset();
		apiMock.downloadStream.mockReset();
		apiMock.availabilityBatch.mockReset();
		apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
		// The backend's other-audio route reads what its batch read
		// answers (offer/steps.rs), answered by the fake of it.
		apiMock.availabilityOtherAudio.mockReset();
		apiMock.availabilityOtherAudio.mockImplementation(otherAudioThrough(apiMock.availabilityBatch));
		// add() returns the new id; default to a known one so each
		// test can assert the lifecycle calls happened against it.
		storeMock.downloadStore.add.mockReturnValue('dl-1');
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('adds a row, marks it active, and returns the id', async () => {
		apiMock.downloadStream.mockResolvedValueOnce({ dest_dir: '/tmp/dl' });
		const id = startDownload(baseArgs);
		expect(id).toBe('dl-1');
		expect(storeMock.downloadStore.add).toHaveBeenCalledWith({
			title: 'Demon Slayer',
			episode: '5',
			mode: 'sub',
			quality: '1080',
			destDir: '/tmp/dl'
		});
		expect(storeMock.downloadStore.markActive).toHaveBeenCalledTimes(1);
		// Second arg is the AbortController so the dock's cancel
		// button can hand it to .abort() later.
		const ctrlArg = storeMock.downloadStore.markActive.mock.calls[0][1];
		expect(ctrlArg).toBeInstanceOf(AbortController);
	});

	it("defaults quality to 'best' when caller omits it", () => {
		// The CLI accepts an empty quality but the dock label would
		// render an empty string. Keep the renderer's invariant
		// (quality is never empty) at this boundary.
		apiMock.downloadStream.mockReturnValueOnce(
			new Promise(() => {
				/* never resolves; we're only asserting the add() call */
			})
		);
		startDownload({ ...baseArgs, quality: undefined });
		expect(storeMock.downloadStore.add).toHaveBeenCalledWith(
			expect.objectContaining({ quality: 'best' })
		);
	});

	it('calls markDone with the dest_dir on success', async () => {
		apiMock.downloadStream.mockResolvedValueOnce({ dest_dir: '/var/anime' });
		startDownload(baseArgs);
		// Wait one microtask tick so the .then handler runs.
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markDone).toHaveBeenCalledWith('dl-1', '/var/anime');
		expect(storeMock.downloadStore.markError).not.toHaveBeenCalled();
	});

	it('forwards SSE progress lines to setProgress', () => {
		// downloadStream takes the on-progress callback as its second
		// arg. Capture it, fire two lines, and assert the store saw
		// the same payloads in order.
		let onLine: ((p: { line: string }) => void) | null = null;
		apiMock.downloadStream.mockImplementationOnce((_args, onp) => {
			onLine = onp as (p: { line: string }) => void;
			return new Promise(() => {
				/* never resolves; we're testing in-flight behaviour */
			});
		});
		startDownload(baseArgs);
		expect(onLine).not.toBeNull();
		onLine!({ line: '[download]  10.5% of 50.00MiB' });
		onLine!({ line: '[download] 100.0% of 50.00MiB' });
		expect(storeMock.downloadStore.setProgress).toHaveBeenNthCalledWith(
			1,
			'dl-1',
			'[download]  10.5% of 50.00MiB'
		);
		expect(storeMock.downloadStore.setProgress).toHaveBeenNthCalledWith(
			2,
			'dl-1',
			'[download] 100.0% of 50.00MiB'
		);
	});

	it('surfaces the rate-limit wait in the dock instead of a generic failure', async () => {
		// A throttled resolve rejects with the typed AniError envelope
		// { kind: 'rate_limited', retry_after_secs } — no `message`
		// property, so the generic branch would render "Download
		// failed" and discard the advertised wait. The dock row must
		// show the shared busy-source copy with the seconds instead.
		apiMock.downloadStream.mockRejectedValueOnce(
			errorEnvelope({
				kind: 'rate_limited',
				key: 'error.network.rate_limited',
				retry_after_secs: 9
			})
		);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			expect.stringMatching(/busy/i)
		);
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			expect.stringMatching(/9/)
		);
		expect(failureStoreMock.downloadFailureStore.show).not.toHaveBeenCalled();
	});

	it('shows the episode verdict in the dock instead of a generic failure', async () => {
		// A download of an episode the provider does not carry rejects
		// with the typed envelope { kind: 'episode_unavailable', key }
		// — a unit variant, so no `message` and no `detail` — and the
		// generic branch would render "Download failed". The dock row
		// must carry the same episode copy the play page shows: the
		// show is there, this episode is not.
		apiMock.downloadStream.mockRejectedValueOnce(
			errorEnvelope({
				kind: 'episode_unavailable',
				key: 'error.play.episode_unavailable'
			})
		);
		startDownload(baseArgs);
		await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			expect.stringMatching(/this episode/i)
		);
		expect(storeMock.downloadStore.markError).not.toHaveBeenCalledWith('dl-1', 'Download failed');
		expect(failureStoreMock.downloadFailureStore.show).not.toHaveBeenCalled();
	});

	it('suggests the other audio in the dock only when the cache has this episode in it', async () => {
		// The episode verdict says this audio lacks the episode; what
		// the dock row adds about the other audio comes from the
		// availability cache and nowhere else.
		const verdict: AniErrorPayload = {
			kind: 'episode_unavailable',
			key: 'error.play.episode_unavailable'
		};
		const cases: [AvailabilityBatchResponse | Error, string][] = [
			[
				{ cached: { '40684': true }, playable_episode_counts: { '40684': 12 } },
				m.play_play_failure_episode_unavailable_try_other_audio()
			],
			[
				{ cached: { '40684': true }, playable_episode_counts: { '40684': 4 } },
				m.play_play_failure_episode_unavailable()
			],
			[
				{ cached: { '40684': false }, playable_episode_counts: {} },
				m.play_play_failure_episode_unavailable()
			],
			[{ cached: {}, playable_episode_counts: {} }, m.play_play_failure_episode_unavailable()],
			// A count-less positive row proves the show, not the episode.
			[
				{ cached: { '40684': true }, playable_episode_counts: {} },
				m.play_play_failure_episode_unavailable()
			],
			[new Error('sidecar gone'), m.play_play_failure_episode_unavailable()]
		];
		for (const [answer, expected] of cases) {
			storeMock.downloadStore.markError.mockReset();
			apiMock.availabilityBatch.mockReset();
			if (answer instanceof Error) apiMock.availabilityBatch.mockRejectedValueOnce(answer);
			else apiMock.availabilityBatch.mockResolvedValueOnce(answer);
			apiMock.downloadStream.mockRejectedValueOnce(verdict);
			startDownload({ ...baseArgs, kitsu_id: '40684', episode: '5', mode: 'sub' });
			await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
			expect(storeMock.downloadStore.markError).toHaveBeenCalledWith('dl-1', expected);
			expect(apiMock.availabilityBatch).toHaveBeenCalledWith(['40684'], 'dub', {
				signal: expect.any(AbortSignal)
			});
		}
	});

	it('does not suggest the other audio for a range, whose failed episode is not named', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { '40684': true },
			playable_episode_counts: { '40684': 12 }
		});
		apiMock.downloadStream.mockRejectedValueOnce(
			errorEnvelope({
				kind: 'episode_unavailable',
				key: 'error.play.episode_unavailable'
			})
		);
		startDownload({ ...baseArgs, kitsu_id: '40684', episode: '1-12', mode: 'sub' });
		await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			m.play_play_failure_episode_unavailable()
		);
	});

	it('asks the cache nothing about the other audio for any other failure', async () => {
		apiMock.downloadStream.mockRejectedValueOnce(
			errorEnvelope({ kind: 'no_results', key: 'error.search.no_results' })
		);
		startDownload({ ...baseArgs, kitsu_id: '40684' });
		await vi.waitFor(() => expect(storeMock.downloadStore.markError).toHaveBeenCalled());
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
	});

	// The dock row's tooltip is user copy. A thrown Error's message
	// ("Download stream closed before completion.", a JSON parse
	// error), a bare string and a payload's `detail` are all internal
	// text, so every other failure gets describeError's sentence for
	// its kind instead.
	it('shows describeError copy for a thrown Error, never its message', async () => {
		apiMock.downloadStream.mockRejectedValueOnce(new Error('upstream 500'));
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			describeError(new Error('upstream 500'))
		);
		expect(storeMock.downloadStore.markError).not.toHaveBeenCalledWith('dl-1', 'upstream 500');
		expect(storeMock.downloadStore.markDone).not.toHaveBeenCalled();
	});

	it('shows describeError copy for a thrown string, never the string', async () => {
		// Not an envelope: a thrown string, on purpose.
		apiMock.downloadStream.mockRejectedValueOnce(malformedAs<AniErrorPayload>('aborted by user'));
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			describeError('aborted by user')
		);
	});

	it('words a source answer the resolver could not read the way the play page does', async () => {
		// A download resolves through the same provider walk as play,
		// and a parse failure there is the provider's page no longer
		// read by this version. The row says so, as the play overlay
		// does, instead of the shared try-again-later sentence.
		const failure: AniErrorPayload = {
			kind: 'parse_failed',
			key: 'error.scraper.parse_failed',
			detail: 'the page is not the search shape'
		};
		apiMock.downloadStream.mockRejectedValueOnce(failure);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			describePlayFailure(failure, { otherAudio: null })
		);
		const shown = storeMock.downloadStore.markError.mock.calls[0][1] as string;
		expect(shown).not.toBe(describeError(failure));
		expect(shown).not.toContain('search shape');
	});

	it('words every provider answer the way the play page does', async () => {
		// A download resolves through the same provider as play, so a
		// catalogue miss, a source outage and any other upstream status
		// read the same on both surfaces.
		for (const failure of [
			{ kind: 'no_results', key: 'error.search.no_results' },
			{ kind: 'upstream', key: 'error.network.upstream', status: 503 },
			{ kind: 'upstream', key: 'error.network.upstream', status: 404 },
			{ kind: 'upstream', key: 'error.network.upstream', status: 403 }
		] satisfies AniErrorPayload[]) {
			storeMock.downloadStore.markError.mockReset();
			apiMock.downloadStream.mockRejectedValueOnce(failure);
			startDownload(baseArgs);
			await Promise.resolve();
			await Promise.resolve();
			expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
				'dl-1',
				describePlayFailure(failure, { otherAudio: null })
			);
		}
	});

	it('words a stream server that did not serve as the play page does', async () => {
		// A download resolves through the same chain as play, so the
		// stream server not serving reads the same in the dock: the
		// source's video server, never the user's connection — and the
		// host the verdict carries for the log stays out of the row.
		const failure: AniErrorPayload = {
			kind: 'stream_server_failed',
			key: 'error.play.stream_server_failed',
			stage: 'embed',
			host: 'video-host.example'
		};
		apiMock.downloadStream.mockRejectedValueOnce(failure);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			describePlayFailure(failure, { otherAudio: null })
		);
		const shown = storeMock.downloadStore.markError.mock.calls[0][1] as string;
		expect(shown).toMatch(/video server/i);
		expect(shown).not.toContain('video-host.example');
		expect(shown).not.toBe(describeError({ kind: 'network' }));
	});

	it('words a resolve that timed out as the play page does, not as a cut-off transfer', async () => {
		// `timeout` is the provider not answering before the resolve's
		// deadline: nothing was transferred, so the dock names the
		// streaming source, as the play page does, and never says a
		// download ran and was stopped.
		const failure: AniErrorPayload = { kind: 'timeout', key: 'error.scraper.timeout' };
		apiMock.downloadStream.mockRejectedValueOnce(failure);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		const shown = storeMock.downloadStore.markError.mock.calls[0]?.[1] as string;
		expect(shown).toBe(describePlayFailure(failure, { otherAudio: null }));
		expect(shown).toMatch(/streaming source took too long/i);
		expect(shown).not.toMatch(/download/i);
	});

	it('says a download was cut off when its transfer ran past its deadline', async () => {
		// `transfer_timeout` is the transfer running past its ceiling,
		// raised only once the stream resolved: a download ran and was
		// stopped, which is not a service being slow.
		const failure: AniErrorPayload = {
			kind: 'transfer_timeout',
			key: 'error.download.transfer_timeout'
		};
		apiMock.downloadStream.mockRejectedValueOnce(failure);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		const shown = storeMock.downloadStore.markError.mock.calls[0]?.[1] as string;
		expect(shown).toMatch(/download took too long/i);
		expect(shown).not.toMatch(/service|streaming source/i);
	});

	it('words the failures a download has of its own for the download, not a service', async () => {
		// In a download these kinds mean something the general sentence
		// gets wrong: `io` is the destination folder refusing the file;
		// `config` is no folder being set; `scraper` is the download tool
		// exiting non-zero.
		const cases: Array<[AniErrorPayload, RegExp]> = [
			[{ kind: 'io', key: 'error.io.generic' }, /download folder/i],
			[{ kind: 'config', key: 'error.config.parse' }, /no download folder/i],
			[{ kind: 'scraper', key: 'error.download.tool_failed' }, /downloader/i]
		];
		for (const [failure, copy] of cases) {
			storeMock.downloadStore.markError.mockReset();
			apiMock.downloadStream.mockRejectedValueOnce(failure);
			startDownload(baseArgs);
			await Promise.resolve();
			await Promise.resolve();
			const shown = storeMock.downloadStore.markError.mock.calls[0]?.[1] as string;
			expect(shown, JSON.stringify(failure)).toMatch(copy);
			expect(shown, JSON.stringify(failure)).not.toBe(describeError(failure));
		}
	});

	it('says the downloader stopped responding when the app lost hold of it', async () => {
		// The backend raises the download-tool variant with this key when
		// the tool would not go away after it was taken down, or the app
		// could not read or wait on it. Nothing about the download folder
		// is wrong, so the dock must not send the user to check it.
		const failure: AniErrorPayload = { kind: 'scraper', key: 'error.download.tool_lost' };
		apiMock.downloadStream.mockRejectedValueOnce(failure);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		const shown = storeMock.downloadStore.markError.mock.calls[0]?.[1] as string;
		expect(shown).toMatch(/stopped responding/i);
		expect(shown).not.toMatch(/folder/i);
		expect(shown).not.toBe(
			describeDownloadFailure({ kind: 'scraper', key: 'error.download.tool_failed' })
		);
	});

	it('says the downloader could not start when the tool cannot be spawned', async () => {
		// The backend raises the download-tool variant with its own key
		// when yt-dlp or ffmpeg is found but cannot be started; a tool
		// that ran and failed carries the other key. The user acts on
		// the two differently, so they read differently.
		const spawn: AniErrorPayload = { kind: 'scraper', key: 'error.download.tool_spawn_failed' };
		const ran: AniErrorPayload = { kind: 'scraper', key: 'error.download.tool_failed' };
		const shown: string[] = [];
		for (const failure of [spawn, ran]) {
			storeMock.downloadStore.markError.mockReset();
			apiMock.downloadStream.mockRejectedValueOnce(failure);
			startDownload(baseArgs);
			await Promise.resolve();
			await Promise.resolve();
			shown.push(storeMock.downloadStore.markError.mock.calls[0]?.[1] as string);
		}
		expect(shown[0]).toMatch(/couldn't be started/i);
		expect(shown[0]).not.toBe(shown[1]);
		expect(shown[0]).not.toMatch(/connection/i);
	});

	it('falls back to localized generic copy for an unrecognised rejection', async () => {
		apiMock.downloadStream.mockRejectedValueOnce(
			malformedAs<AniErrorPayload>({ unexpected: true })
		);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(storeMock.downloadStore.markError).toHaveBeenCalledWith(
			'dl-1',
			describeError({ unexpected: true })
		);
		expect(storeMock.downloadStore.markError).not.toHaveBeenCalledWith('dl-1', 'Download failed');
	});

	it('routes a typed ffmpeg_missing payload to the failure store and dismisses the dock row', async () => {
		// Backend SSE error event for a download started without
		// ffmpeg on PATH: the typed payload carries kind +
		// i18n key. The dock's bare "!" tooltip wouldn't help the
		// user; instead, hand the failure to the layout-level modal
		// (failure store) and clear the broken dock row so the user
		// sees one clear surface.
		apiMock.downloadStream.mockRejectedValueOnce(
			errorEnvelope({
				kind: 'ffmpeg_missing',
				key: 'error.download.ffmpeg_missing'
			})
		);
		startDownload(baseArgs);
		await Promise.resolve();
		await Promise.resolve();
		expect(failureStoreMock.downloadFailureStore.show).toHaveBeenCalledWith({
			kind: 'ffmpeg_missing'
		});
		expect(storeMock.downloadStore.dismiss).toHaveBeenCalledWith('dl-1');
		// The broken-view path must NOT also fire — we don't want
		// the user seeing a half-closed dock row plus the modal.
		expect(storeMock.downloadStore.markError).not.toHaveBeenCalled();
	});
});
