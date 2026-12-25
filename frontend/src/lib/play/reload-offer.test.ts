import { describe, expect, it, vi } from 'vitest';
import type { AvailabilityBatchResponse } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import { otherAudioThrough } from '../../test/steps-fake';
import {
	deadEnd,
	deadEndMessage,
	standingIn,
	watchDeadEndOtherAudio,
	type DeadEndQuery
} from './reload-offer';
import * as fc from 'fast-check';
import { UNKNOWN_ROW, type AvailabilityRow } from '$lib/availability/row';

const OPEN = { listed: true, unaired: false, beyondPlayable: false };

describe('deadEnd — the episodes a play cannot reach', () => {
	it('is null when nothing known keeps the play from the episode', () => {
		expect(deadEnd(OPEN)).toBeNull();
		// An unanswered listing claims nothing.
		expect(deadEnd({ ...OPEN, listed: null })).toBeNull();
	});

	it('names each refusal', () => {
		expect(deadEnd({ ...OPEN, listed: false })).toBe('delisted');
		expect(deadEnd({ ...OPEN, unaired: true })).toBe('unaired');
		expect(deadEnd({ ...OPEN, beyondPlayable: true })).toBe('beyond-playable');
	});

	it('puts a delisted show ahead of what is said about its episodes', () => {
		// A delisted show keeps whatever cap it had, so its episodes'
		// standing says nothing about why the play is refused.
		expect(deadEnd({ listed: false, unaired: true, beyondPlayable: true })).toBe('delisted');
		expect(deadEnd({ listed: true, unaired: true, beyondPlayable: true })).toBe('unaired');
	});
});

describe('standingIn — the episode as the audio a play asks in has it', () => {
	const dubGone: AvailabilityRow = { ...UNKNOWN_ROW, key: '42:dub', listed: false };
	const dubTo8: AvailabilityRow = { ...UNKNOWN_ROW, key: '42:dub', listed: true, count: 8 };

	it('reads the row for the audio its answers were about', () => {
		expect(standingIn(dubGone, '42', 'dub', 1, false)).toEqual({
			listed: false,
			unaired: false,
			beyondPlayable: false
		});
		expect(standingIn(dubTo8, '42', 'dub', 10, false).beyondPlayable).toBe(true);
	});

	it('knows nothing of the subtitles from an answer about the dub', () => {
		expect(standingIn(dubGone, '42', 'sub', 1, false)).toEqual({
			listed: null,
			unaired: false,
			beyondPlayable: false
		});
		expect(standingIn(dubTo8, '42', 'sub', 10, false).beyondPlayable).toBe(false);
		// Nor of another show's.
		expect(standingIn(dubGone, '43', 'dub', 1, false).listed).toBeNull();
	});

	it('keeps the schedule whatever the audio', () => {
		expect(standingIn(dubGone, '42', 'sub', 1, true).unaired).toBe(true);
	});

	it('refuses nothing but an unaired episode in an audio the row is not about', () => {
		fc.assert(
			fc.property(
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.boolean(),
				fc.option(fc.integer({ min: 0, max: 30 }), { nil: null }),
				fc.integer({ min: 1, max: 40 }),
				fc.boolean(),
				(rowAudio, listed, count, n, unaired) => {
					const row: AvailabilityRow = { ...UNKNOWN_ROW, key: `42:${rowAudio}`, listed, count };
					const other = rowAudio === 'dub' ? 'sub' : 'dub';
					const end = deadEnd(standingIn(row, '42', other, n, unaired));
					expect(end).toBe(unaired ? 'unaired' : null);
				}
			)
		);
	});
});

describe('deadEndMessage — the words the rest of the app uses for the state', () => {
	it('a delisted show reads as the detail page notice, naming the other audio only on evidence', () => {
		for (const other of [null, false] as const) {
			expect(deadEndMessage('delisted', 'sub', other)).toBe(m.detail_unavailable_message());
			expect(deadEndMessage('delisted', 'dub', other)).toBe(m.detail_unavailable_message());
		}
		expect(deadEndMessage('delisted', 'dub', true)).toBe(m.play_error_stream_unavailable_in_dub());
		expect(deadEndMessage('delisted', 'sub', true)).toBe(m.play_error_stream_unavailable_in_sub());
	});

	it('an episode past the count reads as the play-failure copy for an episode with no stream', () => {
		expect(deadEndMessage('beyond-playable', 'sub', null)).toBe(
			m.play_play_failure_episode_unavailable()
		);
		expect(deadEndMessage('beyond-playable', 'sub', false)).toBe(
			m.play_play_failure_episode_unavailable()
		);
		expect(deadEndMessage('beyond-playable', 'sub', true)).toBe(
			m.play_play_failure_episode_unavailable_try_other_audio()
		);
	});

	it('an unaired episode says so, whatever the other audio holds', () => {
		for (const other of [null, false, true] as const) {
			expect(deadEndMessage('unaired', 'sub', other)).toBe(m.detail_ep_unaired_tooltip());
		}
	});
});

