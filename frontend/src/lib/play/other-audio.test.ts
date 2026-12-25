import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AvailabilityBatchResponse, ReadOptions } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import {
	describePlayFailureFromCache,
	lookupOtherAudio,
	lookupOtherAudioShow,
	otherAudioForFailure
} from './other-audio';

import { malformedAs } from '$lib/testing/wire-answers';
import type { OtherAudio, OtherAudioAsk } from '$lib/availability/steps';
import { fakeOtherAudio, otherAudioBatch } from '../../test/steps-fake';

// What the other audio holds is the backend's answer
// (`POST /api/availability/other-audio`, offer/steps.rs): it reads the
// other audio's kept row as the batch route serves it. These cases
// answer through the fake of that route over a batch answer, as the
// renderer read the batch itself before; the backend's own tests hold
// the same cases (api/availability_steps_test.rs).
const EPISODE_UNAVAILABLE = {
	kind: 'episode_unavailable',
	key: 'error.play.episode_unavailable'
};

function batchAnswering(res: AvailabilityBatchResponse) {
	return vi.fn<(ids: string[], mode: string) => Promise<AvailabilityBatchResponse>>(
		async () => res
	);
}

/** The other-audio route, answering from `batch` as the backend does. */
function through(batch: (ids: string[], mode: string) => Promise<AvailabilityBatchResponse>) {
	return vi.fn(async (ask: OtherAudioAsk): Promise<OtherAudio> => {
		const read = otherAudioBatch(ask);
		return fakeOtherAudio(ask, await batch(read.kitsu_ids, read.mode));
	});
}

afterEach(() => {
	vi.useRealTimers();
});

describe('lookupOtherAudio — what the availability cache says, never a probe', () => {
	it('asks the backend about the show, the audio playing and the episode', async () => {
		const ask = vi.fn<(ask: OtherAudioAsk) => Promise<OtherAudio>>(async () => ({
			show: true,
			episode: false
		}));
		expect(await lookupOtherAudio({ kitsuId: '40684', mode: 'sub', episode: 5 }, ask)).toBe(false);
		expect(ask.mock.calls.map(([asked]) => asked)).toEqual([
			{ kitsu_id: '40684', mode: 'sub', episode: 5 }
		]);
	});

	it('is unknown when the backend answers nonsense', async () => {
		const ask = vi.fn(async () => malformedAs<OtherAudio>({ show: 'yes', episode: 1 }));
		expect(await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 1 }, ask)).toBeNull();
		expect(await lookupOtherAudioShow({ kitsuId: '7', mode: 'sub' }, ask)).toBeNull();
	});

	it('asks the cache for the other audio of this show only', async () => {
		const batch = batchAnswering({ cached: { '40684': false }, playable_episode_counts: {} });
		await lookupOtherAudio({ kitsuId: '40684', mode: 'sub', episode: 5 }, through(batch));
		expect(batch).toHaveBeenCalledTimes(1);
		expect(batch).toHaveBeenCalledWith(['40684'], 'dub');
	});

	it('is true when the cache has the other audio and its count covers the episode', async () => {
		const batch = batchAnswering({
			cached: { '7': true },
			playable_episode_counts: { '7': 12 }
		});
		expect(await lookupOtherAudio({ kitsuId: '7', mode: 'dub', episode: 12 }, through(batch))).toBe(
			true
		);
		expect(batch).toHaveBeenCalledWith(['7'], 'sub');
	});

	it('is unknown when the cache has the other audio without a count', async () => {
		// A count-less positive row (a dub resolve stamps one) proves
		// the show is there, not that this episode is: no evidence for
		// the suggestion.
		const batch = batchAnswering({ cached: { '7': true }, playable_episode_counts: {} });
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 30 }, through(batch))
		).toBeNull();
	});

	it('is false when the other audio carries fewer episodes than this one', async () => {
		// The other audio's pages gate episodes by the cached count, so
		// an episode past it would be disabled there.
		const batch = batchAnswering({
			cached: { '7': true },
			playable_episode_counts: { '7': 4 }
		});
		expect(await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 5 }, through(batch))).toBe(
			false
		);
	});

	it('is false when the cache knows the other audio has nothing', async () => {
		// Kitsu 40684: sub cached with four episodes, dub cached as
		// unavailable.
		const batch = batchAnswering({ cached: { '40684': false }, playable_episode_counts: {} });
		expect(
			await lookupOtherAudio({ kitsuId: '40684', mode: 'sub', episode: 1 }, through(batch))
		).toBe(false);
	});

	it('is unknown when the cache holds no answer for the other audio', async () => {
		// Never probed, or a row the backend will not serve (unwalked,
		// or a negative its provider cannot back): absent from the map.
		const batch = batchAnswering({ cached: {}, playable_episode_counts: {} });
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 1 }, through(batch))
		).toBeNull();
	});

	it('is unknown when the lookup fails', async () => {
		const batch = vi.fn(async () => {
			throw new Error('sidecar gone');
		});
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 1 }, through(batch))
		).toBeNull();
	});

	it('is unknown when the lookup answers nonsense', async () => {
		const batch = vi.fn(async () => malformedAs<AvailabilityBatchResponse>(null));
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 1 }, through(batch))
		).toBeNull();
	});

	it('is unknown, without waiting on it, when the lookup hangs', async () => {
		vi.useFakeTimers();
		const batch = vi.fn(() => new Promise<AvailabilityBatchResponse>(() => {}));
		const answer = lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 1 }, through(batch));
		await vi.advanceTimersByTimeAsync(5000);
		expect(await answer).toBeNull();
	});

	it('ends the request of a lookup given up, and of no other', async () => {
		vi.useFakeTimers();
		const signals: (AbortSignal | undefined)[] = [];
		const answering = (answer: Promise<OtherAudio>) => (_: OtherAudioAsk, opts?: ReadOptions) => {
			signals.push(opts?.signal);
			return answer;
		};
		const q = { kitsuId: '7', mode: 'sub', episode: 1 };
		void lookupOtherAudio(q, answering(new Promise(() => {})));
		void lookupOtherAudio(q, answering(Promise.resolve({ show: true, episode: true })));
		await vi.advanceTimersByTimeAsync(4999);
		expect(signals.map((s) => s?.aborted)).toEqual([false, false]);
		await vi.advanceTimersByTimeAsync(1);
		expect(signals.map((s) => s?.aborted)).toEqual([true, false]);
	});

	it("waits out the backend's wait for the launch's flags", async () => {
		// The route reads the launch's mode, which waits up to three
		// seconds for the flags to be decided (backend/src/flags/store.rs
		// SETTLE_LIMIT): an answer given just after that, in the first
		// seconds after a launch, is still the one the surface shows.
		vi.useFakeTimers();
		const LAUNCH_FLAGS_WAIT_MS = 3000;
		const late = vi.fn(
			() =>
				new Promise<OtherAudio>((r) =>
					setTimeout(() => r({ show: true, episode: true }), LAUNCH_FLAGS_WAIT_MS + 500)
				)
		);
		const episode = lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 1 }, late);
		const show = lookupOtherAudioShow({ kitsuId: '7', mode: 'sub' }, late);
		await vi.advanceTimersByTimeAsync(LAUNCH_FLAGS_WAIT_MS + 500);
		expect(await episode).toBe(true);
		expect(await show).toBe(true);
	});

	it('is unknown, and asks nothing, without a show id', async () => {
		const batch = batchAnswering({ cached: {}, playable_episode_counts: {} });
		expect(
			await lookupOtherAudio({ kitsuId: null, mode: 'sub', episode: 1 }, through(batch))
		).toBeNull();
		expect(
			await lookupOtherAudio({ kitsuId: '', mode: 'sub', episode: 1 }, through(batch))
		).toBeNull();
		expect(batch).not.toHaveBeenCalled();
	});

	it('is unknown for a fractional extra, which the count does not cover', async () => {
		// The cached count is the highest integer episode; a recap such
		// as 7.5 is an extra listed beside it, and the batch row does not
		// say which extras the other audio carries. 7.5 <= 12 proves
		// nothing about it.
		const batch = batchAnswering({
			cached: { '7': true },
			playable_episode_counts: { '7': 12 }
		});
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 7.5 }, through(batch))
		).toBeNull();
		expect(await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 7 }, through(batch))).toBe(
			true
		);
	});

	it('still knows a fractional extra is missing when the other audio has nothing', async () => {
		const batch = batchAnswering({ cached: { '7': false }, playable_episode_counts: {} });
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: 7.5 }, through(batch))
		).toBe(false);
	});

	it('is unknown when no episode is named', async () => {
		// A range download does not say which of its episodes failed,
		// so no count can vouch for it.
		const batch = batchAnswering({
			cached: { '7': true },
			playable_episode_counts: { '7': 4 }
		});
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: null }, through(batch))
		).toBeNull();
	});

	it('still knows the other audio has nothing when no episode is named', async () => {
		const batch = batchAnswering({ cached: { '7': false }, playable_episode_counts: {} });
		expect(
			await lookupOtherAudio({ kitsuId: '7', mode: 'sub', episode: null }, through(batch))
		).toBe(false);
	});
});