describe('watchDeadEndOtherAudio — what the cache says, asked only where it matters', () => {
	const Q: DeadEndQuery = { kitsuId: '42', mode: 'sub', episode: 10, music: false, refused: false };
	const HAS = { cached: { '42': true }, playable_episode_counts: { '42': 12 } };

	function batchAnswering(res: AvailabilityBatchResponse) {
		return vi.fn<(ids: string[], mode: string) => Promise<AvailabilityBatchResponse>>(
			async () => res
		);
	}
	const flush = () => new Promise((r) => setTimeout(r, 0));

	it('asks the other audio about the title for a delisted show', async () => {
		const batch = batchAnswering(HAS);
		const onAnswer = vi.fn();
		watchDeadEndOtherAudio('delisted', Q, onAnswer, otherAudioThrough(batch));
		await flush();
		expect(batch).toHaveBeenCalledWith(['42'], 'dub', { signal: expect.any(AbortSignal) });
		expect(onAnswer).toHaveBeenCalledWith(true);
	});

	it('asks about the episode when it is past the count', async () => {
		const short = batchAnswering({ cached: { '42': true }, playable_episode_counts: { '42': 9 } });
		const onAnswer = vi.fn();
		watchDeadEndOtherAudio('beyond-playable', Q, onAnswer, otherAudioThrough(short));
		await flush();
		expect(short).toHaveBeenCalledWith(['42'], 'dub', { signal: expect.any(AbortSignal) });
		// The other audio's count stops short of episode 10.
		expect(onAnswer).toHaveBeenCalledWith(false);
	});

	it('asks nothing where the detail page would not, nor for an unaired episode', async () => {
		const batch = batchAnswering(HAS);
		const onAnswer = vi.fn();
		watchDeadEndOtherAudio('delisted', { ...Q, music: true }, onAnswer, otherAudioThrough(batch));
		watchDeadEndOtherAudio('delisted', { ...Q, refused: true }, onAnswer, otherAudioThrough(batch));
		watchDeadEndOtherAudio('unaired', Q, onAnswer, otherAudioThrough(batch));
		await flush();
		expect(batch).not.toHaveBeenCalled();
		expect(onAnswer).not.toHaveBeenCalled();
	});

	it('ends the request of a lookup given up past its bound', async () => {
		vi.useFakeTimers();
		try {
			const asked: (AbortSignal | undefined)[] = [];
			const onAnswer = vi.fn();
			watchDeadEndOtherAudio('beyond-playable', Q, onAnswer, (_, opts) => {
				asked.push(opts?.signal);
				return new Promise(() => {});
			});
			await vi.advanceTimersByTimeAsync(4999);
			expect(asked.map((s) => s?.aborted)).toEqual([false]);
			await vi.advanceTimersByTimeAsync(1);
			expect(asked.map((s) => s?.aborted)).toEqual([true]);
			expect(onAnswer).toHaveBeenCalledWith(null);
		} finally {
			vi.useRealTimers();
		}
	});

	it('drops an answer that lands after the cancel', async () => {
		const batch = batchAnswering(HAS);
		const onAnswer = vi.fn();
		const cancel = watchDeadEndOtherAudio('delisted', Q, onAnswer, otherAudioThrough(batch));
		cancel();
		await flush();
		expect(onAnswer).not.toHaveBeenCalled();
	});

	it('cancels the lookup still out when it is cancelled, and says nothing about it', async () => {
		const asked: AbortSignal[] = [];
		const batch: Parameters<typeof otherAudioThrough>[0] = (_ids, _mode, opts) =>
			new Promise((_, reject) => {
				const signal = opts?.signal;
				if (signal) asked.push(signal);
				signal?.addEventListener('abort', () =>
					reject(new DOMException('The operation was aborted.', 'AbortError'))
				);
			});
		const onAnswer = vi.fn();
		const cancel = watchDeadEndOtherAudio('beyond-playable', Q, onAnswer, otherAudioThrough(batch));
		await flush();
		expect(asked).toHaveLength(1);
		cancel();
		expect(asked[0].aborted).toBe(true);
		await flush();
		expect(onAnswer).not.toHaveBeenCalled();
	});
});