describe('otherAudioForFailure', () => {
	it('asks only about an episode missing from this audio', async () => {
		const batch = batchAnswering({ cached: { '7': true }, playable_episode_counts: { '7': 12 } });
		for (const e of [{ kind: 'timeout' }, { kind: 'no_results' }, new Error('x'), null]) {
			expect(
				await otherAudioForFailure(e, { kitsuId: '7', mode: 'sub', episode: 1 }, through(batch))
			).toBe(null);
		}
		expect(batch).not.toHaveBeenCalled();
		expect(
			await otherAudioForFailure(
				EPISODE_UNAVAILABLE,
				{ kitsuId: '7', mode: 'sub', episode: 1 },
				through(batch)
			)
		).toBe(true);
		expect(batch).toHaveBeenCalledTimes(1);
	});
});

describe('describePlayFailureFromCache', () => {
	const q = { kitsuId: '7', mode: 'sub', episode: 3 };

	it('suggests the other audio only when the cache vouches for it', async () => {
		const yes = batchAnswering({ cached: { '7': true }, playable_episode_counts: { '7': 12 } });
		const no = batchAnswering({ cached: { '7': false }, playable_episode_counts: {} });
		const unknown = batchAnswering({ cached: {}, playable_episode_counts: {} });
		expect(await describePlayFailureFromCache(EPISODE_UNAVAILABLE, q, {}, through(yes))).toBe(
			m.play_play_failure_episode_unavailable_try_other_audio()
		);
		expect(await describePlayFailureFromCache(EPISODE_UNAVAILABLE, q, {}, through(no))).toBe(
			m.play_play_failure_episode_unavailable()
		);
		expect(await describePlayFailureFromCache(EPISODE_UNAVAILABLE, q, {}, through(unknown))).toBe(
			m.play_play_failure_episode_unavailable()
		);
	});

	it("keeps a surface's catalogue-miss phrasing", async () => {
		const batch = batchAnswering({ cached: {}, playable_episode_counts: {} });
		expect(
			await describePlayFailureFromCache(
				{ kind: 'no_results' },
				q,
				{ noResults: () => 'NOT IN CATALOGUE' },
				through(batch)
			)
		).toBe('NOT IN CATALOGUE');
		expect(batch).not.toHaveBeenCalled();
	});
});
